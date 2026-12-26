# ADR-0027: /api/checkpoint/sign を sessionStartToken 前提にする (DO 化は据え置き)

- **Status**: Accepted (据え置いた Durable Objects 化は ADR-1416 で進める。#1416)
- **Date**: 2026-07-02
- **Deciders**: develop レビュー (2026-07 W5 / #136, #151)
- **PR / Commit**: #136 恒久対策 PR

## Context

`/api/checkpoint/sign` は Origin も Turnstile も session トークンも要求しない無認証エンドポイントで、1 リクエストごとに KV read 1 + ECDSA 署名 1 + KV write 1 を消費する (#136)。`sessionId` / `tabId` はクライアント任意文字列なので、**新規 sessionId を連打すると per-session 上限 (`SESSION_MAX_CHECKPOINTS`) を回避して KV write を増幅させる DoS** になる。Workers Free プランの KV write (1,000/日) を数分で枯渇させると、以降すべての正規ユーザーの初回 checkpoint が `SESSION_PERSIST_FAILED` (503) になり、プラットフォーム全体の時刻アンカリングが停止する。

暫定対応として Cloudflare Rate Limiting Rule の設定を運用チェックリスト化した (workers/AGENTS.md) が、これはダッシュボード管理でリポジトリに証跡が残らず、環境追加のたびに手動設定が必要で、**攻撃者にコストを強制する構造でもない**。

隣接課題として #151 (KV 結果整合による `firstSeenAt` 分裂) がある。クライアント側緩和 (不一致 envelope の破棄 + バックオフ再送、PR #179) は済んでいるが、根本解は Durable Object での per-session 逐次化であり、ADR-0003 が却下した複雑性との再トレードオフ判断が残っていた。

前提: ADR-0017 の `/api/session/start` は Turnstile 検証を経て ECDSA-P256 署名の `sessionStartToken` を発行しており、トークンは **KV なしでステートレスに検証できる** (信頼アンカーは公開鍵 registry のみ)。

## Considered Options

### Option A: Rate Limiting Rule のみ (現状維持)
- Pros: コード変更なし。既に運用手順化済み。
- Cons: per-IP 制限は分散攻撃に弱い。設定漏れが構造的に起きうる (リポジトリ外)。正規利用の閾値調整が難しい。攻撃者に何のコストも強制しない。

### Option B (採用): sessionStartToken を sign の前提にする + per-session タブ上限
- sign リクエストに `sessionStartToken` を同送させ、**KV read より前に** ECDSA 検証 + `token.payload.sessionId === input.sessionId` を要求する。
- 新規 sessionId の作成コスト = Turnstile 1 回。per-session / per-tab 上限が実効化する。
- 残余ベクタ「1 token から tabId 連打」には per-session タブ台帳 (`tabs:{sessionId}`、上限 64) で蓋をする。(#297 で record の `session:` 名前空間から分離。旧キー `session:{sessionId}:tabs` は tabId=`tabs` の record と衝突していた)
- Pros: 無認証リクエストに KV コストを一切払わない。ステートレス検証で Workers 側の状態追加は最小。攻撃コスト = Turnstile solve に転嫁。
- Cons: editor 側のトークン配線が必要。exam (session/start を通らない) に別途手当てが要る。デプロイ跨ぎの旧クライアントは一時的に署名劣化する。

### Option C: Durable Object での per-session 逐次化 (#151 の根本解を今やる)
- per-session DO が firstSeenAt / 単調性 / 冪等 / タブ数 / レートを強一貫で管理。#151 も #136 のカウンタ回避も同時に解決。
- Pros: KV 結果整合に起因する全問題 (firstSeenAt 分裂、タブ台帳の over-admission、冪等キャッシュの見えない窓) が消える。
- Cons: 実装・運用の複雑性が大きい (ADR-0003 で却下した理由は今も有効)。#151 はクライアント緩和 (PR #179) で実害が観測されておらず、移行に見合う証拠がまだ無い。wrangler 設定・課金モデル・e2e/dev 環境への影響も広い。

## Decision

**Option B を採用し、Option C (DO 化) は再評価条件つきで据え置く。**

トークンはステートレス検証できるため、DoS の入口 (無認証 KV write) を最小の状態追加で閉じられる。DO 化は「強一貫が必要だという実測証拠」が出てから行う:

**DO 化の再評価トリガ** (いずれかを観測したら Option C を起こす):
1. PR #179 の firstSeenAt 不一致破棄が staging/production ログで恒常的に発生する (クライアント緩和で吸収しきれない頻度)
2. タブ台帳の over-admission (KV 結果整合による同時開始タブのすり抜け) が実害を生む
3. per-session の厳密なレート/クォータ制御が必要になる

## 実装の要点

### Workers (`checkpoint.ts`)
- スキーマ検証直後・**KV read より前**にトークンを検証する。エラーコード: `TOKEN_REQUIRED` / `TOKEN_INVALID` / `TOKEN_SESSION_MISMATCH` / `TOKEN_EXPIRED` (#227。いずれも 401)。検証失敗の内部理由はログのみ (クライアントには固定文言)。
- 新規タブの初回署名時のみ `tabs:{sessionId}` を読み、`MAX_TABS_PER_SESSION` (64) 超過なら `TAB_LIMIT_EXCEEDED` (429)。台帳は best-effort (KV 障害時や不正形のときは cap 判定をスキップして正規ユーザーを締め出さない。欠けても under-count 側 = cap が甘くなる側にしか倒れない)。

### Editor
- `SignedCheckpointService` は `getSessionStartToken` でセッションレベルのトークンを毎回解決し、body に同送する。トークンが無い間は**送信せず待機** (401 の無駄打ちをしない)。`TOKEN_INVALID` / `TOKEN_SESSION_MISMATCH` は恒久失敗として署名を諦め queue を空にする (export の `waitForFlush` を空回りさせない)。`TOKEN_EXPIRED` (#227) は恒久失敗にしない: queue を保ち、期限切れと返された token では再送せず、`findSigningToken` (sessionId が一致する中で `issuedAt` 最新) が別の token を返したら再開する。
- casual / class / assignment: root アンカー時に取得済みの token (先頭タブの `TypingProof.sessionStartToken`) をタブ横断で流用する。
- **exam**: root は封印束縛 (ADR-0006) で session/start を通らないため、タブ生成/復元時に**非ブロッキング best-effort** で署名専用トークンを取得する (`TabManager.acquireSigningToken`)。UI は出さず、試験開始をブロックしない (ADR-0006 の絶対条件)。root には焼かず proof にも同梱しない。失敗時は署名なしで劣化 = オフライン exam と同等。
- **exam の #0 と先行取得 (2026-11-10、#236)**: 初回入場では、試験開始ゲート (`ExamStartGate`) の表示中に Turnstile + session/start を並行して先行取得する (`TabManager.startExamPreAttestation`。widget はゲートの中に描き、対話チャレンジもゲート内で解かせる。解錠前なので試験時間を使わない)。得た token は署名専用トークンにし、解錠の瞬間に決着していれば `#0 humanAttestation` を verified の印 (`session-start-token:<keyId>`) にする。未決着なら**待たずに** (猶予 0 秒) 合成の印で #0 を記録し、表示中のチャレンジを止め、遅れて届いた token は署名にだけ使う (#0 にも root にも焼かない)。#0 の `verified` は監査印で、保証の導出には使わない (ADR-0004)。
- **署名専用トークンの再取得 (2026-11-10、#236)**: 取得に失敗した exam セッションは `SigningTokenRetry` が取り直す。同時 1 本・ジッタ付き指数バックオフ (失敗 n 回目の後は `min(5 分, 5 秒·2^(n-1))` を上限とする `[上限/2, 上限]` の乱数)・`online` イベントでバックオフを初期化して 15 秒の窓に散らす (教室の端末が同時に復帰しても session/start をバーストさせない)・オフラインの間は送らない。export・保存・救出はこの成否を待たない。回復後の checkpoint は同時代の時刻証拠として残るが、それより前の checkpoint を後から署名した分は post-hoc / sparse 扱いになりうる (保証ラベルの回復ではない)。

### 劣化モード (トークンが得られないセッション)
- session/start 不達で開始したセッション (root 未アンカー) は署名済み checkpoint も持たない。ただし作成時の認証が予算 (`TAB_CREATE_VERIFICATION_BUDGET_MS`) を過ぎてから session/start の token が届いた場合は、それを exam と同じ署名専用 token (`signingOnlyToken`) として使い、以降の checkpoint と保留中の署名 (`retryPendingSignatures`) を署名する (root には焼かない。2026-11-05、#375)。これは ADR-0017 の劣化系列と整合する: root がアンカーされていない proof の署名 cp は保証への寄与が限定的で、strict 運用 (`--require-root-anchor`) では元々弾かれる。verifier は署名 cp の不在を「補助情報なし」として扱う (既存挙動、ADR-0004)。
- デプロイ跨ぎ: 旧ビルドの editor で進行中のセッションはトークンを送らないため、リロードまで署名が失敗する (proof は valid のまま、anchored のみ欠落)。

## Consequences

### Positive
- 無認証リクエストは KV に一切触れず、ECDSA 検証 1 回で棄却される。KV write 増幅 DoS が「Turnstile solve × タブ上限 × per-session 上限」に有界化される。
- Rate Limiting Rule は defense-in-depth に降格し、設定漏れが即座に致命傷にならない。
- exam セッションが (ネットワークがあれば) これまで通り時刻アンカリングを得られる。

### Negative / Trade-offs
- タブ台帳は KV 結果整合の下で over-admission がありうる (厳密化は DO 化の仕事)。
- exam の署名可否が Turnstile 到達性に依存する (従来は sign 到達性のみ)。ベストエフォート追加取得で吸収。
- **時間方向 (#227)**: 当初は token に有効期限が無く、署名鍵が生きている限り無期限に使えた。KV record の TTL (7 日) が切れるたびに `signedCount` とタブ台帳がリセットされるので、上の「有界化」は 1 token あたりの時間軸では開いていた。`/api/checkpoint/sign` で `issuedAt` から `SESSION_TOKEN_MAX_AGE_MS` (**30 日**) を超えた token を 401 `TOKEN_EXPIRED` で拒否して閉じた (KV read より前)。リセットは 1 token あたり最大 ~4 回に有界で、`issuedAt` を遡らせた偽造 token の窓も同じ上限に収まる。割り切り: (a) 30 日は 7 日 (KV TTL) より長い。editor の自動再取得が入るまで、毎日開く課題セッションの署名を途切れさせないため (縮めるのは定数 1 行)。(b) 検査は sign 経路だけで、検証器は age を見ない (採点時に過去の proof が落ちないように)。(c) 未来の `issuedAt` は弾かない (作れるのは署名鍵を持つ者だけで、その者は sign API を経由しなくてよい)。(d) token を取り直す能動的リカバリは無く、editor は同じセッションの別タブが持つ新しい token を選ぶ (受動的リカバリ)。
- `MAX_TABS_PER_SESSION` (64) を超える正規ユースケース (巨大 class バンドル) が現れたら定数を再検討する。

### Follow-ups / 残課題
- token の能動的な再取得 (期限切れ時に Turnstile を再実行して署名専用 token を取り直す) は #236(b) で exam と共通化して扱う。入ったら `SESSION_TOKEN_MAX_AGE_MS` を 7 日へ縮められる。(2026-11-10 追記) #236 で入ったのは「token が無い exam セッションの再取得」(`SigningTokenRetry`) までで、`TOKEN_EXPIRED` を受けたときの取り直しと casual/class/assignment への適用はまだ無い。`SESSION_TOKEN_MAX_AGE_MS` を縮めるのはそれが入ってから。(2026-11-16 追記) #682 で、全モードで `TOKEN_EXPIRED` を受けたら署名専用 token を取り直すようにした (期限切れと返された token は `findSigningToken` の候補から外し、`SigningTokenRetry` の同じ規律で取り直す。取り直した token がまた拒否されたら連続回数のバックオフを待つ。root には焼かない)。`SESSION_TOKEN_MAX_AGE_MS` を縮めるかは別に判断する。(2026-12-19 追記) #1010 で、縮める代わりに KV の TTL を 30 日へ延ばして揃えた (7 日を過ぎて再開した課題に署名が付かなかったため。メンテナの決定)。`signedCount` とタブ台帳のリセットは 1 token あたり最大 1 回ほどに減る。TTL を短く保つ理由だった「漏れた sessionId による後付け」は、この ADR の token の前提化で塞がっている。
- DO 化の再評価トリガ (上記 3 条件) の観測を Workers Logs で行う (`[checkpoint] session token rejected` / firstSeenAt mismatch の頻度)。
- `createTabFromTemplate` のバンドルタブ非アンカー (ADR-0017 follow-up) は本 ADR の範囲外のまま。

## References

- `packages/workers/src/checkpoint.ts` (token 検証・タブ台帳)
- `packages/editor/src/services/SignedCheckpointService.ts` (送出ゲート・恒久失敗処理)
- `packages/editor/src/ui/tabs/TabManager.ts` (`findSigningToken` / `acquireSigningToken` / `startExamPreAttestation`)
- `packages/editor/src/services/SigningTokenRetry.ts` (署名専用 token の再取得。#236)
- ADR-0003 (冪等署名リトライ・DO 却下), ADR-0004 (verifier の cp 姿勢), ADR-0006 (exam の可用性絶対条件), ADR-0017 (sessionStartToken)
- Issue #136, #151 / PR #179 (クライアント側 firstSeenAt 緩和)
