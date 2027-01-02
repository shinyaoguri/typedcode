# packages/workers — エラーコード・CORS・濫用防止

`/api/checkpoint/sign` と `/api/seb/*` のエラーコード、token と cp の仕様の選び方 (`proofSpec`)、CORS の許可判定 (`ALLOWED_ORIGINS`)、上限と Rate Limiting を触るときに読む。[AGENTS.md](../AGENTS.md) から移した節で、エンドポイントの一覧と不変条件は AGENTS.md にある。

## エラーコード (`/api/checkpoint/sign`)

| Code | HTTP | 意味 |
|---|---|---|
| `SCHEMA_INVALID` | 400 | リクエスト body のスキーマ違反 |
| `TOKEN_REQUIRED` | 401 | `sessionStartToken` 不在 (ADR-0027。KV read より前に弾く) |
| `TOKEN_INVALID` | 401 | token の署名 / registry / 形式が不正、または発行をやめた仕様の token (legacy は #938、`session-token@1` は #1403)。内部理由はログのみ |
| `TOKEN_SESSION_MISMATCH` | 401 | `token.payload.sessionId` ≠ `input.sessionId` (token 使い回しで新規 sessionId を連打する手口を塞ぐ) |
| `TOKEN_EXPIRED` | 401 | `token.payload.issuedAt` から `SESSION_TOKEN_MAX_AGE_MS` (30 日) を超えている (#227。KV read より前)。editor は恒久失敗にせず、より新しい token が解決されたら再送する |
| `SPEC_MISMATCH` | 400 | body の `proofSpec` が token の種類と違う (番号は版によらない。#915 / #1142)。発行できる仕様が `typing-proof@2` だけの間は返らない (#938)。token の検証の後・KV read より前 |
| `SPEC_MISMATCH` | 409 | KV の record (同じ `sessionId` / `tabId`) を別の種類の token で署名してきた (#915)。起きうるのは、#938 より前に書かれた legacy の record だけ。項目 `proofSpec` の無い record も legacy とみなす |
| `TAB_LIMIT_EXCEEDED` | 429 | 1 セッションのタブが `MAX_TABS_PER_SESSION` (64) を超える。KV では台帳 (`tabs:{sessionId}`)、Durable Object では記録の行を数える |
| `RATE_LIMITED` | 429 | 同じ `sessionId` からの要求が、短い時間に集中しすぎた (#1328。KV read より前)。editor は待ち行列に残して backoff で再送する ([sessionId ごとの要求頻度の上限](#sessionid-ごとの要求頻度の上限-1328)) |
| `NON_MONOTONIC` | 409 | `checkpointIndex` が単調増加していない |
| `CHECKPOINT_CONFLICT` | 409 | 同一 index で内容不一致 (冪等性が成立しない) |
| `SESSION_RECORD_MISSING` | 409 | `checkpointIndex > 0` なのに record が無い (#1010)。期限切れか、別コロへの伝播の遅れ (#151)。**署名も保存もしない**。body の `serverTimestamp` (サーバの今の時刻) で、editor がどちらかを見分ける ([kv.md](kv.md)「record が無いとき」) |
| `SESSION_LIMIT_EXCEEDED` | 429 | KV の `SESSION_MAX_CHECKPOINTS` 超過 |
| `SIGNING_KEY_NOT_CONFIGURED` | 500 | `CHECKPOINT_SIGNING_KEY_*` 未設定 |
| `SIGNING_KEY_UNKNOWN` | 500 | `keyId` がレジストリに存在しない |
| `SIGNING_KEY_MISMATCH` | 500 | env の秘密 JWK がレジストリの同 `keyId` の公開鍵と対ではない (JWK の差し替えミス。署名前に検知) |
| `SIGNING_KEY_INVALID` | 500 | レジストリの署名鍵が現時点で無効 (revoked / 有効期間外 / 日時 parse 不能。`checkRegistryKeyValidityAt`)。`revokedAt` が未来の鍵は警告ログのみで署名する |
| `SIGNING_ERROR` | 500 | 署名計算で予期しない失敗 |
| `SESSION_PERSIST_FAILED` | 503 | **初回** checkpoint の KV 書き込み失敗。`firstSeenAt` が固定されないため署名済み envelope は返さずクライアントにリトライさせる (2 回目以降の書き込み失敗は best-effort で 200)。Durable Object では返らない (保存の失敗はどの回も下の 503) |
| `SESSION_STATE_UNAVAILABLE` | 503 | KV の**読み取り**失敗、または読めた record が不正形 (#297)。「existing = null」と混同すると既存セッションに別の `firstSeenAt` で署名してしまう (#151/#153) ため、署名せずリトライさせる。Durable Object の呼び出し・保存の失敗と、`CHECKPOINT_STORE` の設定の誤りも同じ応答 |

表の KV の record は、記録の保存先が Durable Object のとき ([durable-object.md](durable-object.md)) はオブジェクトの中の記録に読み替える。コードと応答の形は保存先によらず同じ。

`SCHEMA_INVALID` には `sessionId` / `tabId` の文字種違反 (`^[A-Za-z0-9._-]+$` 外。#297) と、`proofSpec` の値域の外 (型違い・`null` を含む。#915) も含む。

## `proofSpec` (token と cp の仕様。#915)

発行するのは `typing-proof@2` (docs/system-spec.md §4.12。#1142) の token と署名 cp だけ。editor の session/start は、いつも `proofSpec: "typing-proof@2"` を送る (#963 / #1386)。次の 2 つは発行をやめた。

- **legacy** (`version: 1`。#938): `proofSpec` の省略と `legacy-typing-proof@1.2.0` は 400、手元に残った legacy の token は 401。切り替えより前から続く legacy のタブは、editor が 401 を恒久の拒否として扱い、署名無しで記録を続ける。それまでに得た署名は proof に残り、検証もこれまでどおり通る。省略を legacy と読む古い editor は `v1.5.1` までなので、`typing-proof@2` を書く最初の正式版の**次の**版で撤去した (AGENTS.md の不変条件 10)
- **`typing-proof@1`** (#1403): 要求は 400、手元に残った `session-token@1` は 401

| エンドポイント | `proofSpec` | 結果 |
|---|---|---|
| `/api/session/start` | `typing-proof@2` | `session-token@2` (`poswIterations` は無い) |
| `/api/session/start` | 省略・それ以外 (型違い・`null`・`legacy-typing-proof@1.2.0`・`typing-proof@1` を含む) | 400 (Turnstile を呼ぶ前) |
| `/api/checkpoint/sign` | 省略 | token の種類で署名 (`session-token@2` → `signed-checkpoint@2`) |
| `/api/checkpoint/sign` | token の種類と同じ | 同上 |
| `/api/checkpoint/sign` | token の種類と違う | 400 `SPEC_MISMATCH` (発行できる仕様が 1 つの間は返らない) |
| `/api/checkpoint/sign` | 値域の外 (`legacy-typing-proof@1.2.0` を含む) | 400 `SCHEMA_INVALID` |

- **cp の種類はクライアントに選ばせない**: `proofSpec` は食い違いを早く落とすための申告で、署名する仕様は検証した token の種類 (shared の `sessionTokenSpecOf`) が決める。種類は `kind` だけでなく `specVersion` と `proofSpec` の組で見分け、発行できる仕様に当たらない token は、署名を見ずに 401 `TOKEN_INVALID`
- token の検証は種類ごとの検証器 (`typing-proof@2` は `verifySessionTokenV2WithRegistry`。registry-only) で行い、環境の照合 (#321)・sessionId の照合・30 日の期限 (#227) はどの種類にも同じく掛ける
- KV の record は署名した仕様を `proofSpec` に持つ ([kv.md](kv.md))。同じ `sessionId` / `tabId` で別の種類の token が来たら (legacy の record に `session-token@2` が来たとき) 409 `SPEC_MISMATCH` にし、cp の連鎖 (`previousSignedCheckpointHash`) と冪等の返却 (`lastEnvelope`) が種類をまたがないようにする。token・要求・record の全組の結果は `src/__tests__/checkpointSpecMatrix.test.ts` の表にある
- 値域は shared の `ISSUABLE_SPEC_IDS`。workers は仕様の識別子・反復数・kind を書き写さない。仕様ごとの分岐は `default` の無い `switch` で、`ISSUABLE_SPEC_IDS` に足して分岐を忘れると型検査が落ちる。応答の形 (`{ success, token }` / `{ envelope }`) は種類によらず同じ (AGENTS.md の不変条件 10)

## SEB の記録 (`/api/seb/nonce`・`/api/seb/attest`。#1052)

手順・nonce の形・この記録で言えないことは [system-spec §4.12](../../../docs/system-spec.md) の「SEB の中で受けた記録の手順」。実装は `src/sebAttestation.ts`。

| エンドポイント | 本文 | 応答 |
|---|---|---|
| `/api/seb/nonce` | `{ sessionStartToken, chainHash }` | `{ nonce }` |
| `/api/seb/attest` | `{ sessionStartToken, nonce, url, configKeyHash, browserExamKeyHash }` (`browserExamKeyHash` は無ければ `null`) | `{ attestation }` (`seb-attestation@1` の envelope) |

- 見る順は、本文の形 → token → 署名鍵 → 要求の頻度 → nonce → `sessionId` → URL → 署名。token の検証・署名鍵の解決・要求の頻度の上限 (binding も数も) は `/api/checkpoint/sign` と同じ関数で、そのコード (`SCHEMA_INVALID`・`TOKEN_REQUIRED`・`TOKEN_INVALID`・`TOKEN_EXPIRED`・`SPEC_MISMATCH` 400・`RATE_LIMITED`・`SIGNING_KEY_*`・`SIGNING_ERROR`) も同じ意味で返る。受けるのは `session-token@2` だけで、legacy の token は `TOKEN_INVALID` になる (#938)
- **状態を持たない**: KV にも Durable Object にも触れず、使った nonce も覚えない。期限 (2 分) の中の使い回しは防がない
- **期待する Config Key は照合しない**: workers は問題パッケージを知らない。照合は採点側 (system-spec §6.4)
- `sessionId`・URL・nonce はログにも応答の文面にも出さない

加えて返すコードは次のとおり (どれも 400)。

| Code | 意味 | editor の扱い |
|---|---|---|
| `NONCE_INVALID` | nonce の形か署名が不正 | その起動ではやめる |
| `NONCE_EXPIRED` | 期限切れ、発行の時刻が未来、発行の後に署名鍵が替わった | nonce から取り直す |
| `NONCE_SESSION_MISMATCH` | nonce と token の `sessionId` が違う | その起動ではやめる |
| `URL_NOT_ALLOWED` | URL の origin が許可リストに無い、`http(s)` でない、資格情報を含む | 同上 |
| `URL_NONCE_MISMATCH` | URL のクエリの `sebNonce` が 1 つでない、または送られた nonce と違う | 同上 |

## CORS と濫用防止の設計

CORS は `ALLOWED_ORIGINS` (env var, カンマ区切り) による**許可リスト方式**で実装する (`src/cors.ts` の `resolveCorsOrigin`)。SEB の記録も、署名してよい URL の origin を同じ関数で決める (#1052)。

許可判定の優先順位 (**fail-closed**):

1. `ALLOWED_ORIGINS` に一致 (**完全一致** or `https://*.domain` の**サブドメイン wildcard**) → その Origin を reflect
2. `ENVIRONMENT === 'development'` のとき `localhost` / `127.0.0.1` → 自動許可 (DX)
3. それ以外 → `Access-Control-Allow-Origin` を**付与しない** (ブラウザのクロスオリジン読み取りを拒否)

`/api/*` はワイルドカード `*` を一切返さない (Origin 不在のリクエストにはヘッダ自体を付けない)。許可オリジンは `wrangler.{production,beta,staging}.toml` の `[vars]` に直接 commit する (公開ドメインでありシークレットではない)。

例外は `/health` だけで、いつも `Access-Control-Allow-Origin: *` を返す (#1506)。別の origin の状況ページ ([packages/verify/docs/status-page.md](../../verify/docs/status-page.md)) が版を読むためで、応答は利用者のデータも秘密も含まない読み取り専用のもの。

**fail-closed**: 非 development で `ALLOWED_ORIGINS` が空 / 不一致なら拒否する。以前は未設定時に任意 Origin を reflect する fail-open だったが、staging/production (と beta) の config に値を commit したため廃止した。**新しい環境を追加するときは `ALLOWED_ORIGINS` の設定が必須** (未設定だとフロントから API を読めない)。

**API を呼ぶのは editor の Pages プロジェクトだけ**なので、許可する origin はそのプロジェクトの分だけ。verify と author は別の Pages プロジェクト・別の origin (#857 / #858。production は `https://verify.typedcode.dev` と `https://author.typedcode.dev`) だが、Worker の API を呼ばないので `ALLOWED_ORIGINS` に足さない (ADR-0052 §3)。実際の設定:

| 環境 | Worker | `ALLOWED_ORIGINS` | 理由 |
|---|---|---|---|
| production | `typedcode-api` | `https://typedcode.dev,https://typedcode.pages.dev` | カスタムドメイン + 既定 pages.dev |
| beta | `typedcode-api-beta` | `https://beta.typedcode.dev` | beta のカスタムドメインだけ。Pages の alias (`beta.typedcode.pages.dev`)・staging・production の editor は通さない (`cors.test.ts` と配信後の検査の `CHECK_DENIED_ORIGINS` が見る。#845) |
| staging | `typedcode-api-staging` | `https://*.typedcode.pages.dev` | 開発版 (`dev.typedcode.pages.dev`) + PR プレビュー (`pr-<PR 番号>.typedcode.pages.dev`) を許可 |
| dev (local) | (local) | 未設定 | `ENVIRONMENT=development` で localhost 自動許可 |

`*.domain` wildcard は **1 段以上のサブドメインを要求** し (apex は含めない)、先頭リテラルドット要求で `https://eviltypedcode.pages.dev` のような prefix 偽装を弾く。`*.pages.dev` のように広げると他人の Pages サイトまで通るので**自プロジェクト配下に限定**すること (`<branch>.<project>.pages.dev` は自プロジェクトの branch alias に限られる)。新しいカスタムドメイン (例: `www.`) を足すときは production の `ALLOWED_ORIGINS` に追記する。

**CORS の限界と濫用防止**: CORS はブラウザのクロスオリジン**読み取り**のみを制限し、サーバ間アクセス (curl 等) は防げない。`/api/checkpoint/sign` は「任意 content への serverTimestamp 付き署名」を返すだけで、それ自体は何の権限も与えない (署名は『この内容がこのサーバ時刻に提示された』ことしか証明しない)。署名 API の濫用に対する実際の防御線は:

- **per-(sessionId, tabId) 上限** (タブ単位。名前は `SESSION_` だが per-tab): `SESSION_MAX_CHECKPOINTS` (50,000) と `SESSION_TTL_SECONDS` (30 日)。ただし `sessionId`/`tabId` はクライアント任意文字列なので**新規 sessionId を連打されると効かない** (per-key 上限のため)
- **sessionId ごとの要求頻度の上限**: Workers の Rate Limiting binding (#1328。[下の節](#sessionid-ごとの要求頻度の上限-1328))。上の件数の上限は累計なので、短い時間の集中はこちらで抑える
- **入力サイズ上限**: `MAX_JSON_BODY_BYTES` (8KiB。`src/body.ts`) を**全 POST で読み込み中に強制** (Content-Length は信用せず実バイトで打ち切り、Turnstile fetch・署名・KV に触れる前に 400)。Turnstile トークンは型・非空・`MAX_TURNSTILE_TOKEN_LENGTH` (2048) を検査。スキーマ厳格化 (64-hex / 最大長) も併用
- **IP / グローバル rate limit**: Cloudflare の WAF / Rate Limiting Rules に委譲 (Worker コード外。下記の通り**必ず設定する**)

### sessionId ごとの要求頻度の上限 (#1328)

`/api/checkpoint/sign` は、Workers の [Rate Limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) `CHECKPOINT_SIGN_RATE_LIMITER` で、`sessionId` ごとの要求を **60 秒あたり 600 件**に抑える。超えたら 429 `RATE_LIMITED`。設定は `wrangler.{staging,beta,production}.toml` の `[[ratelimits]]` (`namespace_id` は環境ごとに変える。同じ ID は、Worker が違っても数を共有する)。

- **置く場所**: token・環境・`sessionId`・期限の検査と署名鍵の解決の後、KV read の前。token の不備 (401) は数に入らず、止めた要求は KV を読まない。冪等再送と 409 になる要求は数に入る (どちらも KV を読むため)
- **キーは検証済みの `sessionId`**。IP は使わない (教室では出口 IP を共有する。#1011)
- **数は概算**: Cloudflare の拠点ごとに数え、数の同期は裏で行われるので、上限を少し超えて通ることがある。集中を抑えるためのもので、厳密な上限ではない。**費用の歯止めでもない** (上限いっぱいで送り続ければ、1 セッションで 1 日 86 万件ほど通る)。断った要求は数に足されない (上の文書。2026-12-26 に確認)
- **制限の故障では止めない**: binding が無い (手元の `npm run dev`) か `limit()` が例外を投げたら、そのまま署名へ進む。例外は `[checkpoint] rate limit check failed (signing anyway):` としてログに残る
- `/api/seb/*` (#1052) も同じ binding で同じ数に入る。試験を開くたびに 1 タブ 2 件なので、下の計算はほとんど変わらない
- token の無い要求、`/api/session/start`、`/api/verify-captcha` は対象外 (検証済みのキーが無い)。下の Rate limiting rule が受け持つ

**正規の利用が 600 件に収まる計算**。1 人が 60 秒に出す要求は、その間に作る cp と、それまでに溜まっていた cp の数に、失敗の再送を足したものになる (1 タブは 1 つずつ順に送り、署名が付いた cp は送り直さない。再送は backoff で間が空くので、1 タブで 1 分に 6 件ほどまで)。溜まる数を決めるのは打鍵の合計で、開いているタブの数ではない (操作していないタブは cp を作らない)。

| 場面 | 60 秒の要求 | 600 件までの余裕 |
|---|---|---|
| 打鍵が続く (時間トリガだけ) | legacy は 6 件、`typing-proof@2` は 3 件 | 100 倍・200 倍 |
| 速い打鍵 (毎秒 10 打鍵、約 3,000 イベント/分) | legacy は 30 件、`typing-proof@2` は 15 件 | 20 倍・40 倍 |
| 5 分の断の後に 1 タブが復帰 | 溜まった 30 件 (legacy) + 新しい分。手元の測定では約 14 秒で送り終えた ([load.md](load.md)) | 約 16 倍 |
| 5 分の断の間に 4 タブへ書き分け、同時に復帰 | 合計は同じ 30 件 + 新しい分 | 約 16 倍 |
| 4 タブがどれも 30 件ずつ溜めて同時に復帰 (20 分の断に当たる) | 120 件 + 新しい分 | 約 4.7 倍 |

- **収まらなくなる所**: 1 つのセッションで、送っていない cp が約 600 件溜まったとき。時間トリガだけなら legacy で約 100 分、`typing-proof@2` で約 200 分、断の間も打ち続けた場合に当たる。上の速い打鍵を休まず続けると legacy で約 20 分
- **超えても署名は失われない**: editor は知らない `code` の失敗を backoff で再送する。同じ cp の 10 回の試行の間隔は、最も短く散っても合計 2 分ほどあり、数える窓 (60 秒) より長い。その間に数が戻って署名が付く (遅れるだけで、cp は断念されない)

上限値を変えるときは、この計算を直してから 3 つの設定を揃えて変える (`signRateLimit.test.ts` が値と `namespace_id` を見る)。

### Rate Limiting の設定 (#136・defense-in-depth)

**恒久対策は実装済み** (ADR-0027): `/api/checkpoint/sign` は `sessionStartToken` 前提になり、無認証リクエストは KV に触れる前に 401 で棄却される。新規 sessionId の作成コストは Turnstile 1 回に転嫁され、tabId 連打も per-session タブ台帳 (64) で有界。Rate Limiting Rule は **defense-in-depth** として引き続き推奨する (ECDSA 検証そのものの CPU コストと、session/start への負荷を抑える)。

**上限値は 1 人の頻度からではなく、出口 IP を共有する人数から決める** (#1011)。Rate limiting rule は既定で送信元の IP ごとに数える。学内ネットワークでは教室・建物の端末が少数の出口 IP (NAT・プロキシ) を共有しうるので、1 つの IP の数には、その出口の後ろにいる全員の要求が足し合わされる。

**1 人あたりの要求の件数** ([kv.md](kv.md)「KV の容量見積もりと枯渇時の挙動」の見積もりと同じ式):

| API | 1 人あたり | いつ集中するか |
|---|---|---|
| `/api/checkpoint/sign` | 打鍵中のタブ 1 つにつき `N = max(6, イベント数/分 ÷ 100)` 件/分 (cp は 10 秒ごとか 100 イベントごと)。`typing-proof@2` のタブは `N = max(3, イベント数/分 ÷ 200)` 件/分 (20 秒ごとか 200 イベントごと)。間隔の正本は [system-spec §4.5](../../../docs/system-spec.md)。操作していないタブは 0 | 提出時 (export が最終イベントの cp に署名を求める)。失敗すると editor が backoff で再送する (1・2・4・8 秒…、最大 10 回) |
| `/api/session/start` | タブを開くごとに 1 件 | 授業・試験の開始時 (全員がほぼ同時に開く) |
| `/api/verify-captcha` | export の前の認証で 1 件 | 提出時 |

KV の見積もりは KV に触れた要求だけを数えるが、Rate limiting rule は 401・409・冪等再送を含むすべての要求を数える。

**例: 100 人が 1 つの出口 IP を共有する授業**。各自が 1 タブで打鍵を続けると、`/api/checkpoint/sign` だけで 100 × 3 = **300 件/分**になる (既定の `typing-proof@2` の、時間トリガだけの定常分。打鍵が速い・再送が重なるとさらに増える)。以前の設定例「同一 IP から 60 秒あたり 60 件」は 1 人の利用 (数秒〜十数秒に 1 回) から決めた値で、3 件/分の利用者 20 人ぶんにしかならない。この授業では定常時から要求の約 8 割が止められ、editor は再送を 10 回で諦める。止められた cp は未署名のまま残り、提出時の集中で最終イベントにも署名が付かない (検証では `Timeline: PARTIAL`・`unsigned tail`。[runbook.md](runbook.md)「提出物の署名不足」)。開始時に `/api/session/start` が止められたタブは開始トークンを持たず、署名も要求できない。実際の件数は操作の頻度・空のデータ・再送・出口の分散で変わるので、上の数は目安で、負荷試験で確かめたものではない。

**上限値を決める手順**:

1. **出口を共有する最大人数 P を見積もる**: 学内ネットワークの管理者に、教室・建物ごとの出口 IP の数を確かめる。同じ出口の後ろで同時に TypedCode を使う授業があれば、その人数も足す。分からなければ、同時に使う全員が 1 つの IP を共有すると仮定する
2. **定常分**: 1 人が同時に打鍵するタブの数を T (通常は 1) として、`/api/checkpoint/sign` は P × T × 6 件/分 (全員が `typing-proof@2` なら × 3)。打鍵が速いときは、上の表の式のイベント側で見積もる
3. **集中分を足す**: 提出時は、全員の最終 cp の署名 (P × T 件) と再送が 1〜2 分に重なる。開始時は `/api/session/start` が P × 開くタブの数だけ、1 分ほどに重なる。集計期間が 1 分より短いとき、定常分は期間の長さに比例して減るが、集中分は 1 つの期間に収まりうるので割り引かない
4. **CORS の事前確認 (OPTIONS) を足す**: ブラウザは URL ごとに、初回と期限切れの後に OPTIONS を送り、これも 1 件と数えられる。最も重なる場合として、集中分と同じ件数を足す。メソッドで絞れる Business 以上で POST だけを数えるなら、足さなくてよい
5. **余裕を掛ける**: 再送や打鍵の速い利用者のぶんを見込み、2 倍程度を上限値にする。例の授業 (P = 100、T = 1、集計期間 1 分) なら、`/api/checkpoint/sign` は (600 + 100) × 2 = 1,400 件/分、`/api/session/start` は 100 × 2 = 200 件/分が目安 (POST だけを数える場合)。Free (10 秒・1 本) で P = 300 なら、定常分 150 + 提出の集中 600 (人間確認と最後の署名) + 事前確認 600 の 2 倍で、2,700 件 / 10 秒。切り上げて 3,000 件 / 10 秒を案にする (#1329。まだ置いていない)
6. **ルールを書く**: Cloudflare ダッシュボード → API のホストのゾーン → Security → WAF → Rate limiting rules に置く。式に使える項目とルールの数はプランで違う (下の表)
   - **Free**: パスしか選べないので、`URI Path` が `/api/` で始まる 1 本にまとめ、全 API の件数を足した値を上限にする。**ホストを選べないので、同じゾーンの beta と production の両方に掛かる** (数は IP ごと)。上限の低いルールを試すときは、production の API が同じゾーンに無い間に行う
   - **Business 以上**: `URI Path eq "/api/checkpoint/sign"` かつ method POST と、`/api/session/start` の 2 本に分けられる (Pro はメソッドを選べない)

   集計の単位と集計期間に選べる値はプランで違う (下の表)。IP でしか数えられないなら、上の P から決める。Business 以上で選べる `IP with NAT support` は、出口を共有する利用者を分けて数えうるので、選べるなら検討する。超えたときの動作は `Block` にする (`Managed Challenge` は editor の fetch が解けないので、API に対しては止めるのと同じになる)

**実際の API ホストに掛かっている制限を確かめる** (設定を変えずに読むだけ):

1. **API のホストを知る**: editor を開き、開発者ツールの Network で `/api/session/start` の要求先のホストを見る。ホストはビルドの `VITE_API_URL` で決まり、GitHub の secret なのでリポジトリからは読めない
2. **ゾーンのルールが当たるホストか確かめる**: Rate limiting rule はゾーン (自分のドメイン) の設定で、そのゾーンのホスト名への要求にだけ掛かる。beta は `wrangler.beta.toml` でカスタムドメイン (`api-beta.typedcode.dev`) を付けている。staging と production の設定には route もカスタムドメインも無いので、リポジトリの設定では `*.workers.dev` だけで配信される (production は #1329 で移す)。**カスタムドメインを付けた環境でも、`*.workers.dev` を開けている間は、そちらから制限を迂回できる**。**ホストが `*.workers.dev` なら自分のゾーンではないので、ゾーンに置いたルールはその API に当たらない**。ダッシュボードで足したカスタムドメイン・route は、Workers & Pages → `typedcode-api` (staging は `typedcode-api-staging`) → ドメイン (Domains) で確かめる
3. **ルールを読む**: ゾーンの Rate limiting rules の一覧から、API のホストとパスに一致するルールの式・集計の単位・集計期間・上限値・動作・止める時間を書き写す (秘密情報ではない)。確認した日付も書く
4. **当たったかを読む**: ゾーンの Security → Events で、そのルールの一致を授業の時間帯に絞って見る。一致があれば、その時間帯の要求の一部が Worker に届かずに止められている。Worker のログには何も残らない ([runbook.md](runbook.md)「HTTP 429」)

**出典** (2027-01-02 に Cloudflare の文書で確認。値はプランの改定で変わるので、ルールを置く・外す前に開き直して確認日を更新する):

| プラン | 式に使える項目 | 集計の単位 | 集計期間 | 止める時間 | ルール数 |
|---|---|---|---|---|---|
| Free | パス・確認済みの bot | IP のみ | 10 秒のみ | 10 秒 | 1 |
| Pro | 上に加えホスト・URI・クエリ | IP のみ | 1 分まで | 1 時間まで | 2 |
| Business | 上に加えメソッド・送信元の IP・User-Agent | IP・IP with NAT support | 10 分まで | 1 日まで | 5 |
| Enterprise | 一般の項目・ヘッダなど | 上に加えヘッダ・cookie・ASN など | 65,535 秒まで | 1 日まで | 100 |

- 数は Cloudflare の拠点ごとに分かれ、止まり始めるまで数秒遅れうる ([数え方](https://developers.cloudflare.com/waf/rate-limiting-rules/request-rate/))。上限値ちょうどで止まるものではない

- 表は [Rate limiting rules](https://developers.cloudflare.com/waf/rate-limiting-rules/) の Availability の要約。各値の意味は [Rate limiting parameters](https://developers.cloudflare.com/waf/rate-limiting-rules/parameters/)。Free の 10 秒の集計期間では、手順 3 のとおり定常分は 1/6 になるが集中分は割り引けない
- `*.workers.dev` の扱い: [workers.dev](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) は、`workers.dev` のホスト名への要求を Cloudflare が管理する `workers.dev` ゾーンで評価し、自分のゾーンの設定はそこに及ばないと書いている。Rate limiting rule はゾーンに作るもの (Rate limiting rules の文書の手順も「for a zone」) なので、自分のゾーンのルールは `*.workers.dev` の API に当たらないと読める。「当たらない」と明言した一文は無いので、手順 2 で `*.workers.dev` と分かったら、Security → Events に一致が出ないことでも確かめる

**正規の開始と署名が拒否されず、最終イベントに署名が付くことを確かめる** (公開環境での負荷試験はしない):

1. **机上で比べる**: 上の手順の上限値と、授業の P・T から出した件数を比べる。定常分と集中分の和に余裕が無ければ上限値を見直す
2. **1 人で通す**: 対象の環境でテスト用セッションを作り、打鍵・export・verify-cli まで通して、`Root anchor: VERIFIED`・`last signed event #` が `Total Events:` − 1・`--require-final-anchor` で exit 0 を確かめる (手順は [runbook.md](runbook.md)「テスト用セッションで通しを確かめる」)。ルールが 1 人の利用を止めないことと、最終イベントまで署名が届くことはこれで分かる (多人数の集中は確かめられない)
3. **授業の後に数える**: 集めた提出物に `--require-signed-checkpoints` と `--require-final-anchor` を掛けて、落ちた件数を数える (runbook.md「提出物の署名不足」)。あわせて Security → Events のルールの一致を見る。一致が 0 件で全員の提出物が通れば、開始と署名は拒否されていない。一致があれば上限値を見直す (件数だけを記録し、誰の提出物かは書かない)
4. staging と production で API のホスト・ゾーンが違うときは、staging で確かめても production のルールを確かめたことにはならない

> この Rule は Worker コード外 (ダッシュボード管理) なのでリポジトリに設定証跡が残らない。**新環境 (staging/beta/production) を立てるたびに手動で入れること。** 未設定でも ADR-0027 の token ゲートで KV write 増幅 DoS は成立しないが、署名 API の CPU 消費までは抑えられない。
