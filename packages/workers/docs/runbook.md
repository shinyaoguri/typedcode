# packages/workers — 運用手順 (署名が届かないときの切り分けと復旧後の確認)

授業・試験で「開始や提出前の認証は通るのに、提出物に時刻署名が付かない」「API が 503・429 を返す」と報告されたときに読む。[AGENTS.md](../AGENTS.md) の「触る前に読む」から入る。

`/health` が 200 でも、署名の経路が通るとは限らない。`/health` は署名鍵の自己検査だけで、KV と Turnstile を通らない ([README の `/health`](../README.md#get-health))。#1005 では、開始と提出前の認証が通り `/health` も正常なまま、KV の書き込み上限で署名が 0 件になった。そこで、HTTP ステータス・Worker のログ・KV の保存結果・提出物の署名を、この順に別々に確かめる。

## 記録に残さないもの

Issue・チャット・運用メモに、次のものを書き写さない。

- **個人のコード**: 提出物のソース、proof の `content`、export した ZIP そのもの。ZIP を Issue に添付しない (ソース・`sessionId`・開始トークンが入っている)
- **セッションを特定できる値**: `sessionId` / `tabId`、KV のキー (`session:…` / `tabs:…`)、開始トークン、利用者名を含みうる提出ファイル名
- **認証情報**: Turnstile の secret、署名鍵の JWK、Cloudflare / GitHub のトークン、試験の監督コード

書き残してよいのは、日時 (分の単位)、環境 (staging / beta / production)、エンドポイント、HTTP ステータスとエラーコード、ログの行の固定部分 (`[checkpoint] … failed:` と、続く例外のメッセージ)、件数、verify-cli の下に挙げる行 (`Root anchor:` / `Anchoring:` / `Timeline:` / `Total Events:` と、未署名の末尾の警告。どれも ID を含まない)。

KV の失敗のログ (`KV read failed` / `initial session record write failed` / `session record write failed (best-effort)`) は `sessionId` / `tabId` を出さない (`checkpoint.test.ts` の「keeps the sessionId and tabId out of the KV failure logs」が固定する)。不正形の record を読んだときの `[checkpoint] KV read failed: Error: malformed session record` も KV のキーを載せない (「rejects a malformed session record with 503 instead of throwing」が固定する)。不正形のタブ台帳を読んだときの `[checkpoint] tab registry read failed: Error: malformed tab registry` も同じ (「treats a malformed tab registry as unreadable instead of throwing」が固定する)。

## 1. 症状から入口を選ぶ

| 見えたもの | 主な原因 | 読む節 |
|---|---|---|
| `/api/checkpoint/sign` が 503 `SESSION_STATE_UNAVAILABLE` | KV の読み取り失敗、または record が不正形。Durable Object の失敗、保存先の設定の誤り | [3](#3-保存エラー-kv) |
| `/api/checkpoint/sign` が 503 `SESSION_PERSIST_FAILED` | タブの初回署名で KV の書き込みに失敗 (#1005 はこれ) | [3](#3-保存エラー-kv) |
| `/api/checkpoint/sign` が 409 `SESSION_RECORD_MISSING` | 最後の署名から 30 日を過ぎて再開したタブ、または KV の伝播の遅れ (こちらは再送で通る) | [kv.md「record が無いとき」](kv.md#record-が無いとき-1010) |
| `/api/checkpoint/sign` が 200 なのに署名が足りない | 2 回目以降の書き込み失敗 (応答は正常と同じ)、または editor が再送を諦めた | [3](#3-保存エラー-kv)・[5](#5-提出物の署名不足) |
| `/api/session/start` が 503 | Turnstile の siteverify に届かない (`[session/start] Turnstile verification unavailable:`) | [2](#2-http-ステータスとログを集める) |
| 429 で、本文が JSON の `code` (`TAB_LIMIT_EXCEEDED` / `SESSION_LIMIT_EXCEEDED`) | Worker の per-session の上限 ([api.md](api.md) のエラーコード) | [4](#4-http-429) |
| 429 で、`code` が `RATE_LIMITED` | Worker の `sessionId` ごとの要求頻度の上限 ([api.md](api.md)「sessionId ごとの要求頻度の上限」) | [4](#4-http-429) |
| 429 で、本文が JSON でない (Cloudflare のエラーページ) | ゾーンの Rate limiting rule | [4](#4-http-429) |
| `/health` が 503 | 署名鍵の設定 (`signing.reason` の固定コード) | [README の `/health`](../README.md#get-health) |
| 提出物を検証すると署名が 0 件・末尾だけ未署名 | 上のどれか (提出物だけでは原因まで決まらない) | [5](#5-提出物の署名不足) |

## 2. HTTP ステータスとログを集める

- **ブラウザ** (再現できる利用者・自分のテスト用セッション): 開発者ツールの Network で `/api/session/start` と `/api/checkpoint/sign` のステータスと応答の本文 (`code`) を見る。editor は失敗した署名を backoff で再送し (1・2・4・8・16・30・60 秒…)、10 回で諦めて Console に `[SignedCheckpointService] giving up on checkpoint event=<N> after 10 attempts: HTTP <status> …` を出す。諦めた cp は未署名のまま proof に残る
- **Worker のログ**: Cloudflare のダッシュボード → Workers & Pages → `typedcode-api` (staging は `typedcode-api-staging`、beta は `typedcode-api-beta`) → Logs。どの環境も、Worker が出した行 (`[checkpoint] …` など) は全件残る。成功した要求も含む要求ごとの記録が残るのは production だけで、staging と beta では `wrangler tail` を開いた状態で再現する ([operations.md](operations.md))。メンテナの手元からは `npx wrangler tail --config wrangler.staging.toml` (beta は `wrangler.beta.toml`、production は `wrangler.production.toml`) でも読める
- **429 の出どころ**: 応答に Worker の JSON (`{ "error", "code" }`) があれば Worker、無ければ Worker の手前で止まっている ([4](#4-http-429))

## 3. 保存エラー (KV)

`/api/checkpoint/sign` の KV の結果は、HTTP ステータス・エラーコード・Worker のログの組で見分けられる。4 つの組が互いに異なることを `checkpoint.test.ts` の「distinguishes normal, KV read failure, first write failure and later write failure by status, code and log」が固定する (#1012)。

| 結果 | HTTP / `code` | Worker のログ (`console.error` の固定部分) | 利用者側 |
|---|---|---|---|
| 正常 | 200 + envelope | なし | 署名が付く |
| KV の読み取り失敗 | 503 `SESSION_STATE_UNAVAILABLE` | `[checkpoint] KV read failed:` | editor が再送。通らなければ未署名のまま |
| 初回の保存失敗 (タブの 1 つ目の cp) | 503 `SESSION_PERSIST_FAILED` | `[checkpoint] initial session record write failed:` | 同上。KV が直るまでそのタブには 1 つも署名が付かない |
| 後続の保存失敗 (2 つ目以降) | **200 + envelope (正常と同じ)** | `[checkpoint] session record write failed (best-effort):` | 署名は付く。KV の record は 1 つ前のまま残り、次に書けた署名で追いつく |

- **後続の保存失敗は応答では分からない**。ログの行だけが手掛かりになるので、200 しか見えていなくても Worker のログを `write failed` で探す
- 台帳の失敗 (`[checkpoint] tab registry read failed:` / `tab registry write failed:`) は利用者に影響しない (タブ数の上限が甘くなる側にしか倒れない)
- 署名そのものの失敗 (`[checkpoint] signing key resolution failed:` / `signing failed:`) は 500 で、`/health` と同じく鍵の設定を疑う
- **書き込みの失敗の多くはアカウントの KV の上限**。Free の書き込み上限 (1 日 1,000 回) はアカウント全体に掛かり、拒否された書き込みは namespace のメトリクスに出ない。プランと症状の読み方は [kv.md](kv.md)「KV の容量見積もりと枯渇時の挙動」

**記録の保存先が Durable Object の環境** (`/health` の `checkpointStore` が `durable-object`。[durable-object.md](durable-object.md)) では、読み取りと保存の失敗はどの回も 503 `SESSION_STATE_UNAVAILABLE` になる。ログは `[checkpoint] signing session object failed:` (配信の更新やオブジェクトの再起動でも 1 回ずつ出る。再送で通れば対応は要らない)。`[checkpoint] session record backup to KV failed (signature kept):` は、KV に切り戻したときにだけ響く。`checkpointStore` が `misconfigured` なら、署名はすべて 503 で、`CHECKPOINT_STORE` の値か binding を直す。Durable Object の側が原因で署名が止まり続けるなら、保存先を KV へ戻す ([operations.md](operations.md)「Durable Object と記録の保存先」の「保存先を戻す」)。

## 4. HTTP 429

- **Worker が返す 429** (本文が JSON で `code` がある): `TAB_LIMIT_EXCEEDED` (1 セッションのタブが 64 を超えた) と `SESSION_LIMIT_EXCEEDED` (1 タブの署名が 50,000 を超えた)。授業の通常の操作では届かない数なので、同じセッションを開き直し続けるクライアントの不具合や濫用を疑う。どちらも Worker のログには行を出さない
- **Worker が返す 429 のうち `RATE_LIMITED`** (#1328): 同じ `sessionId` の要求が 60 秒に 600 件を超えた。上の 2 つと同じく、ログに行は出さない (要求ごとの記録の HTTP 429 だけが残る)。editor は再送するので、1〜2 分で署名が付けば対応は要らない。正規の利用で届くのは、長い通信断の間に溜めた署名を一度に送ったときだけなので、断の心当たりが無いのに続くなら、同じセッションで要求を繰り返すクライアントの不具合や濫用を疑う。上限の計算は [api.md](api.md)「sessionId ごとの要求頻度の上限」
- **頻度の上限が効いていない**: ログに `[checkpoint] rate limit check failed (signing anyway):` があれば、binding の呼び出しが失敗し、数えずに署名している。署名には影響しない
- **Worker の手前で返る 429** (本文が JSON でない): ゾーンの Rate limiting rule ([api.md](api.md)「Rate Limiting の設定」)。Worker まで届かないので Worker のログには何も残らず、ダッシュボードのゾーンの Security → Events に、そのルールの一致として残る。学内で出口 IP を共有する授業では、同じ IP からの件数が 1 人の何十倍にもなる。上限値の決め方と、実際に当たっているかの確かめ方は api.md の同じ節にある
- 429 で署名が止まると、提出物は「末尾だけ未署名」になりやすい (提出の直前に件数が集中する)。開始時の `/api/session/start` が止まると、そのタブは開始トークンを持たず、署名も要求できない

## 5. 提出物の署名不足

提出物 (export した ZIP) は verify-cli で見る。ビルド済みなら `node packages/verify-cli/dist/cli.js`、リポジトリからは `npx tsx packages/verify-cli/src/cli.ts`。staging で作った proof には `--allow-staging-keys`、beta で作った proof には `--allow-beta-keys` を付ける (付けないと、その環境の鍵の署名は時刻証拠に数えず、`unanchored` / `unavailable` と出る)。

```bash
npx tsx packages/verify-cli/src/cli.ts <提出物.zip> --mode fast                       # 人が読む
npx tsx packages/verify-cli/src/cli.ts <提出物.zip> --mode fast | grep -E '^(Timeline|Total Events|Root anchor|Anchoring):|unsigned tail'
```

見る行と、3 つの場合の実際の出力 (手元の dev サーバで作った proof。#1012 で確かめた):

| 確かめること | 見る行 | 正常 | 署名 0 件 | 末尾だけ未署名 |
|---|---|---|---|---|
| 開始トークン | `Root anchor:` | `VERIFIED (server-anchored chain root)` | `VERIFIED (server-anchored chain root)` | `VERIFIED (server-anchored chain root)` |
| 署名数 | `Anchoring:` | `VERIFIED (2 signed checkpoints, 100.0% coverage, last signed event #129)` | `unavailable (no signed checkpoints)` | `VERIFIED (1 signed checkpoints, 16.6% coverage, last signed event #99)` |
| 最終イベントへの署名 | `Total Events:` と `last signed event #` | `130` と `#129` (= 総数 − 1) | — | `604` と `#99`。続けて `  ! 504 trailing events are not covered by a signed checkpoint (unsigned tail)` |
| まとめ | `Timeline:` | `ANCHORED` | `PARTIAL` | `PARTIAL` |

- `Timeline:` は 0 件と末尾だけ未署名のどちらも `PARTIAL` になる。違いは `Anchoring:` の行 (署名数) と `unsigned tail` の警告で読む
- 開始トークンが無いと `Root anchor: unanchored (no session start token — offline fabrication possible)` になり、署名も 0 件になる (sign は開始トークンを前提にする)
- `Integrity:` は署名の有無で変わらない。署名不足は改ざんではない

まとめて数えるときは受理ポリシーのフラグを使う (終了コードと `--result-json` の `policyViolations` で読む。採点の条件を変えるためではなく、件数を数えるため):

| フラグ | 正常 | 署名 0 件 | 末尾だけ未署名 |
|---|---|---|---|
| `--require-signed-checkpoints` | exit 0 | exit 1 (`signed-checkpoints-missing`) | exit 0 |
| `--require-final-anchor` | exit 0 | exit 1 (`terminal-anchor-missing`) | exit 1 (`terminal-anchor-missing`) |

editor で作った proof に対するこの表は、E2E の `fault-checkpoint-sign.spec.ts` (署名 0 件) と `verify-cli-strict-sparse.spec.ts` (末尾だけ未署名) が固定する。正常の場合は `happy-path.spec.ts` (手元) と `deployed.spec.ts` (staging。CI の `e2e-dev`) が、開始トークン・署名数・最終イベントへの署名を proof から見る。

読み方の目安: 開始トークンがあって署名が 0 件なら、署名の経路が最初から通っていない (初回の保存失敗・429)。末尾だけ未署名なら、途中で止まった (授業の途中で KV の上限に当たった・提出の集中で 429・最後にオフライン)。原因は提出物だけでは決まらないので、2・3・4 と突き合わせる。

## 6. テスト用セッションで通しを確かめる

利用者のセッションを使わず、自分のテスト用セッションで作成・打鍵・ZIP 出力・検証を通す。staging は Turnstile の公開テストキーで動くので、staging の URL をそのまま開けばよい (ADR-0049)。production は本物の Turnstile なので、人がブラウザで開く (認証を迂回しない)。

1. プライベートウィンドウで `/casual` を開き、数行打つ。10 秒以上かけるか 100 イベント以上打って、署名付きの cp ができるようにする。同期の表示が終わってから、左のダウンロードボタンで ZIP を出す
2. [5](#5-提出物の署名不足) のコマンドで検証し、`Root anchor: VERIFIED`、`Anchoring: VERIFIED (N signed checkpoints, …)` の N が 1 以上、`last signed event #` が `Total Events:` − 1、`unsigned tail` の警告が無い、`Timeline: ANCHORED` を確かめる。`--require-signed-checkpoints --require-final-anchor` を付けて exit 0 になることでもよい
3. 違いを見たいときは、開発者ツールの Network の「Block request URL」に `*/api/checkpoint/sign` を入れる。打鍵の前に入れると署名 0 件、1 つ目の署名が付いた後に入れて打ち続けると末尾だけ未署名の proof になる。ブロックしたまま export し、2 と同じ行を比べる (5 の表と同じ見え方になる)

記録には 2 の行と終了コードだけを書く。ZIP は手元で消す。

## 7. 復旧後の再確認

1. `/health` が 200 で `signing.ok: true` (署名鍵だけの確認)
2. 障害の起きた環境で [6](#6-テスト用セッションで通しを確かめる) を通し、正常の行が出る
3. staging なら、Actions の Deploy の `e2e-dev` を再実行して通る (`deployed.spec.ts` が開始トークン・署名数・最終イベントへの署名を見る)
4. Worker のログに、復旧の時刻より後の `[checkpoint] … write failed` / `KV read failed` が出ていない
5. 障害の間に作られた提出物は、後から署名を足せない。数えるときは 5 のフラグで件数だけを出す (誰の提出物かは記録しない)。扱いの判断は授業・試験の担当者が行い、この手順は採点の条件を変えない
6. 記録には、障害の時間帯 (分の単位)、環境、ステータスとコード、ログの固定部分、件数、確かめた手順の番号を書く ([記録に残さないもの](#記録に残さないもの))
