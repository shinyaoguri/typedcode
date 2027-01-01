# 開発環境セットアップ

このドキュメントはローカル開発環境を 0 から構築する手順です。`npm run doctor` で各ステップの完了状況を確認できます。

## 0. 前提 (絶対必要なもの)

これだけあれば doctor が動きます。残りは doctor が順に案内します。

| ツール | バージョン | インストール |
|---|---|---|
| **Node.js** | 24+ | macOS: `brew install node` / Linux: nvm or apt / Windows: [nodejs.org](https://nodejs.org/) |
| **npm** | 10+ | Node に同梱 |
| **git** | 任意 | macOS: `xcode-select --install` / Linux: `apt install git` / Windows: [git-scm.com](https://git-scm.com/) |

**Cloudflare アカウントは Step 3 で作成**します (無料、決済情報不要)。clone してすぐ doctor を走らせれば、必要なタイミングで「Cloudflare 登録 + `wrangler login` してください」と案内が出ます。

> **Cloudflare 抜きで試したい場合**: editor のタイピング + ハッシュチェーン + ローカル検証は Workers 無しでも動作します。ただし時刻アンカリング (signed checkpoints) と人間認証 (Turnstile) は無効。`packages/editor/.env` の `VITE_API_URL` を空にして `npm run dev:editor` だけ起動すれば最小限の動作確認が可能です。

## 1. clone と install

```bash
git clone git@github.com:shinyaoguri/typedcode.git   # https クローンでも可
cd typedcode
npm install
```

これで **wrangler CLI もこのリポジトリ内に install** されます (グローバルインストール不要、すべて `npx wrangler ...` で呼べる)。

## 2. 設定状況を確認

```bash
npm run doctor
```

doctor は 6 セクションを順に検査します:

1. 基礎ツール (Node / npm / git)
2. ワークスペース (npm install 済か、wrangler が見つかるか)
3. **Cloudflare アカウント** (`wrangler whoami` で認証状態を確認 ← ここで未認証なら登録 + login 案内が出ます)
4. ローカル設定ファイル (`.env`, `.dev.vars`, `wrangler.toml`)
5. 署名鍵 (`localKeys.ts`, `.dev.vars` の keyId/JWK)
6. Cloudflare リソース突合 (`--cf` フラグで KV の実在確認)

各 fail / warn に「何を、どこで、どう書くか」が出ます。以降の Step はその出力に沿って実施してください。

### Step 3: Cloudflare アカウント作成 + ログイン

doctor の Section 3 で「Cloudflare に未認証」と出たら以下を実行:

```bash
# (1) アカウント未作成なら https://dash.cloudflare.com/sign-up で無料登録
#     Email + パスワードのみ、決済情報は不要
# (2) wrangler を CF と接続
npx wrangler login
```

ブラウザが開いて「TypedCode が Cloudflare アカウントにアクセスすることを許可」というプロンプトが出るので Allow。完了後 `npx wrangler whoami` で確認 (account ID が返れば OK)。

### Step 4: Cloudflare のリソース作成

**(a) Turnstile widget** (人間認証用、任意)

[Turnstile dashboard](https://dash.cloudflare.com/?to=/:account/turnstile) → Add Site:
- Domain: `localhost` (ローカル開発のみなら)
- Mode: Managed
- 作成後、**Site Key** (公開) と **Secret Key** (Worker 用) を控える

**(b) KV ネームスペース** (cp セッション state 保管用)

```bash
cd packages/workers
npx wrangler kv namespace create CHECKPOINT_SESSIONS
npx wrangler kv namespace create CHECKPOINT_SESSIONS --preview
```

出力された 2 つの ID を控える。

### Step 5: ローカル設定ファイル

**(a) editor**

```bash
cp packages/editor/.env.example packages/editor/.env
```

[packages/editor/.env](../packages/editor/.env) を編集:
```
VITE_TURNSTILE_SITE_KEY=<Step 4a の Site Key、なくても可>
VITE_API_URL=http://localhost:8787
```

**(b) workers (シークレット)**

```bash
cp packages/workers/.dev.vars.example packages/workers/.dev.vars
```

[packages/workers/.dev.vars](../packages/workers/.dev.vars) を編集:
```
TURNSTILE_SECRET_KEY=<Step 4a の Secret Key、なくても可>
CHECKPOINT_SIGNING_KEY_ID=<Step 6 で生成>
CHECKPOINT_SIGNING_KEY_JWK=<Step 6 で生成>
```

> 既存の環境へ: `ATTESTATION_SECRET_KEY` は [#415](https://github.com/shinyaoguri/typedcode/issues/415) で不要になりました (export 前アテステーションの署名をやめた)。`.dev.vars` や Worker に残っていても無害です。Worker からの消し方と順序は [CHANGELOG](../CHANGELOG.md) の該当項目を参照。

**(c) workers (KV ID)**

`packages/workers/wrangler.toml` のトップレベル `[[kv_namespaces]]` ブロックを編集:
```toml
[[kv_namespaces]]
binding = "CHECKPOINT_SESSIONS"
id = "<Step 4b の id>"
preview_id = "<Step 4b の preview id>"
```

(env.* ブロックは触らない。あれは CI deploy 用)

skip-worktree を当てて git status に出ないようにする:
```bash
git update-index --skip-worktree packages/workers/wrangler.toml
```

隠した後にリポジトリの側の `wrangler.toml` が変わると、`git pull` が `Your local changes to the following files would be overwritten by merge` で止まる。リポジトリの直下で、次のように取り込み直す:
```bash
git update-index --no-skip-worktree packages/workers/wrangler.toml
mv packages/workers/wrangler.toml ../wrangler.toml.bak   # 手元の KV ID の控え
git restore packages/workers/wrangler.toml
git pull
# ../wrangler.toml.bak の id と preview_id を packages/workers/wrangler.toml に書き戻してから
git update-index --skip-worktree packages/workers/wrangler.toml
```

### Step 6: 署名鍵を生成

ローカル開発用に **ECDSA-P256 鍵対**を 1 つ作る。本番/staging 鍵とは別物にすること (登録済鍵を流用すると、ローカルが本番鍵対と区別不能になる)。

`packages/shared/src/checkpointKeys/localKeys.ts` は gitignore 済みで、`npm install` (postinstall) が `localKeys.ts.example` から作る (既にあれば上書きしない。#338)。無ければ `npm run doctor` でも作られる。

```bash
npm run gen-checkpoint-key -w @typedcode/workers
```

出力には 3 パートあるので、それぞれ以下に貼り付け:

1. `=== Public key entry ===` の JSON → `packages/shared/src/checkpointKeys/localKeys.ts` の `LOCAL_CHECKPOINT_PUBLIC_KEYS` 配列に append
2. `CHECKPOINT_SIGNING_KEY_ID=...` → `packages/workers/.dev.vars` の対応行
3. `CHECKPOINT_SIGNING_KEY_JWK={...}` → `packages/workers/.dev.vars` の対応行 (JWK の 1 行 JSON)

### Step 7: 確認

```bash
npm run doctor
```

すべて ✓ なら準備完了:

```bash
npm run dev
# http://localhost:5173 が editor
# http://localhost:5174 が verify (editor の /verify はここへリダイレクト。本番でも verify は別 origin)
# http://localhost:5175 が author (editor の /author はここへリダイレクト。本番でも author は別 origin)
# http://localhost:8787 が workers
```

### Step 8 (任意): Cloudflare リソースの突合

```bash
npm run doctor -- --cf
```

`wrangler.toml` に書いた KV ID が Cloudflare 上の実 KV と一致しているかを確認します。

## トラブルシューティング

### doctor で fail が出る

出力の `> 何を、どこに、どう書く` を順に直してください。1 件直したら再度 `npm run doctor` で確認します。

### `wrangler whoami` が `Not authenticated` を返す

```bash
wrangler login
```
でブラウザ認証するか、`CLOUDFLARE_API_TOKEN` 環境変数を設定。

### Worker 起動で `SIGNING_KEY_NOT_CONFIGURED`

`packages/workers/.dev.vars` の `CHECKPOINT_SIGNING_KEY_ID` と `CHECKPOINT_SIGNING_KEY_JWK` を確認。両方 set されているか。

### Worker 起動で `SIGNING_KEY_UNKNOWN`

`.dev.vars` の keyId が `packages/shared/src/checkpointKeys/{registry,localKeys}.ts` のいずれにも存在しない状態。Step 5 で `LOCAL_CHECKPOINT_PUBLIC_KEYS` に対応する公開鍵 entry を append したか確認。

### 署名 API が `SIGNING_KEY_MISMATCH`

`.dev.vars` の `CHECKPOINT_SIGNING_KEY_JWK` が、`CHECKPOINT_SIGNING_KEY_ID` に対応するレジストリの公開鍵と対になっていない状態。Step 5 で生成した keyId・公開鍵・秘密鍵の 3 点が同じ実行のものか確認する (鍵をやり直したら 3 点とも差し替える。同じ keyId のまま JWK だけ替えない)。

### 署名 API が `SIGNING_KEY_INVALID`

レジストリ上の署名鍵が現時点で無効 (`status: 'revoked'` / `validFrom` が未来 / `validUntil` が過去 / 日時の typo)。`localKeys.ts` の該当エントリの日時と `status` を確認する。原因の詳細は Worker のログに出る。

### 検証で envelope の署名検証失敗

サーバ (Worker) と検証側 (verify) の鍵対が一致していない可能性。Step 5 を再度実行して鍵対を作り直す。

---

# CI / 本番デプロイの設定 (メンテナ向け)

メンテナとして GitHub Actions から自動でデプロイを enable する場合、以下を 1 回設定すれば以降は `main` push → 開発版 (dev) 自動、正式版の昇格と patch (`release.yml`) → タグの ref の `workflow_dispatch` で `deploy.yml` → production 承認待ちのフローで回ります (タグ式 GitHub Flow、[ADR-0028](adr/0028-tag-based-github-flow.md) / [ADR-0055](adr/0055-release-channels-and-calendar-versioning.md))。タグの push では production へ出ません。

## M1. Cloudflare API トークンの発行

CI が `wrangler` を使ってデプロイするので、適切な権限の API トークンが必要です。**権限が足りないと CI が `Authentication error [code: 10000]` で落ちます** (実際に踏みました)。

### 手順

1. [Cloudflare ダッシュボード → My Profile → API Tokens](https://dash.cloudflare.com/profile/api-tokens) を開く
2. **Create Token** → **Custom token**
3. **必要な権限** (4 つ全部必要):

   | 種類 | リソース | 権限 |
   |---|---|---|
   | Account | Cloudflare Pages | **Edit** |
   | Account | Workers Scripts | **Edit** |
   | Account | Workers KV Storage | **Edit** |
   | User | User Details | Read |

   - Pages の Edit が無いと Pages デプロイで落ちる
   - Workers Scripts の Edit が無いと Workers デプロイで落ちる
   - Workers KV Storage の Edit が無いと KV bindings が作れず落ちる
   - User Details Read は account ID 取得用

4. **Account Resources**: `Include` → 自アカウントを選択 (`All accounts` でも可)
5. **Zone Resources**: `Include` → `All zones`
6. **Client IP Address Filtering / TTL**: 空欄で OK
7. **Create Token** → 出力される文字列を控える (**一度しか見られない**)

### account ID の取得

ダッシュボード右側 (またはトップページ右下) に **Account ID** が表示されているのでコピーする。

## M2. GitHub repo に Secrets と設定を投入

### Repo 設定 (Settings → General)

- **Automatically delete head branches** → **ON**
  (= API: `delete_branch_on_merge: true`)
  消えては困るブランチ (`main` と、緊急修正のときだけ作る `release/*`) は ruleset が削除から保護しているため、feature ブランチはマージ時に自動削除してよい。

  ```bash
  gh api -X PATCH repos/<owner>/<repo> -F delete_branch_on_merge=true
  ```

  > 歴史的経緯: 旧 Git Flow 時代は「PR マージで `develop` (staging のソース) が消える」事故を防ぐため OFF を必須としていた。develop 廃止 (ADR-0028) で理由が消滅し、推奨が逆転している。

### Rulesets (Settings → Rules → Rulesets)

- **`protect-key-branches`** (ブランチ): 対象は `main` だけ。削除・force push を禁じ、PR・必須チェック・署名・直線の履歴を求める。必須チェックは、最新の main を取り込んだ状態であることまでは求めない (`strict_required_status_checks_policy: false`。代わりに `merge-recheck.yml` が、main が進むたびに開いている PR を検査し直す。[ADR-1155](adr/1155-recheck-open-prs-when-main-advances.md))。承認レビューの件数は 0
- **`protect-release-branches`** (ブランチ): 対象は `release/*` (メンテナンス期間の外 = 学期中の patch のブランチ。[ADR-0055](adr/0055-release-channels-and-calendar-versioning.md) の決定 6・[ADR-0065](adr/0065-maintenance-month-releases.md))。規則は `protect-key-branches` と同じものから、次の 2 点だけを変える
  - **直線の履歴 (`required_linear_history`) を入れない**。main の履歴には旧 Git Flow の頃の merge コミットがあり、この規則は新しいブランチの作成でその履歴の全体を見る。main から切る `release/A.B` は必ずそのコミットを含むので、規則があると正式版のタグからブランチを切る push (CONTRIBUTING.md「本番緊急修正」の手順 2) が `This branch must not contain merge commits` で拒否される (#855)。そのため `release/*` は `protect-key-branches` の対象に足さず、別の ruleset にする。直線の履歴は、規則が無くても保たれる (リポジトリが許す merge 方式は squash だけで、PR の規則も `allowed_merge_methods` を squash に限っている)
  - **必須チェックは作成時に求めない** (`do_not_enforce_on_create`)。必須チェックには PR でしか走らない検査 (`pr-title`・`require-issue` など) が入っている
  - 作り方: `protect-key-branches` を読み、名前・対象と上の 2 点だけを変えて作る

    ```bash
    id=$(gh api repos/<owner>/<repo>/rulesets --jq '.[] | select(.name == "protect-key-branches") | .id')
    gh api "repos/<owner>/<repo>/rulesets/$id" \
      | jq '{name: "protect-release-branches", target, enforcement, bypass_actors,
             conditions: {ref_name: {include: ["refs/heads/release/*"], exclude: []}},
             rules: [.rules[] | select(.type != "required_linear_history")
                     | if .type == "required_status_checks" then .parameters.do_not_enforce_on_create = true else . end]}' \
      | gh api -X POST repos/<owner>/<repo>/rulesets --input -
    ```

  - 設定の確認 (読むだけ):

    ```bash
    gh api repos/<owner>/<repo>/rulesets --jq '.[] | "\(.id) \(.name) \(.target)"'
    gh api repos/<owner>/<repo>/rulesets/<ruleset-id> --jq '{include: .conditions.ref_name.include, rules: [.rules[].type]}'
    ```

- **`v*` タグ**: 削除と更新を禁じる (作成は許す)。打ったタグは付け替えない

### Repo level secrets (Settings → Secrets and variables → Actions → New repository secret)

| Secret | 値 |
|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | account ID |
| `CLOUDFLARE_PROJECT_NAME` | Cloudflare Pages のプロジェクト名 (**M3 で作成**したもの) |

> **`CLOUDFLARE_API_TOKEN` は repo level に置かない**。preview / dev / beta / production で同一 token を共用すると、PR プレビュー (= fork や任意ブランチから走り得る) でも本番デプロイ権限を持つ token が露出する。**Environment secret として環境ごとに分け**、production token は production Environment (承認ゲート配下) に置く。
>
> PR のコードを走らせる job (`deploy.yml` の `build-preview`) にはトークンを渡さない (#582)。`build-preview` は secrets を持たない `preview` 環境で build して artifact に上げるだけで、`dev` のトークンで `pages deploy` するのは PR のコードを checkout しない `deploy-preview.yml` (workflow_run) の方。
>
> deploy job はすべて `environment:` を宣言しているので、**Environment secret は同名の repo secret を自動的に上書き**する。ワークフロー側 (`${{ secrets.CLOUDFLARE_API_TOKEN }}`) は変更不要。

### Repo level variables (Settings → Secrets and variables → Actions → Variables → New repository variable)

| Variable | 値 |
|---|---|
| `CLOUDFLARE_VERIFY_PROJECT_NAME` | verify 用の Cloudflare Pages のプロジェクト名 (**M3 で作成**したもの。#857。例: `typedcode-verify`) |
| `CLOUDFLARE_AUTHOR_PROJECT_NAME` | author (作問画面) 用の Cloudflare Pages のプロジェクト名 (**M3 で作成**したもの。#858。例: `typedcode-author`) |

verify と author は editor と別の Pages プロジェクト・別の origin で配信する ([ADR-0052](adr/0052-independent-app-packages-and-deployments.md))。プロジェクト名は `https://<branch>.<名前>.pages.dev` として公開の URL に出るので、secret ではなく variable に置く。variable なら secrets を持たない `build-preview` からも verify と author の URL を組んでビルドに埋め込める。どちらかが空のままだと `build-preview` / `publish-app.yml` (editor・verify・author の公開) / `deploy-preview.yml` が最初の step で `::error::` を出して落ちる。2 つに同じプロジェクトを入れても落ちる (後から送った方が前の配信物を上書きするため)。

```bash
gh variable set CLOUDFLARE_VERIFY_PROJECT_NAME --body '<verify のプロジェクト名>'
gh variable set CLOUDFLARE_AUTHOR_PROJECT_NAME --body '<author のプロジェクト名>'
```

プロジェクト名が editor のプロジェクト名 (secret の `CLOUDFLARE_PROJECT_NAME`) を部分文字列として含む (例: `typedcode` に対する `typedcode-verify`・`typedcode-author`) と、その名前を含む URL は GitHub に secret としてマスクされる。`deploy.yml` は job の間で deployment の label だけを渡して、受け手の job で URL を組み直す。

### GitHub Environments の作成

Settings → Environments → **New environment**:

#### Environment `preview` (PR プレビューの build 用。**secrets を置かない**)

PR のコードを走らせる `build-preview` が使う。バンドルに埋め込まれる公開値だけを **Variables** に置く (Secrets に置くと PR のコードへ渡る)。値は `dev` と同じ。

- Variables (Add variable):

  | Variable | 値 |
  |---|---|
  | `VITE_API_URL` | staging Worker の URL (`https://typedcode-api-staging.<your-subdomain>.workers.dev`) |
  | `VITE_TURNSTILE_SITE_KEY` | Cloudflare の公開テスト用 Site Key `1x00000000000000000000AA` (`dev` と同じ。[ADR-0049](adr/0049-staging-turnstile-testing-keys.md)) |

```bash
gh api -X PUT repos/<owner>/<repo>/environments/preview
gh variable set VITE_API_URL --env preview --body 'https://typedcode-api-staging.<your-subdomain>.workers.dev'
gh variable set VITE_TURNSTILE_SITE_KEY --env preview --body '1x00000000000000000000AA'
```

#### Environment `dev` (承認不要、main push で自動デプロイ。PR プレビューの deploy もこの環境のトークンを使う)
- Secrets (Add secret):

  | Secret | 値 |
  |---|---|
  | `CLOUDFLARE_API_TOKEN` | **dev/preview 専用 token**。Pages:Edit + 開発版の Worker (`typedcode-api-staging`) への権限に絞る (本番 Worker 編集権限は付けない) |
  | `VITE_API_URL` | staging Worker の URL (`https://typedcode-api-staging.<your-subdomain>.workers.dev`) |
  | `VITE_TURNSTILE_SITE_KEY` | Cloudflare の公開テスト用 Site Key `1x00000000000000000000AA` (常に通る。main push ごとに開発版の実 URL をブラウザ E2E で通すため。[ADR-0049](adr/0049-staging-turnstile-testing-keys.md)) |

- **Deployment branches and tags** → **Selected branches and tags** で `main` だけを許す。使うのは main の ref の `publish-dev-*` (publish-app.yml) と `restore.yml` (保存済みの成果物への復旧。#1105)、default branch (main) の ref で動く `deploy-preview.yml` だけ。絞らないと、任意のブランチに workflow を足して push すれば `environment: dev` 経由でトークンを取り出せる (#582)

#### Environment `staging` (使っていない。#1532)
- 開発版の内部の名前を `dev` に変える前の環境。Secrets と **Deployment branches and tags** は `dev` と同じ。`staging` への配信を止めたので、もう使っていない。最後の成果物の保存期間 (30 日) が過ぎたら消す。新しく立てるときは作らない

#### Environment `beta` (承認不要、beta 形のタグ `v*-beta.N` の ref の `workflow_dispatch` でのみ動作。#845)
- Secrets:

  | Secret | 値 |
  |---|---|
  | `CLOUDFLARE_API_TOKEN` | **beta 専用 token**。Pages:Edit + 対象 beta Worker への権限に絞る (本番 Worker 編集権限は付けない) |
  | `VITE_API_URL` | beta の API のカスタムドメイン (`https://api-beta.typedcode.dev`。下の M3「API のカスタムドメイン」で付けてから入れる) |
  | `VITE_TURNSTILE_SITE_KEY` | beta 用の Turnstile widget (M3) の Site Key。公開テストキーは使わない (beta の Worker はテストキーの結果を拒否する) |

- **Deployment branches and tags** → **Selected branches and tags** で、**tag rule `v*-beta.*` だけ**を許す。使うのは beta タグの ref の `publish-beta-*` (publish-app.yml) だけ。絞らないと、任意のブランチに workflow を足して push すれば `environment: beta` 経由でトークンを取り出せる
- Pages:Edit はアカウント単位でしか絞れないので、このトークンは本番の Pages のプロジェクトにも書ける (`dev` のトークンと同じ。#582)。承認の無い環境に置くトークンなので、上の tag rule を必ず入れる

```bash
gh api -X PUT repos/<owner>/<repo>/environments/beta --input - <<'JSON'
{"deployment_branch_policy": {"protected_branches": false, "custom_branch_policies": true}}
JSON
gh api -X POST repos/<owner>/<repo>/environments/beta/deployment-branch-policies -f name='v*-beta.*' -f type=tag
gh secret set CLOUDFLARE_API_TOKEN --env beta       # 値は対話で貼る (コマンドに書かない)
gh secret set VITE_API_URL --env beta
gh secret set VITE_TURNSTILE_SITE_KEY --env beta
```

#### Environment `production` (承認ゲート付き、`v*` タグの ref の `workflow_dispatch` (公開) と main の ref の `restore.yml` (復旧。#1105) でのみ動作)
- Secrets:

  | Secret | 値 |
  |---|---|
  | `CLOUDFLARE_API_TOKEN` | **本番専用 token**。承認ゲート配下なので Approve を経ないと使われない |
  | `VITE_API_URL` | 本番 Worker の URL |
  | `VITE_TURNSTILE_SITE_KEY` | 本番 Turnstile Site Key |

- **Deployment protection rules** → **Required reviewers** を ON にして自分 (またはチーム) を 1 名以上追加
  → これで昇格・patch が起こした Deploy の run (タグの ref) で、Actions タブの Approve を押すまで本番デプロイが保留される
  → 本番 `CLOUDFLARE_API_TOKEN` もこのゲートの内側にあるため、承認なしには使われない
- **Deployment branches and tags** は今は絞っていない (production へ出るかは `deploy.yml` の `if` と承認が決める)。絞る場合は **tag rule `v*` と branch rule `main` を必ず含める** (配信はタグの ref で走るので、branch のみに制限するとタグからのデプロイが拒否され、リリースが不能になる。`restore.yml` は main の ref で走るので、`main` を外すと本番を戻せなくなる)

## M3. Cloudflare 側の準備

### Pages プロジェクト作成 (初回のみ)

CI が `wrangler pages deploy --project-name=<name>` で使うプロジェクトが Cloudflare 上に存在する必要があります。

**方法 A: Cloudflare ダッシュボード** (推奨)

1. [https://dash.cloudflare.com](https://dash.cloudflare.com) → Workers & Pages → **Create application** → **Pages** → **Connect to Git** または **Direct Upload**
2. Direct Upload なら名前 (例: `typedcode`) を入力して空のプロジェクトを作成
3. この名前を `CLOUDFLARE_PROJECT_NAME` repo secret として M2 で投入

**方法 B: wrangler CLI**

```bash
npx wrangler pages project create typedcode --production-branch=main
```

### verify と author の Pages プロジェクト作成 (初回のみ。#857 / #858)

verify と author は editor と別のプロジェクトへ送る。上と同じ方法でプロジェクトを 1 つずつ作り (例: `typedcode-verify` と `typedcode-author`)、その名前を M2 の repo variable `CLOUDFLARE_VERIFY_PROJECT_NAME` / `CLOUDFLARE_AUTHOR_PROJECT_NAME` に入れる。production branch は `main` にする (`publish-production-*` の publish-app.yml が `--branch=main` で送る)。

```bash
npx wrangler pages project create <verify のプロジェクト名> --production-branch=main
npx wrangler pages project create <author のプロジェクト名> --production-branch=main
```

配信の URL:

| 環境 | editor | verify | author |
|---|---|---|---|
| production | `https://typedcode.dev` (カスタムドメイン) | `https://verify.typedcode.dev` (カスタムドメイン) | `https://author.typedcode.dev` (カスタムドメイン) |
| beta | `https://beta.typedcode.dev` (カスタムドメイン) | `https://verify-beta.typedcode.dev` (カスタムドメイン) | `https://author-beta.typedcode.dev` (カスタムドメイン) |
| dev | `https://dev.<editor のプロジェクト>.pages.dev` | `https://dev.<verify のプロジェクト>.pages.dev` | `https://dev.<author のプロジェクト>.pages.dev` |
| PR の preview | `https://pr-<PR 番号>.<editor のプロジェクト>.pages.dev` | `https://pr-<PR 番号>.<verify のプロジェクト>.pages.dev` | `https://pr-<PR 番号>.<author のプロジェクト>.pages.dev` |

- production の verify の正規の入口は `https://verify.typedcode.dev`、author は `https://author.typedcode.dev`。ダッシュボードの Workers & Pages → それぞれのプロジェクト → **Custom domains** で足す。**分けた最初の正式版を production へ出す前に**済ませる (editor の `https://typedcode.dev/verify` と `/author`・`/author.html` は、そのビルドからここへ 302 で転送する)
- 互いの URL はビルドに埋め込む (`VITE_VERIFY_URL` / `VITE_EDITOR_URL` / `VITE_AUTHOR_URL`)。`deploy.yml` が環境ごとに上の表の値を渡すので、プロジェクト名を変えたら variable も変える (preview と dev の editor のホストは `deploy.yml` に `typedcode.pages.dev` と書いてある)
- verify と author は Worker の API を呼ばないので、Worker の `ALLOWED_ORIGINS` と Turnstile のホスト名に verify と author の origin を足さない (ADR-0052 §3)
- author の配信ヘッダ (COOP / COEP / CSP) は author のビルドが出す `_headers` で、editor の CSP は掛からない。教材フォルダ・表示言語・テーマの記憶は origin ごとなので、editor の origin の `/author` で開いていた利用者は author の origin で教材フォルダを開き直す

確認:
```bash
npx wrangler pages project list
```

### beta のカスタムドメイン (初回のみ。#845)

beta は新しいプロジェクトを作らず、editor・verify・author の既存のプロジェクトへ `--branch=beta` で送る。`https://beta.<プロジェクト>.pages.dev` という alias になるので、そこへカスタムドメインを付ける ([Cloudflare の手順](https://developers.cloudflare.com/pages/how-to/custom-branch-aliases/))。3 つとも、次を行う。

| プロジェクト | カスタムドメイン | CNAME の向き先 |
|---|---|---|
| editor | `beta.typedcode.dev` | `beta.<editor のプロジェクト>.pages.dev` |
| verify | `verify-beta.typedcode.dev` | `beta.<verify のプロジェクト>.pages.dev` |
| author | `author-beta.typedcode.dev` | `beta.<author のプロジェクト>.pages.dev` |

1. 先に `beta` の branch への配信を 1 回成功させる (最初の beta 版の `publish-beta-*` が緑になればよい。配信後の検査は、その deploy の URL で見るので、カスタムドメインが無くても通る)
2. ダッシュボードの Workers & Pages → プロジェクト → **Custom domains** → **Set up a custom domain** で、上の表のドメインを足して有効にする
3. `typedcode.dev` のゾーンの DNS で、足したドメインの CNAME の向き先を `<プロジェクト>.pages.dev` から `beta.<プロジェクト>.pages.dev` へ変える。**プロキシ (オレンジの雲) は有効のままにする**。無効にすると、beta ではなく本番の branch が表示される
4. 開いて About の版が `vYYYY.M.P-beta.N` になっていることを見る。正式版の番号が出たら、3 が効いていない

2 から 3 までの間は、beta の URL が本番の配信物を返す。利用者に案内するのは 4 の後にする。beta の Worker が許す origin は `https://beta.typedcode.dev` だけなので、`https://beta.<editor のプロジェクト>.pages.dev` を直接開いても署名は受けられない。

### API のカスタムドメイン (環境ごとに初回のみ。#1329)

API を `typedcode.dev` のゾーンのホスト名で受けると、ゾーンの Rate limiting rule が Worker の手前で効く ([packages/workers/docs/api.md](../packages/workers/docs/api.md))。いまは beta だけ。

| 環境 | Worker | カスタムドメイン |
|---|---|---|
| beta | `typedcode-api-beta` | `api-beta.typedcode.dev` |

1. **設定を merge する前に**、ダッシュボードの Workers & Pages → Worker → **ドメイン** (Domains) → **ドメインを追加** で、上の表のドメインを足す。DNS レコードと証明書は Cloudflare が作る
   - 同じ名前の CNAME が既にあると、ここで断られる。**CI の `wrangler deploy` は、断らずに既存のレコードを置き換える**ので、先にここで確かめる
   - 先に付けておけば、配信用のトークンにゾーンの権限は要らない ([Cloudflare の文書](https://developers.cloudflare.com/workers/authorization/workers/))。配信が権限で落ちたら、トークンに Zone → Workers Routes → Edit を、`typedcode.dev` だけに絞って足す
2. `https://<カスタムドメイン>/health` が 200 を返すことを見る
3. `wrangler.<環境>.toml` に同じドメインと `workers_dev = true` を書いて merge する
4. Environment の secret `VITE_API_URL` を `https://<カスタムドメイン>` に変える。次の配信の editor から、新しいホストを使う。戻すときは値を戻して配信し直す (旧 URL も動いている)

### 環境ごとの KV ネームスペース作成

```bash
cd packages/workers
npx wrangler kv namespace create CHECKPOINT_SESSIONS_STAGING
npx wrangler kv namespace create CHECKPOINT_SESSIONS_BETA
npx wrangler kv namespace create CHECKPOINT_SESSIONS_PRODUCTION
```

出力された 3 つの ID を [packages/workers/wrangler.staging.toml](../packages/workers/wrangler.staging.toml) / [packages/workers/wrangler.beta.toml](../packages/workers/wrangler.beta.toml) / [packages/workers/wrangler.production.toml](../packages/workers/wrangler.production.toml) の `id = "..."` に貼り付け commit する (KV ID は秘密情報ではない)。

> **授業・試験で使う環境は Cloudflare の Workers Paid が前提です。** `/api/checkpoint/sign` は 1 回の署名ごとに KV の read と write を 1 回ずつ使い、Free の KV write は 1 日 1,000 回までです (40 人の授業なら開始から数分で尽きます)。操作回数の式・上限表・枯渇時の挙動は [packages/workers/docs/kv.md の「KV の容量見積もりと枯渇時の挙動」](../packages/workers/docs/kv.md) を参照してください。個人で動作を試すだけなら Free でも動きます。

### Turnstile widget (production と beta に作成。開発版と PR プレビューは公開テストキー)

[Turnstile dashboard](https://dash.cloudflare.com/?to=/:account/turnstile) で **production widget** を作り、Domain に本番ドメインを許可する。**Site Key** を GitHub Environment `production` の Secret (M2 で投入)、**Secret Key** を後で wrangler secret で投入する。beta にも別の widget を作り (Domain は `beta.typedcode.dev`)、Site Key を Environment `beta` の Secret に、Secret Key を beta の Worker に入れる (利用者が使う環境なので、テストキーにしない)。

開発版と PR プレビューには widget を作らず、Cloudflare の公開テストキー (常に通る) を使う。Site Key `1x00000000000000000000AA` を Environment `dev` の Secret と `preview` の Variable に、Secret Key `1x0000000000000000000000000000000AA` を staging Worker の `TURNSTILE_SECRET_KEY` に入れる。headless のブラウザでは本物の Turnstile を安定して通せないので、main push ごとに開発版の実 URL を E2E で通すためにこうしている。テストキーの siteverify は `hostname: "example.com"` を返すが、Worker は `ENVIRONMENT = "staging"` のときだけそれを通し、beta と production では拒否する。代わりに、開発版では本物の Turnstile を確かめられない (通すのは beta と production)。根拠と代わりに失うものは [ADR-0049](adr/0049-staging-turnstile-testing-keys.md)。

### Worker 個別シークレット投入

Pages bundle の `VITE_API_URL` 等は GitHub Secrets で済みますが、Worker 内で動くシークレット (`TURNSTILE_SECRET_KEY` 等) は **`npx wrangler secret put` で Worker に直接** 投入します。

```bash
cd packages/workers

# staging Worker (TURNSTILE_SECRET_KEY は公開テスト用の 1x0000000000000000000000000000000AA)
npx wrangler secret put TURNSTILE_SECRET_KEY --config wrangler.staging.toml
npx wrangler secret put CHECKPOINT_SIGNING_KEY_ID --config wrangler.staging.toml   # M4 で生成
npx wrangler secret put CHECKPOINT_SIGNING_KEY_JWK --config wrangler.staging.toml  # M4 で生成

# beta Worker (同じ 3 件、値は別物にする。Worker がまだ無いと、作ってよいか聞かれる)
npx wrangler secret put TURNSTILE_SECRET_KEY --config wrangler.beta.toml
npx wrangler secret put CHECKPOINT_SIGNING_KEY_ID --config wrangler.beta.toml
npx wrangler secret put CHECKPOINT_SIGNING_KEY_JWK --config wrangler.beta.toml

# production Worker (同じ 3 件、値は別物にする)
npx wrangler secret put TURNSTILE_SECRET_KEY --config wrangler.production.toml
npx wrangler secret put CHECKPOINT_SIGNING_KEY_ID --config wrangler.production.toml
npx wrangler secret put CHECKPOINT_SIGNING_KEY_JWK --config wrangler.production.toml
```

## M4. 環境ごとの署名鍵を登録

staging・beta・production で別の ECDSA-P256 鍵対を使う (1 つが漏れても他が無事。検証器も鍵の環境で信頼を分ける)。

```bash
# staging 鍵
npm run gen-checkpoint-key -w @typedcode/workers
# → 出力された keyId / publicKey entry / privateKey JWK を控える

# beta 鍵
npm run gen-checkpoint-key -w @typedcode/workers
# → 同上

# production 鍵
npm run gen-checkpoint-key -w @typedcode/workers
# → 同上
```

それぞれ:

1. **公開鍵 entry** を [packages/shared/src/checkpointKeys/registry.ts](../packages/shared/src/checkpointKeys/registry.ts) の `CHECKPOINT_PUBLIC_KEYS` 配列に **append** (既存エントリは削除しない、`status: 'active'` で追加)。`environment` に、その鍵を使う環境 (`'staging'` / `'beta'` / `'production'`) を書く
2. **keyId** と **privateKey JWK** を M3 の `npx wrangler secret put` で対応 Worker に投入
3. commit & push (registry.ts 変更)

## M5. 動作確認

### doctor で全項目チェック

`--maintainer` を付けると **GitHub Actions / dev / beta / production 側のすべて** を一括検査します:

```bash
npm run doctor -- --maintainer
```

検査内容 (Environment の「Deployment branches and tags」と、verify / author の Pages プロジェクト名の variable は見ません。variable が無ければ deploy が名前を挙げて止まります):

- repo 設定 (`delete_branch_on_merge=true`)
- repo level secrets (`ACCOUNT_ID`, `PROJECT_NAME`。`CLOUDFLARE_API_TOKEN` が repo level にあると warn)
- Environments (`dev`, `beta`, `production`) の存在
- production の Required reviewers
- 各 environment の secrets (`CLOUDFLARE_API_TOKEN`, `VITE_API_URL`, `VITE_TURNSTILE_SITE_KEY`)
- `wrangler.staging.toml` / `wrangler.beta.toml` / `wrangler.production.toml` の KV ID
- dev (`typedcode-api-staging`) / beta / production Worker のデプロイ状態
- 各 Worker の secrets (`TURNSTILE_SECRET_KEY`, `CHECKPOINT_SIGNING_KEY_ID`, `CHECKPOINT_SIGNING_KEY_JWK`)
- Cloudflare Pages プロジェクトの存在

これですべて ok なら、CI 経由のデプロイがフローします。

### スモークテスト

`main` ブランチに空 commit を push (main が PR 必須の場合は空 PR を squash merge):

```bash
git commit --allow-empty -m "trigger CI smoke test"
git push origin main
```

GitHub Actions タブで:

- ✓ `test` / `check` / `e2e`
- ✓ `select-apps` と `publish-dev-workers` / `publish-dev-editor` / `publish-dev-verify` / `publish-dev-author` (開発版の Worker + editor・verify・author の Pages の dev エイリアス。アプリごとの job)
- ✓ `e2e-dev`
- ⊘ `build-preview` (skipped, push event のため。`Deploy Preview` workflow も PR の run ではないので skipped)
- ⊘ `publish-beta-*` / `nightly-gate` / `release-gate` / `publish-production-*` (skipped, タグの ref の `workflow_dispatch` ではないため)

すべて green なら、本番リリースは正式版の昇格 (`gh workflow run release.yml -f action=promote -f beta_tag=<beta タグ>`) か patch (`-f action=patch -f branch=release/A.B`) で、タグの ref の Deploy の run が承認待ちになります (手順は [CONTRIBUTING.md](../CONTRIBUTING.md)「リリース」「本番緊急修正」)。

beta は、次の beta 版 (`gh workflow run release.yml`。既定の `action` が `beta`) が起こす Deploy の run で確かめます。`publish-beta-workers` / `publish-beta-editor` / `publish-beta-verify` / `publish-beta-author` が緑になり、`publish-dev-*` と `publish-production-*` が skipped なら設定できています。

## トラブルシューティング (CI)

### `Authentication error [code: 10000]`

CF API token の権限不足。M1 の権限 4 種類が全部設定されているか確認。

### `Pages API failed: Invalid commit message [code: 8000111]`

CF Pages API が非 ASCII コミットメッセージを弾くケース。`deploy.yml` で `--commit-message="${{ github.sha }}"` を渡しているはずなので、ここを削っていないか確認。

### `CLOUDFLARE_VERIFY_PROJECT_NAME` / `CLOUDFLARE_AUTHOR_PROJECT_NAME` が空か、Pages のプロジェクト名の形でない

その repo variable が無い (M2) か、英小文字・数字・ハイフン以外を含む。M3 の verify / author のプロジェクトを作り、その名前を入れる。2 つが同じプロジェクトを指しているときも同じ step が落ちる。

### PR の preview で editor と verify / author が互いに行き来できない / `/verify`・`/author` の転送先が開けない

PR の preview は、editor・verify・author をそれぞれのプロジェクトの `pr-<PR 番号>` という branch で送り、`https://pr-<N>.<project>.pages.dev` をビルドに埋め込む (PR の head のブランチ名は使わない。alias の切り詰めの規則が文書に無く、前もって URL を組めないため)。Cloudflare が別の alias を付けると、`deploy-preview.yml` が warning を出す。`deploy.yml` の `build-preview` と `deploy-preview.yml` の branch 名 (`pr-<N>`) が揃っているか、editor のプロジェクトのホスト (`typedcode.pages.dev`) と variable が実際のプロジェクト名と合っているかを確認。

### 本番デプロイが承認待ちにならず即実行される

`production` Environment に Required reviewers が設定されていない。M2 を再確認。

### タグを打ったのに本番デプロイが走らない / 拒否される

- タグの push では走らない。本番デプロイは、タグの ref を指定した `deploy.yml` の `workflow_dispatch` でだけ走る (昇格・patch の `release.yml` が起こす)。起こし直すなら `gh workflow run deploy.yml --ref <tag>`
- タグが `-` を含まない `v` 始まりか (`v1.5.0`)。beta 形 (`-beta.N`) では `nightly-gate` / `release-gate` / `publish-production-*` が skipped になる
- タグのコミットの `deploy.yml` が `workflow_dispatch` を持つか。`workflow_dispatch` が入る前 (#844 より前) のコミットに打ったタグでは起こせない
- タグの位置 (`release-gate` の `node scripts/release.mjs verify-tag` で拒否される): 正式版 `vA.B.0` は main の祖先、`.0` の後の版 `vA.B.P` は `vA.B.0` の子孫で、かつ main (メンテナンス期間中の昇格) か `release/A.B` (期間外の patch) の祖先であること
- `production` Environment の Deployment branches/tags 制限に tag rule `v*` が含まれているか (branch のみに絞るとタグデプロイが拒否される)。

### beta 版は出たのに beta 環境へ配信されない

- `release.yml` の beta の run の summary に「beta 環境の配信を起こした」が出ているか。出ていなければ `gh workflow run deploy.yml --ref <beta タグ>` で起こす
- `publish-beta-workers` が KV の ID で落ちるなら、`wrangler.beta.toml` の `id` が、配信先のアカウントの KV の ID になっているか (M3)
- `environment` の保護規則で拒否されるなら、`beta` Environment の tag rule が `v*-beta.*` になっているか (M2)
- 配信は緑なのに https://beta.typedcode.dev が正式版を返すなら、DNS の CNAME の向き先かプロキシの設定 (M3 の「beta のカスタムドメイン」)

### 本番デプロイが Pages の preview 扱いになる

タグ checkout は detached HEAD のため、`pages deploy` に `--branch=main` (= Pages プロジェクトの production branch) を明示する必要がある。deploy.yml の editor・verify・author のどの deploy からも削っていないか、verify と author のプロジェクトの production branch が `main` か確認。

---

## 関連ドキュメント

- [README.md](../README.md) — プロジェクト概要
- [AGENTS.md](../AGENTS.md) — リポジトリ全体の玄関口
- [packages/workers/AGENTS.md](../packages/workers/AGENTS.md) — Workers サブシステムの責務と不変条件
- [docs/system-spec.md](system-spec.md) — システム仕様
