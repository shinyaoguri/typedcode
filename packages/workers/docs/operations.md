# packages/workers — 運用 (観測性・ローカル開発・デプロイ)

wrangler の設定、シークレットの宣言、ローカルの立ち上げ、デプロイ環境と CI の前提を触るときに読む。[AGENTS.md](../AGENTS.md) から移した節。初回セットアップの手順の正本は [docs/setup.md](../../../docs/setup.md)。

## 観測性・シークレット宣言・型 (運用)

`wrangler.{staging,production}.toml` に以下を宣言している (dev の `wrangler.toml` は skip-worktree なので対象外):

- **`[observability] enabled = true`**: Workers Logs を有効化。残すものは環境で違う (#1412)。
  - staging / beta: `[observability.logs]` で `invocation_logs = false`。Worker が出した行 (`console.warn` / `console.error`) は全件残し (`head_sampling_rate = 1`)、要求ごとの記録は残さない。要求の数と状態コードはダッシュボードの Metrics で見る。1 件ずつ追うときは `wrangler tail` ([runbook.md](runbook.md) の 2)
  - production: 要求ごとの記録も全件残す
  - 量を減らすときに `head_sampling_rate` を下げない。応答からは分からない保存の失敗 ([runbook.md](runbook.md) の 3) の行も同じ率で消える。同じ理由で、正規の要求のたびに行を出すコードも足さない
- **`[secrets] required = [...]`**: `TURNSTILE_SECRET_KEY` / `CHECKPOINT_SIGNING_KEY_ID` / `CHECKPOINT_SIGNING_KEY_JWK` を必須宣言 (export 前アテステーションの署名用 secret は #415 で外した。Worker に残っていても無害で、消す順序は CHANGELOG)。`wrangler secret put` 漏れがあると **deploy 時にエラー**になり、設定漏れによる本番事故を防ぐ。`--dry-run` (CI の config 検証) では secret の存在チェックは走らない。

### Durable Object と記録の保存先 (ADR-1416)

| 設定 | 値 | 意味 |
|---|---|---|
| `[vars] CHECKPOINT_STORE` | `kv` / `durable-object` | 署名の記録の保存先。無ければ `kv`。知らない値と、binding の無い `durable-object` は、署名を 503 で断り `[checkpoint] CHECKPOINT_STORE is unknown or its binding is missing; refusing to sign` を出す (黙って KV に戻さない) |
| `[[durable_objects.bindings]]` | `CHECKPOINT_SESSION_OBJECTS` → class `CheckpointSession` | `sessionId` ごとのオブジェクト ([durable-object.md](durable-object.md)) |
| `[exports.CheckpointSession]` | `type = "durable-object"`・`storage = "sqlite"` | class の宣言。旧式の `[[migrations]]` とは併用できない |

いまの値 (段階 1 の途中):

| 環境 | 宣言 (binding と class) | `CHECKPOINT_STORE` |
|---|---|---|
| dev・staging・beta | あり | `durable-object` |
| production | あり | `kv` (切り替えは #1456) |

手元の `wrangler.toml` は skip-worktree で隠しているので、古い版のままなら `kv` で動く。`npm run doctor` が、足りない設定と貼り付ける行を出す。どちらで動いているかは `/health` の `checkpointStore` で読める (`kv` / `durable-object` / `misconfigured`)。

- **class を宣言した配信より前の版へは `wrangler rollback` できない** ([Cloudflare の制限](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/))。class を作る・消す・改名する変更をまたいで戻せないため。だから、振る舞いを変えない配信 (`kv` のまま宣言だけを足す) を先に済ませる。それより前のコードに戻す必要があれば、class の export と宣言を残したまま revert を配信する
- **保存先を戻す**: `CHECKPOINT_STORE` を `kv` にして配信する。切り替え後に始めたタブも、KV の控えから同じ `firstSeenAt` で続く
- **production の順序と戻し方** (#1456): 宣言だけの正式版 (`kv`) を先に出し、切り替えは次の正式版に分ける。どちらもメンテナンス期間 (2 月・8 月) に昇格で出す
  - 切り替えた後に急いで戻すときは、宣言だけの版へ `wrangler rollback` する。宣言が同じなので戻せて、vars は版ごとに記録されているので `CHECKPOINT_STORE` も `kv` に戻る ([CONTRIBUTING.md](../../../CONTRIBUTING.md) の「本番を戻す」の Workers)。その後、設定を `kv` にする変更を main に入れて次の版で出す
  - 宣言だけの版を出した後は、Worker を `v1.5.x` へ `wrangler rollback` できない。Pages は戻せる (新しい Worker は 1 つ前の editor と組み合わせて動く。[AGENTS.md](../AGENTS.md) の不変条件 10)
- 宣言を消すだけの配信はしない。class を消すときは `state = "deleted"` を宣言する。記録もすべて消え、戻せない
- class を変える配信は `wrangler deploy` だけが行える (`wrangler versions upload` と段階的な配信は使えない)

**Env の型**: 現状 `src/index.ts` の `Env` / `checkpoint.ts` の `CheckpointEnv` は手書き。`npm run cf-typegen` (= `wrangler types`) で config から `worker-configuration.d.ts` を生成できる (gitignore 済み・commit しない)。生成された runtime types へ完全移行 (= `@cloudflare/workers-types` を外し tsconfig を更新、手書き `Env` を撤去) は**別途の follow-up**。今は手書き `Env` が source of truth なので、binding を増やしたら手書き側も更新すること。

## ローカル開発のフロー

1. `cp .dev.vars.example .dev.vars` で雛形コピー
2. Turnstile キーを `.dev.vars` に貼り付け
3. `npm run gen-checkpoint-key -w @typedcode/workers` で開発用鍵生成
4. 公開鍵を `packages/shared/src/checkpointKeys/localKeys.ts` に貼り付け (gitignore 済み。無ければ `npm install` / `npm run doctor` が `.example` から作る。#338)
5. 秘密鍵 (`CHECKPOINT_SIGNING_KEY_JWK`) と `CHECKPOINT_SIGNING_KEY_ID` を `.dev.vars` に貼り付け
6. `wrangler kv namespace create CHECKPOINT_SESSIONS` で KV 作成し `wrangler.toml` の ID を置換 (こちらも skip-worktree)
7. `npm run dev` で http://localhost:8787

詳細は [packages/workers/README.md](../README.md) を参照。

## デプロイ環境 (4 系統)

| 環境 | wrangler 設定 | トリガ | Worker 名 |
|---|---|---|---|
| dev (ローカル) | `wrangler.toml` (skip-worktree) | `npm run dev` | (local) |
| staging | `wrangler.staging.toml` | **main push → CI 自動** | `typedcode-api-staging` |
| beta | `wrangler.beta.toml` | **beta 版のタグ (確認したコミットを手で昇格) → タグの ref の workflow_dispatch → CI 自動** (#845) | `typedcode-api-beta` |
| production | `wrangler.production.toml` | **正式版の昇格・patch → タグの ref の workflow_dispatch → CI 承認待ち** | `typedcode-api` |

- staging / beta / production の wrangler config は KV ID も含めて HEAD に直接 commit されている (KV namespace ID は CF API token なしではアクセス不能なので実質的にシークレットではない)
- ローカル `wrangler.toml` は各開発者の dev KV ID を保持 (skip-worktree のため commit されない)
- staging と beta の Worker は別名 (`typedcode-api-staging` / `typedcode-api-beta`) として登録され、production と完全独立。KV・署名鍵・secret も環境ごとに別

### CI デプロイの前提 (GitHub Environments + Secrets)

GitHub repo の Settings → Environments に **3 つの環境** を作成 (作り方の全文は [docs/setup.md](../../../docs/setup.md) の M2):

**Repo level (Settings → Secrets and variables → Actions)**
- `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_PROJECT_NAME` (環境共通)
- **`CLOUDFLARE_API_TOKEN` は repo level に置かない** — 後述の通り Environment ごとに分ける (preview/staging で本番デプロイ権限の token を露出させない)

**Environment `staging`** (承認なし、自動デプロイ。preview もこの環境)
- Secrets:
  - `CLOUDFLARE_API_TOKEN` — **staging/preview 専用** (Pages:Edit + staging Worker のみ。本番 Worker 権限なし)
  - `VITE_API_URL` — staging Workers の URL (ビルド時に bundle に baked-in)
  - `VITE_TURNSTILE_SITE_KEY` — Cloudflare の公開テスト用 site key `1x00000000000000000000AA` (ADR-0049)

**Environment `beta`** (承認なし、beta 形のタグの ref だけ。**Deployment branches and tags** を tag rule `v*-beta.*` に絞る)
- Secrets:
  - `CLOUDFLARE_API_TOKEN` — **beta 専用** (Pages:Edit + beta Worker のみ。本番 Worker 権限なし)
  - `VITE_API_URL` — beta Workers の URL
  - `VITE_TURNSTILE_SITE_KEY` — beta 用の widget の site key (テストキーは使わない。beta の Worker は拒否する)

**Environment `production`** (Required reviewers 設定推奨 = 承認待ち)
- Secrets:
  - `CLOUDFLARE_API_TOKEN` — **本番専用** (承認ゲート配下なので Approve を経ないと使われない)
  - `VITE_API_URL` — 本番 Workers の URL
  - `VITE_TURNSTILE_SITE_KEY` — 本番 Turnstile site key
- **Protection rule**: Required reviewers に 1 名以上 (自分でもよい) → 正式版と patch のタグの ref の配信で、Actions タブでの手動承認が必要になる

> deploy job は全て `environment:` を宣言済みなので、Environment secret は同名 repo secret を**自動上書き**する。ワークフロー変更は不要。

(KV namespace ID は wrangler.{staging,beta,production}.toml に直接 commit するので環境 secret には入れない)

### Workers 個別 secrets (Wrangler 経由)

`wrangler secret put` は Worker 名ごとに別管理。staging・beta・production で別々に投入:

```bash
# staging Worker (typedcode-api-staging)
cd packages/workers
wrangler secret put TURNSTILE_SECRET_KEY --config wrangler.staging.toml
wrangler secret put CHECKPOINT_SIGNING_KEY_ID --config wrangler.staging.toml
wrangler secret put CHECKPOINT_SIGNING_KEY_JWK --config wrangler.staging.toml

# beta Worker (typedcode-api-beta)
wrangler secret put TURNSTILE_SECRET_KEY --config wrangler.beta.toml
# ... 同様

# production Worker (typedcode-api)
wrangler secret put TURNSTILE_SECRET_KEY --config wrangler.production.toml
# ... 同様
```

### 初回セットアップ手順

```bash
# 1. KV ネームスペース作成 (staging + beta + production)
wrangler kv namespace create CHECKPOINT_SESSIONS_STAGING
wrangler kv namespace create CHECKPOINT_SESSIONS_BETA
wrangler kv namespace create CHECKPOINT_SESSIONS_PRODUCTION
# → 出力された 3 つの ID を wrangler.{staging,beta,production}.toml の id に書いて commit

# 2. 署名鍵生成 (環境ごとに別鍵を推奨)
npm run gen-checkpoint-key -w @typedcode/workers   # staging 用
npm run gen-checkpoint-key -w @typedcode/workers   # beta 用
npm run gen-checkpoint-key -w @typedcode/workers   # production 用
# → 各 keyId を packages/shared/src/checkpointKeys/registry.ts に append (永続)
# → JWK は対応 Worker に wrangler secret put

# 3. 各 Worker に他のシークレット (TURNSTILE_SECRET_KEY 等) を投入

# 4. GitHub Environment "production" に Required reviewers を 1 名以上設定
```

### デプロイの流れ (運用)

```
ローカル開発 (npm run dev)
   ↓ feature ブランチ → PR → squash merge
main ブランチ push
   ↓
[CI] test → publish-dev-* (auto。アプリごと、editor は workers の後)
   ↓
post-deploy 検査 (ヘッダ・署名鍵・CORS) → staging のブラウザ E2E
   ↓ release.yml の beta (確認したコミットを指定して手で起こす)。beta タグを打ち、タグの ref で deploy.yml を起こす
[CI] test → publish-beta-* (auto。beta 環境。戻すのは前の beta タグの ref で deploy.yml を起こし直す)
   ↓ release.yml の promote (beta → 正式版) か patch (release/A.B)。タグを打ち、タグの ref で deploy.yml を起こす
[CI] test → release-gate (タグの位置の検証) → publish-production-* (承認待ち)
   ↓ Actions タブで Approve
本番デプロイ実行 (Workers → Pages の順。不変条件 10)
```

本番が壊れて直前の版へ戻すときの手順 (Pages → Workers の順、staging では Pages の rollback が使えないこと、戻らない状態) は [CONTRIBUTING.md「本番を戻す」](../../../CONTRIBUTING.md#本番を戻す-ロールバック) にある。
