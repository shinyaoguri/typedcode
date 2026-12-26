# packages/workers — 署名の記録を持つ Durable Object

`CHECKPOINT_STORE = "durable-object"` のときの、記録の持ち方・直列化・期限・KV からの引き継ぎを触るときに読む。設計の根拠と費用の試算・移行の段階は [ADR-1416](../../../docs/adr/1416-move-signing-state-to-durable-objects.md)、`kv` のときの記録は [kv.md](kv.md)、環境ごとの値と切り戻しは [operations.md](operations.md)「Durable Object と記録の保存先」。

## 構成

`sessionId` ごとに 1 つのオブジェクト (`getByName(sessionId)`)。Worker は本文・token・署名鍵・頻度の検査までを KV の経路と同じに行い、通った要求だけを RPC 1 回 (`sign`) で渡す。検査で断る要求ではオブジェクトを起こさない (起こすと課金される)。

| ファイル | 役割 |
|---|---|
| `sessionSigning.ts` | 中身。保存先・時計・署名鍵・KV の読み取りを引数で受け取る。`cloudflare:workers` を import しない |
| `checkpointSession.ts` | `DurableObject` を継ぐ殻。`cloudflare:workers` を import するのはここだけ |
| `signingSteps.ts` | KV の経路と共有する手順 (record の形・時刻の決定・署名・KV の記録の読み取り) |
| `checkpoint.ts` | 保存先の選択、RPC の呼び出し、KV への控え |

`checkpoint.ts` は `checkpointSession.ts` を import しない。Node のテストと `packages/e2e/load` が `checkpoint.ts` を直接読むため。

## 守ること

- **すべての要求とアラームを、オブジェクトの中の 1 本の待ち行列に通す**。Durable Object が自動で割り込みを防ぐのは保存先の操作の間だけで、`crypto.subtle` と KV の読み取りの間には別の要求が入る。通さないと、同じ cp に 2 つの署名が出て (ADR-0003 の事故)、タブ数も 64 を超える。1 件の失敗は次の要求に影響しない
- **待ち行列のほかに、メモリに状態を持たない**。オブジェクトはいつでも追い出される。要求のたびに保存先から読む
- **`allowUnconfirmed` を使わない**。既定では書き込みが確定するまで応答が外に出ないので、応答した署名は必ず保存済みになる
- **1 署名で書く行は 1 つ**。索引・台帳・署名のたびのアラームの置き直しを足さない (どれも行の書き込みが増える)。`checkpointSession.workerd.test.ts` が、2 回目以降の署名で増える行を 1 と確かめる
- **class の名前を変えない**。変えると保存済みの記録が見えなくなる。変えるときは配信の設定で rename を宣言する ([Cloudflare の文書](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/))

## 記録

SQLite の Durable Object の同期 KV API (`ctx.storage.kv`) に、キー `tab:{tabId}` で置く。値は KV の record と同じ `SessionRecord`。

1 件の要求の順序 (待ち行列の中):

1. `tab:{tabId}` を読む。不正形なら 503 `SESSION_STATE_UNAVAILABLE` (「無い」に倒さない。#151)。最後の署名から 30 日たっていれば「無い」とみなす
2. 無ければ KV の `session:{sessionId}:{tabId}` を 1 回読む (移行の間だけ)。読めないか不正形なら 503
3. 続きの検査 (`judgeContinuation`)。どちらにも無い 2 つ目以降の cp は 409 `SESSION_RECORD_MISSING`。**無かったことは保存しない** (KV の伝播の遅れなら、再送で見つかる)
4. タブ数の上限。どちらにも記録の無いタブだけに掛ける。`tab:` の行が 64 あれば 429 `TAB_LIMIT_EXCEEDED`。KV から引き継ぐタブは断らないので、切り替えをまたいだセッションでは 64 を超えうる
5. 再送・衝突・単調性・件数 (`judgeAgainstRecord`)。KV の記録で再送に答えたときは、その記録を保存する (次から KV を読まない)
6. 時刻の決定・署名・保存

断る要求では何も書かない。

**KV への控え**: タブの最初の署名のときだけ、オブジェクトが記録を返し、Worker が RPC の後に、KV の経路と同じキーと期限で書く。`kv` へ戻したときに、同じ `firstSeenAt` で署名を続けるため。書けなくても署名は返す (ログ `[checkpoint] session record backup to KV failed (signature kept):`)。タブ台帳 (`tabs:{sessionId}`) は書かない。戻した後の上限はその分だけ甘くなる。

## 失敗の扱い

RPC の例外 (オブジェクトの再起動・配信の更新・保存の失敗) は 503 `SESSION_STATE_UNAVAILABLE`。ログは `[checkpoint] signing session object failed:` で、ID を載せない。署名が保存されたかどうかは Worker からは分からないが、同じ要求の再送は、保存済みなら前回の envelope、そうでなければ新しい署名になる。Worker の中では再送せず、stub は要求ごとに作り直す。

KV の経路と違い、保存の失敗はどの回も 503 になり、`SESSION_PERSIST_FAILED` は返らない。

## 期限

- オブジェクトに最初の行を書くとき、同じ書き込みの中で、30 日後のアラームを置く。`put` と `setAlarm` の間に `await` を挟まない (挟むと、アラームの無い行が残りうる)
- アラームが鳴ったら、全タブの最後の署名を見る。どれも 30 日たっていれば `deleteAlarm()` と `deleteAll()` で空にする (`compatibility_date` が 2026-02-24 より前なので、`deleteAll()` だけではアラームが残る)。残るタブがあれば、期限の切れた行を消し、最後に署名したタブが 30 日になる時刻へ置き直す
- 同じ回が 2 度動いても結果は変わらない
- 最後の署名の時刻が読めない行は、生きているとみなして残す (要求でもアラームでも)

## テスト

- `sessionSigning.test.ts`: 判定と保存の場合分け。Node で、模擬の保存先 (`fakeSessionStorage.ts`)
- `checkpointStore.test.ts`: Worker から見た切り替え・控え・503・`/health`・配信の設定
- `checkpointSession.workerd.test.ts`: 本物の実行環境 (wrangler の `createTestHarness` が起こす workerd) での、同時の要求・追い出し・再起動・アラーム・書いた行の数。外部へは送らず、作業ファイルは一時ディレクトリに置く。同時の要求は、全部が届くまで KV の読み取りの結果を止めて重ねる (止めないと、直列化を外しても通る)
