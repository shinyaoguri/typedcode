# @typedcode/workers

TypedCode 向けの Cloudflare Workers API。Turnstile 人間認証、セッション開始トークンと署名済みチェックポイントの発行を担当します。

## 機能

- **セッション開始トークンの発行** ([ADR-0017](../../docs/adr/0017-server-anchored-chain-root.md)): Turnstile 検証 → `serverNonce` 入りの ECDSA-P256 署名トークンを発行し、チェーン根をサーバアンカーする
- **署名済みチェックポイントサービス**: 証明チェックポイントへの ECDSA-P256 + サーバ時刻署名。KV による per-session の `firstSeenAt` 管理と冪等処理を含む。署名は**セッション開始トークン前提** ([ADR-0027](../../docs/adr/0027-checkpoint-sign-requires-session-token.md))
- **Turnstile 検証**: Cloudflare Turnstile トークンを検証
- **export 前アテステーション**: Turnstile の検証結果を**署名しない**アテステーション (`signature: "unsigned"`) として返す ([#415](https://github.com/shinyaoguri/typedcode/issues/415)。作成時の経路は ADR-0017 で session/start に統合済み)
- **CORS サポート**: `ALLOWED_ORIGINS` による許可リスト方式 (fail-closed。詳細は [docs/api.md](docs/api.md))

## セットアップ

### 1. Turnstile キーを取得

1. [Cloudflare ダッシュボード](https://dash.cloudflare.com/?to=/:account/turnstile)を開く
2. Turnstile ウィジェットを作成
3. **Site Key** (エディタ用) と **Secret Key** (Workers 用) をメモ

### 2. ローカル開発の設定

```bash
cp .dev.vars.example .dev.vars
```

`.dev.vars` を編集:
```
TURNSTILE_SECRET_KEY=your_secret_key_here
```

### 3. チェックポイント署名鍵の生成 (開発者ごとに 1 回)

```bash
npm run gen-checkpoint-key -w @typedcode/workers
```

実行すると以下が出力されます。

- `CheckpointPublicKey` エントリ: 開発用の鍵は `packages/shared/src/checkpointKeys/localKeys.ts` に追記します。このファイルは gitignore 済みでコミットされません (無ければ `npm install` の postinstall か `npm run doctor` が `localKeys.ts.example` から作ります。#338)。
  本番鍵は通常の PR で `packages/shared/src/checkpointKeys/registry.ts` に登録します。
- 対応する `CHECKPOINT_SIGNING_KEY_ID` と `CHECKPOINT_SIGNING_KEY_JWK`: `.dev.vars` に貼り付け。

これらが未設定の場合、`/api/checkpoint/sign` は `SIGNING_KEY_NOT_CONFIGURED` (500) を返します。`/health` も 503 を返します。

署名のたびに、`CHECKPOINT_SIGNING_KEY_ID` のレジストリ公開鍵が今この時点で有効で、`CHECKPOINT_SIGNING_KEY_JWK` がその公開鍵と対であることを確認します。次のときは署名せず 500 を返し、原因 (keyId・理由) は Worker のログにだけ出ます (クライアントには固定文言 `Signing key is not available`)。

- `SIGNING_KEY_MISMATCH`: `.dev.vars` / `wrangler secret` の JWK がレジストリの公開鍵と対ではない。**鍵のローテは必ず `keyId` を変えて**行い、同じ `keyId` のまま JWK だけを差し替えない。`gen-checkpoint-key` で出た keyId・公開鍵・秘密鍵の 3 点を揃えて設定し直す
- `SIGNING_KEY_INVALID`: レジストリの `status` / `validFrom` / `validUntil` / `revokedAt` を確認する (失効済み・有効期間外・日時の typo)。新しい鍵を発行して `keyId` ごと切り替える

### 4. KV ネームスペースの作成 (開発者ごとに 1 回)

```bash
wrangler kv namespace create CHECKPOINT_SESSIONS
wrangler kv namespace create CHECKPOINT_SESSIONS --preview
```

`wrangler.toml` の `REPLACE_WITH_*_ID` を、コマンドが出力した ID で置き換え、誤コミット防止のために skip-worktree を付与:

```bash
git update-index --skip-worktree packages/workers/wrangler.toml
```

(共有部分を編集してコミットしたい場合は `--no-skip-worktree` で解除。コミット後に再度 skip-worktree を付け直してください。`git pull` がこのファイルで止まったときの直し方は [docs/setup.md](../../docs/setup.md) の Step 5 (c))

### 5. 開発サーバを起動

```bash
npm run dev  # http://localhost:8787
```

## API エンドポイント

| Endpoint | Method | 用途 |
|---|---|---|
| `/api/session/start` | POST | Turnstile 検証 → セッション開始トークン発行 (ADR-0017) |
| `/api/checkpoint/sign` | POST | 未署名チェックポイントへの ECDSA-P256 署名 + `serverTimestamp` 付与 |
| `/api/checkpoint/public-keys` | GET | 公開鍵レジストリ取得 (検証側のキャッシュ用) |
| `/api/seb/nonce`・`/api/seb/attest` | POST | Safe Exam Browser から読んだ設定の値への署名 (#1052。要求・応答・エラーコードは [docs/api.md](docs/api.md)) |
| `/api/verify-captcha` | POST | Turnstile トークン検証 + アテステーション発行 |
| `/health` | GET | ヘルスチェック |
| `/api/dev/seb-probe` | GET / POST | Safe Exam Browser の調査用 echo (development だけ。それ以外は 404。#1043、使い方は [editor の docs/seb-probe.md](../editor/docs/seb-probe.md)) |

### POST `/api/session/start`

Turnstile を検証し、成功したらサーバ生成の `serverNonce` を焼いた ECDSA-P256 署名トークンを発行します ([ADR-0017](../../docs/adr/0017-server-anchored-chain-root.md))。クライアントは `serverNonce` をチェーン根 (`SHA256(fingerprintHash ‖ localNonce ‖ serverNonce)`) に焼き、トークンを proof に同梱します。検証器は公開鍵レジストリだけでオフライン検証できます。

このエンドポイントは **Turnstile ゲート + root アンカー + 人間ゲート**を 1 リクエストで兼ねます。KV は使いません (ステートレス)。

どの仕様の証明に使うトークンかは、body の必須項目 `proofSpec` で指定します。受け付けるのは `typing-proof@2` だけです (以前の形式 1.2.0 の発行は [#938](https://github.com/shinyaoguri/typedcode/issues/938) でやめました)。`/api/checkpoint/sign` は、トークンと同じ仕様のチェックポイントに署名します。値の一覧と、食い違ったときの応答は [docs/api.md](docs/api.md) の「`proofSpec`」にあります。

**Request:**
```json
{
  "turnstileToken": "turnstile_response_token",
  "sessionId": "client-generated-session-id",
  "fingerprintHash": "64桁のhex",
  "proofSpec": "typing-proof@2"
}
```

**Response (成功):**
```json
{
  "success": true,
  "token": {
    "payload": {
      "kind": "session-token",
      "specVersion": 2,
      "proofSpec": "typing-proof@2",
      "sessionId": "...",
      "serverNonce": "64桁のhex",
      "fingerprintHash": "...",
      "issuedAt": "2026-05-28T12:00:00.000Z",
      "turnstileVerified": true,
      "hostname": "typedcode.dev",
      "action": "..."
    },
    "signature": "...",
    "keyId": "...",
    "algorithm": "ECDSA-P256"
  }
}
```

**失敗時**: `400` (JSON 不正 / `turnstileToken` 欠落 / `sessionId`・`fingerprintHash` の形式違反 / `proofSpec` の欠落・非対応の値)、`403` (Turnstile 失敗 or 許可外 hostname)、`500` (署名鍵が未設定 / 署名失敗)、`503` (Turnstile API へ到達不能)。いずれも `{ "success": false, "message": "..." }` を返します。

> エディタは session/start が失敗しても**セッション開始をブロックしません** (非アンカー = `rootAnchored:false` にフォールバック)。

### POST `/api/verify-captcha`

Turnstile トークンを検証し、成功時は検証結果をアテステーションとして返却します。アテステーションは署名しません (`signature` は常に `"unsigned"`。[#415](https://github.com/shinyaoguri/typedcode/issues/415))。

**Request:**
```json
{
  "token": "turnstile_response_token"
}
```

**Response (成功):**
```json
{
  "success": true,
  "score": 1.0,
  "message": "Verified",
  "attestation": {
    "verified": true,
    "score": 1.0,
    "action": "export_proof",
    "timestamp": "2026-01-05T10:30:00.000Z",
    "hostname": "typedcode.dev",
    "signature": "unsigned"
  }
}
```

**Response (失敗):**
```json
{
  "success": false,
  "score": 0,
  "message": "Verification failed"
}
```

> ADR-0017 以降、**ファイル作成時の人間ゲートは `/api/session/start` に統合**されています。このエンドポイントはエクスポート前検証などの経路のために残置しています。

### POST `/api/checkpoint/sign`

エディタからの未署名チェックポイントを、サーバの ECDSA-P256 鍵と `serverTimestamp` / `firstSeenAt` で署名します。

**`sessionStartToken` が必須です** ([ADR-0027](../../docs/adr/0027-checkpoint-sign-requires-session-token.md))。`/api/session/start` で発行されたトークンを body に同送し、その `payload.sessionId` が `sessionId` と一致する必要があります。トークン検証は KV 参照より**前**に行われるため、無認証リクエストは即座に `401` で棄却されます。

**Request body** (checkpoint 本体は `@typedcode/shared` の `SignedCheckpointInput` 参照):
```json
{
  "sessionId": "...",
  "tabId": "...",
  "checkpointIndex": 0,
  "eventIndex": 99,
  "initialEventChainHash": "...",
  "chainHash": "...",
  "contentHash": "...",
  "previousSignedCheckpointHash": null,
  "totalEventsSincePrevious": 100,
  "clientTimestamp": "2026-05-28T12:00:00.000Z",
  "sessionStartToken": {
    "payload": { "kind": "session-token", "specVersion": 2, "proofSpec": "typing-proof@2", "sessionId": "...", "...": "..." },
    "signature": "...",
    "keyId": "...",
    "algorithm": "ECDSA-P256"
  }
}
```

**Response (成功):**
```json
{ "envelope": { "payload": { ... }, "signature": "...", "keyId": "...", "algorithm": "ECDSA-P256" } }
```

**冪等性**: 同一 `sessionId` / `checkpointIndex` で `clientTimestamp` 以外が完全一致するリクエストは、前回の envelope をそのまま返します (ネットワーク不安定下での再送に対応)。

**エラーコード** (`{ "error": "...", "code": "..." }` で返ります):

| Code | HTTP | 意味 |
|---|---|---|
| `SCHEMA_INVALID` | 400 | リクエスト body のスキーマ違反 |
| `TOKEN_REQUIRED` | 401 | `sessionStartToken` が無い |
| `TOKEN_INVALID` | 401 | トークンの署名 / 鍵レジストリ / 形式が不正、またはトークンの鍵の環境がこの Worker の署名鍵の環境と違う (staging や beta の token を本番の Worker に送った、など。#321) |
| `TOKEN_SESSION_MISMATCH` | 401 | トークンの `sessionId` がリクエストの `sessionId` と不一致 |
| `TOKEN_EXPIRED` | 401 | トークンの `issuedAt` から 30 日 (`SESSION_TOKEN_MAX_AGE_MS`) を超えている |
| `NON_MONOTONIC` | 409 | `checkpointIndex` が単調増加していない |
| `CHECKPOINT_CONFLICT` | 409 | 同一 index で内容が不一致 (冪等性が成立しない) |
| `SESSION_RECORD_MISSING` | 409 | 2 つ目以降のチェックポイントなのに、サーバーに署名の記録が無い (最後の署名から 30 日を過ぎた、または KV の伝播の遅れ)。応答の `serverTimestamp` はサーバーの現在時刻 |
| `TAB_LIMIT_EXCEEDED` | 429 | 1 セッションあたりのタブ数上限 (64) を超過 |
| `RATE_LIMITED` | 429 | 同じ `sessionId` からの要求が短い時間に集中しすぎた。時間をおいて再送すれば通る |
| `SESSION_LIMIT_EXCEEDED` | 429 | (sessionId, tabId) あたりの署名数上限 (50,000) を超過 |
| `SIGNING_KEY_NOT_CONFIGURED` | 500 | `CHECKPOINT_SIGNING_KEY_*` 未設定 |
| `SIGNING_KEY_UNKNOWN` | 500 | `keyId` が公開鍵レジストリに存在しない |
| `SIGNING_KEY_MISMATCH` | 500 | `CHECKPOINT_SIGNING_KEY_JWK` が、同じ `keyId` のレジストリ公開鍵と対になっていない (鍵の差し替えミス) |
| `SIGNING_KEY_INVALID` | 500 | レジストリ上の署名鍵が現時点で無効 (`status: revoked` / 有効期間外 / 日時が parse 不能) |
| `SIGNING_ERROR` | 500 | 署名計算で予期しない失敗 |
| `SESSION_PERSIST_FAILED` | 503 | 初回チェックポイントの KV 書き込み失敗 (署名せずリトライさせる) |
| `SESSION_STATE_UNAVAILABLE` | 503 | KV の読み取り失敗 (署名せずリトライさせる) |

各コードの設計意図は [docs/api.md](docs/api.md) を参照。

### GET `/api/checkpoint/public-keys`

オフライン/キャッシュでの署名検証用に、git 管理されている公開鍵レジストリを返します。

**Response:**
```json
{
  "keys": [
    {
      "keyId": "...",
      "algorithm": "ECDSA-P256",
      "publicKeyJwk": { "kty": "EC", "crv": "P-256", "x": "...", "y": "..." },
      "status": "active",
      "validFrom": "...",
      "environment": "production"
    }
  ]
}
```

`environment` は鍵を運用する環境 (`production` / `staging` / `beta`。手元の開発用の鍵は `development`) です (#321 / #845)。registry には運用する環境の鍵が並び、検証器は既定で本番の鍵だけを時刻証拠に数えます。

注: キャッシュは HTTP の `Cache-Control: public, max-age=3600` に一本化している (body に TTL のフィールドは無い)。verify / verify-cli / editor はこの endpoint を使わず、registry をビルド時に shared へ同梱する (鍵の追加・revoke の反映は再ビルド・再リリース)。

### GET `/health`

署名 readiness の確認。設定の秘密鍵でダミーの checkpoint を署名し、同梱の公開鍵 registry で検証します。KV と Turnstile は使いません。

**Response (HTTP 200):**
```json
{
  "status": "ok",
  "environment": "development",
  "signing": { "ok": true, "keyId": "..." },
  "checkpointStore": "durable-object",
  "version": "2027.2.0-beta.24",
  "gitCommit": "53593f6"
}
```

`version` と `gitCommit` は、配信した版とコミットです。`publish-app.yml` が `wrangler deploy --var APP_VERSION:… --var GIT_COMMIT:…` で渡し、開発版の版は `dev+<コミット>` になります (決め方は Pages のアプリと同じ `scripts/app-version.mjs`)。渡さない配信と手元の dev では、項目ごと付きません。この応答だけは、どの Origin からも読めます (`Access-Control-Allow-Origin: *`)。

`checkpointStore` は、署名の記録の保存先です (`kv` / `durable-object`。設定の誤りなら `misconfigured` で、署名は 503 になります)。設定を読むだけで、保存先に届くかは確かめません。 配信の後の検査 (`scripts/post-deploy-check.mjs`) は、`misconfigured` なら失敗します。

鍵が未設定・未知の keyId・有効期間外・秘密鍵と公開鍵の不一致・署名検証失敗の場合は HTTP 503 となり、`status: "error"` と `signing: { ok: false, reason: "固定のエラーコード" }` を返します。秘密鍵・例外本文・ダミー署名は公開しません。暗号処理の結果は isolate 内で鍵の設定ごとに保持し、有効期間はリクエストごとに確認します。応答は `Cache-Control: no-store` です。

`npm run dev` (`wrangler dev`) で起こしたときだけ、`worktree` (どの作業ツリーの dev サーバかの識別子。`--var DEV_WORKTREE_ID` で渡す) も返す。e2e が別の worktree の workers を再利用しないための照合に使う (#552)。staging / production の応答には付かない。

## アテステーションの署名 (廃止)

以前は `/api/verify-captcha` のアテステーションに secret で署名していましたが、照合する API・クライアントが無く (検証 API は [#340](https://github.com/shinyaoguri/typedcode/issues/340) で撤去)、セッションにも内容にも束縛されていなかったため、[#415](https://github.com/shinyaoguri/typedcode/issues/415) で署名と secret をやめました。Turnstile の検証は続けます。人間ゲートの暗号的な証拠はセッション開始トークン ([ADR-0017](../../docs/adr/0017-server-anchored-chain-root.md)) が担います。旧い proof に残る署名値は legacy として読むだけで、検証しません。

## デプロイ

### 開発

```bash
npm run dev       # ローカルサーバ起動
```

### 本番

```bash
npm run deploy:staging     # staging Worker にデプロイ (wrangler.staging.toml)
npm run deploy:beta        # beta Worker にデプロイ (wrangler.beta.toml。通常は CI 経由)
npm run deploy:production  # 本番 Worker にデプロイ (wrangler.production.toml。通常は CI 経由・承認ゲートあり)
# `npm run deploy` 単体は dev config で本番名を上書きしないよう誤実行防止でエラー終了する
```

### 本番シークレットの設定

```bash
wrangler secret put TURNSTILE_SECRET_KEY
wrangler secret put CHECKPOINT_SIGNING_KEY_ID
wrangler secret put CHECKPOINT_SIGNING_KEY_JWK
```

## 設定

### wrangler.toml

環境ごとに**設定ファイルを分けます** (`wrangler.toml` = ローカル dev / `wrangler.staging.toml` / `wrangler.beta.toml` / `wrangler.production.toml`)。`[env.*]` ブロック方式は廃止済みです。ローカルの `wrangler.toml` は開発者ごとの KV ID を持つため skip-worktree で管理します。

```toml
name = "typedcode-api-dev"   # ローカル dev。本番と同名にしない
main = "src/index.ts"
compatibility_date = "2025-12-26"

[vars]
ENVIRONMENT = "development"
CHECKPOINT_STORE = "durable-object"

[[kv_namespaces]]
binding = "CHECKPOINT_SESSIONS"
id = "..."
preview_id = "..."

[[durable_objects.bindings]]
name = "CHECKPOINT_SESSION_OBJECTS"
class_name = "CheckpointSession"

[exports.CheckpointSession]
type = "durable-object"
storage = "sqlite"
```

## アーキテクチャ

```
src/
├── index.ts        # エントリポイント:
│                   #   - ルーティングとリクエスト処理
│                   #   - Turnstile 検証ハンドラ
│                   #   - セッション開始トークン発行 (handleSessionStart, ADR-0017)
│                   #   - ヘルスチェック
├── cors.ts         # 許可する origin の判定
├── sessionTokenAuth.ts # 署名の要求に同送された session token の検証
├── sebAttestation.ts # /api/seb/nonce・/api/seb/attest (#1052)
├── checkpoint.ts   # 署名済みチェックポイント:
│                   #   - /api/checkpoint/sign (handleSignCheckpoint。段階を順に呼ぶ)
│                   #   - /api/checkpoint/public-keys (handlePublicKeys)
│                   #   - KV セッション管理
│                   #   - ECDSA-P256 署名鍵のロード
└── signingDecisions.ts # sign の判定のうち KV にも時計にも触れないもの (token の使用可否・冪等・単調性・上限)
```

## 環境変数

| 変数 | 説明 | 必須 |
|----------|-------------|----------|
| `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile のシークレット | はい |
| `CHECKPOINT_SIGNING_KEY_ID` | 署名済みチェックポイント用の keyId (`CHECKPOINT_PUBLIC_KEYS` レジストリに存在する必要あり) | `/api/checkpoint/sign` 用 |
| `CHECKPOINT_SIGNING_KEY_JWK` | ECDSA-P256 秘密鍵 (JWK の JSON 文字列) | `/api/checkpoint/sign` 用 |
| `ENVIRONMENT` | 環境名 | 任意 |

## KV ネームスペース

| Binding | 用途 | TTL |
|---------|---------|-----|
| `CHECKPOINT_SESSIONS` | per-session の `firstSeenAt`, `lastCheckpointIndex`, `lastServerTimestamp`, `signedCount`, 直前 envelope (best-effort のリプレイ防止と冪等処理用) | 30 日 (署名のたびに延びる) |

## 依存関係

版は各パッケージの `package.json` を参照してください (README には書き写しません)。

| パッケージ | 用途 |
|---------|---------|
| @typedcode/shared | 共有型と検証ロジック |
| wrangler | Cloudflare Workers CLI |
| @cloudflare/workers-types | TypeScript の型定義 |

## セキュリティ上の注意

1. **シークレット**: `.dev.vars` を絶対にコミットしない。本番では `wrangler secret put` を使う
2. **CORS**: 許可するオリジンを適切に設定する
3. **レートリミット**: `/api/checkpoint/sign` の濫用防止は `sessionStartToken` (ADR-0027) が主防御。有効なトークンを持つ要求の集中は、Workers の Rate Limiting binding が `sessionId` ごとに抑える。加えて Cloudflare の Rate Limiting Rules を defense-in-depth として**環境ごとに設定する** (手順は [AGENTS.md](AGENTS.md))
4. **トークン検証**: セッション開始トークンと署名済みチェックポイントは、常に公開鍵レジストリ (`registry.ts`) の鍵でのみ検証する (自己署名トークンを受理しない)
5. **公開鍵管理**: 本番鍵は `packages/shared/src/checkpointKeys/registry.ts` に append-only で追加し、`status: 'revoked'` で失効管理する
