# packages/workers — KV のキーと容量

KV のキー・session record の形・台帳、容量の見積もりと枯渇時の挙動を触るときに読む。[AGENTS.md](../AGENTS.md) から移した節。

## KV ネームスペース

設定 `CHECKPOINT_STORE` が `kv` か、無いときの記録 (どの環境が当たるかは [operations.md](operations.md)「Durable Object と記録の保存先」)。`durable-object` では記録を Durable Object に置き、KV には引き継ぎの読み取りとタブの最初の署名の控えだけが残る ([durable-object.md](durable-object.md))。どちらでもキーと record の形は同じ。

session record のキーは **`session:{sessionId}:{tabId}`** (タブ毎)。`checkpointIndex` はタブ毎に 0 始まりで sessionId はブラウザセッション共有のため、sessionId だけでキーイングすると複数タブ (class の N 問タブ等) で 2 枚目以降が衝突して 1 つも署名されない。verifier は `firstSeenAt` をタブ間で共有要求しない (proof = 1 タブ) ので per-tab で安全。

| Binding | キー | 内容 | TTL |
|---|---|---|---|
| `CHECKPOINT_SESSIONS` | `session:{sessionId}:{tabId}` | session record: `proofSpec` (署名した仕様。#915)、`firstSeenAt`, `lastCheckpointIndex`, `lastServerTimestamp`, `signedCount`, `lastEnvelope` (冪等用) | 30 日 |
| `CHECKPOINT_SESSIONS` | `tabs:{sessionId}` | per-session タブ台帳 (`string[]`、ADR-0027 のタブ上限用) | 30 日 |

**キーの不変条件 (#297)**:

- キーは `signingSteps.ts` の `sessionRecordKey` / `tabRegistryKey` だけが組み立てる。**レコード種別ごとに接頭辞を分ける** (かつて台帳を `session:{sessionId}:tabs` に置いていたため、tabId=`tabs` の record と同じキーになり、後続タブの署名が例外になった)。新しい種別を足すときも別接頭辞にすること
- `sessionId` / `tabId` は shared の `validateSignedCheckpointInput` / `validateSessionStartInput` が **`^[A-Za-z0-9._-]+$` (≤200 文字)** に限る。区切り `:` を締め出すので `a:b`/`c` と `a`/`b:c` が同じ record キーに潰れない。ASCII 限定なので KV キーのバイト長上限 (512) にも収まる。editor の ID は `crypto.randomUUID()` なので常に集合内。2 つの validator の文字種は**同じ集合に揃える** (ずれると token は発行できるが署名できない sessionId が生まれる)
- KV の `get<T>('json')` は cast するだけなので、読んだ値は `isSessionRecord` / `isTabRegistry` で形を確かめる。不正形の **record は 503 `SESSION_STATE_UNAVAILABLE`** (null 扱いにすると別 `firstSeenAt` で署名する #151 の罠)、不正形の **台帳は read 失敗と同じ扱い** (cap 判定をスキップして署名は通す)
- **record キーは変えない**: 変えると進行中セッションが新しい `firstSeenAt` で署名され、editor の #151 ガードで署名が止まる
- **record の `proofSpec`** (#915): その record の cp を署名した仕様。新しく書くのは `typing-proof@2` だけで、#938 より前に書かれた legacy の record (`legacy-typing-proof@1.2.0`) が、最後の署名から 30 日残りうる。**項目の無い record (#915 より前の Worker が書いたもの) は legacy とみなし、形検査 (`isSessionRecord`) は legacy の record も受理し続ける** (壊れた record の 503 と混ぜない)。値がそのどちらでもなければ不正形 (503)。token の種類と食い違えば 409 `SPEC_MISMATCH` ([api.md](api.md)「`proofSpec`」)。1 つ前の Worker は項目を読まないので、戻しても record は読める

**移行 (#297 の台帳キー変更)**: 旧台帳 `session:{sessionId}:tabs` は読まれなくなり、TTL (当時 7 日) で自然消滅する。デプロイ直後の進行中セッションは台帳が空から数え直しになるが、cap が一時的に甘くなる側にしか倒れないので特別な移行作業は不要。record キーは据え置きなので署名の継続性 (`firstSeenAt`・冪等再送) には影響しない。

**firstSeenAt の分裂 (#151)**: KV は結果整合で他コロへの伝播に最大 ~60 秒かかる。cp 周期 (10〜20s) 内にコロ切替 (モバイル網等) が起きると、切替先では `existing=null` に見える。ここで署名すると**別の `firstSeenAt`** になり、verifier は全 envelope の firstSeenAt 完全一致を要求するため、proof に載ると正直な提出が丸ごと fail する。**2 つ目以降の cp は Worker が断り** (下の「record が無いとき」)、editor の `SignedCheckpointService` がバックオフ再送する (伝播後のリトライは正しい値で署名される)。editor は、既知の firstSeenAt と食い違う envelope を破棄する検査も残す (1 つ前の Worker と組み合わさったとき)。恒久対策は Durable Object への移行 (ADR-1416)。

### record が無いとき (#1010)

`SESSION_TTL_SECONDS` は 30 日で、`SESSION_TOKEN_MAX_AGE_MS` から決まる。record の期限は署名のたびに延びるので、**最後の署名から 30 日までは、課題を再開しても同じ `firstSeenAt` で署名が続く**。

`checkpointIndex > 0` なのに record が無いのは、期限切れか伝播の遅れ (#151) だけ (初回の保存に失敗したときは 503 で署名を返さない)。Worker は**署名も保存もせず** 409 `SESSION_RECORD_MISSING` を返す。署名して record を書いていた頃は、editor がその署名を破棄しても record が残り、次の cp が同じ index で 409 `CHECKPOINT_CONFLICT` になり続けた。伝播の遅れでも、正しい record を上書きして同じ結果になった。

editor は、応答の `serverTimestamp` と最後の署名の `serverTimestamp` の差で見分ける (どちらもサーバの時刻。端末の時計は使わない)。

| 差 | 扱い |
|---|---|
| 1 時間以内 (`RECORD_PROPAGATION_LIMIT_MS`) | 伝播の遅れとみなし、通常の失敗と同じく再送する |
| 1 時間を超える | record が消えたとみなし、そのタブの署名を止める。以後の cp は未署名のまま proof に残り、書き出しのログに署名の不足が出る |

30 日と比べないのは、後続の保存の失敗などで record がそれより早く消えることがあるため。record は戻らないので、止めたタブの署名は再開しない (新しいタブには付く)。

### KV の容量見積もりと枯渇時の挙動 (#330)

**授業・試験で使う環境 (staging / beta / production とも) は Workers Paid が前提**。Free の KV write は 1 日 1,000 回で、40 人の授業なら開始から数分で尽きる。KV を使う API は `/api/checkpoint/sign` だけ (`/api/session/start` と `/api/verify-captcha` は KV に触れない)。

**1 リクエストあたりの KV 操作** (`checkpoint.ts` の `signWithKv`):

| 場面 | read | write | 根拠 |
|---|---|---|---|
| 2 回目以降の署名 | 1 (session record) | 1 (session record) | 冒頭の `kv.get(sessionKey)` と、署名後の `put(sessionKey)` |
| タブの初回署名 (`isFirstCheckpoint`) | +1 (タブ台帳 `tabs:{sessionId}`) | +1 (台帳。そのタブが台帳に無いときだけ) | `get(tabsKey)` と `put(tabsKey)` |
| 冪等再送 / `NON_MONOTONIC` / `CHECKPOINT_CONFLICT` / `SESSION_LIMIT_EXCEEDED` / `SESSION_RECORD_MISSING` | 1 | 0 | 署名と `put` の前に return する |
| token の不備 (401) | 0 | 0 | token 検証は KV read より前 (不変条件 7) |
| `RATE_LIMITED` (429) | 0 | 0 | 頻度の上限の判定は KV read より前 (#1328) |

**見積もりの式**: 1 人あたりの cp 数/分 `N = max(60 / MAX_CHECKPOINT_INTERVAL_S, イベント数/分 ÷ MAX_EVENTS_PER_CHECKPOINT)`。`MAX_*` は記録の仕様で違う ([system-spec §4.5](../../../docs/system-spec.md)。`CheckpointManager.shouldCreateCheckpoint`): legacy は 10 秒・100 イベント ([ADR-0001](../../../docs/adr/0001-hybrid-checkpoint-trigger.md))、`typing-proof@2` は 20 秒・200 イベント ([ADR-1330](../../../docs/adr/1330-widen-v2-checkpoint-interval.md))。何も操作していない間は cp が出ないので 0 になる。間隔側は 6 件/分 (`typing-proof@2` は 3 件/分) で、どちらも 600 イベント/分を超えるとイベント側が支配する (1 打鍵は約 5 イベントなので、1 秒に 2 打鍵ほど)。

```
KV write ≈ 人数 × 分 × N + タブ数 × 1    (台帳の write)
KV read  ≈ 人数 × 分 × N + タブ数 × 1    (台帳の read) + 冪等再送・409 などの再送ぶん
```

例 (既定の `typing-proof@2`): 40 人 × 90 分 × 3 件/分 = 約 10,800 write (read もほぼ同数)。Free の 1 日 1,000 write は約 8 分で尽き、1 人あたりでも約 5.6 時間ぶんにしかならない。Paid なら月に含まれる 100 万 write の約 1% で、超過課金になっても write 分で 1 コマ約 $0.05。数字は上の式からの**机上の見積もり**で、負荷試験で確かめたものではない。

手元で模擬の KV を使って測った結果 (要求・再送・保存失敗の件数) と、実環境で測る計画は [load.md](load.md) (公開環境の人数の保証ではない。#1013)。

**Cloudflare の上限** (確認日 2026-11-01。出典: [KV limits](https://developers.cloudflare.com/kv/platform/limits/) / [KV pricing](https://developers.cloudflare.com/kv/platform/pricing/) / [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)。料金・上限は改定されうるので、判断の前に出典を見直すこと):

| | Free | Paid |
|---|---|---|
| KV read | 100,000/日 | 月 1,000 万を含み、超過は $0.50/100 万 |
| KV write | 1,000/日 (超えるとエラー) | 月 100 万を含み、超過は $5.00/100 万 |
| 同じキーへの write | 1 回/秒 | 1 回/秒 |
| Workers リクエスト | 100,000/日 (超えると Error 1027) | — |

**枯渇 (KV のエラー) 時の挙動** (read 失敗・初回の write 失敗・2 回目以降の write 失敗は `checkpoint.test.ts` のケースが押さえている。台帳の行はコード (`admitNewTab` と `registerTab` の `try/catch`) からの読み取り):

| 枯渇するもの | 挙動 | クライアント |
|---|---|---|
| read (session record) | 全署名が 503 `SESSION_STATE_UNAVAILABLE` (初回に限らない)。署名しない | editor の `SignedCheckpointService` がバックオフ再送 |
| write、タブの初回 cp | 503 `SESSION_PERSIST_FAILED`。署名済み envelope は破棄し、`console.error` に原因を出す | 同上 (`firstSeenAt` が固定されるまで署名は成立しない) |
| write、2 回目以降 | **200 のまま** envelope を返す (`console.error` に原因は出す)。record は更新されず (`lastCheckpointIndex` / `lastEnvelope` が古いまま)、次に書けた署名で追従する | 成功として扱う (失敗に気づかない) |
| read (タブ台帳) / write (台帳) | エラーにならない。台帳が読めなければタブ数の上限判定を飛ばし、書けなければ台帳が欠けて上限が甘くなる側にしか倒れない | 影響なし |

editor は署名を best-effort で扱い、export は `waitForFlush` が timeout で返るので止まらない。ただし署名待ちの cp は未署名のまま残る。write の枯渇後に始まるタブは初回 cp が 503 になって署名が付かない形で現れるので、授業・試験の前に Paid であることを確かめる。

**Free の write 上限はアカウント全体に掛かる** (namespace ごとではない)。同じアカウントの別の Worker や namespace の書き込みでも尽きるので、この namespace のメトリクスに書き込みがほとんど無くても上限に当たりうる。拒否された書き込みは namespace のメトリクスの書き込み回数に表れず、症状は「読み取りの『見つかりません』だけが増え、書き込みは 0、署名は 503 `SESSION_PERSIST_FAILED`」になる (実例は #1005。2026-12-11、staging が Free だった)。原因は Workers のログの `[checkpoint] ... write failed` で読める。報告から原因までの切り分けと復旧後の確認は [runbook.md](runbook.md)。

Durable Objects への移行 (ADR-1416) は段階ごとに進めている ([durable-object.md](durable-object.md))。Paid であれば、容量を理由に急ぐものではない。
