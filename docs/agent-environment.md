# エージェントの作業環境: 何がリポジトリだけで済み、何が外に要るか

AGENTS.md の手順を、個人のプラグインを入れていないエージェント (Codex・クラウドのセッション・別の人の Claude Code) でも辿れるようにするための棚卸しです (#689)。規約そのものは [AGENTS.md](../AGENTS.md) と [CONTRIBUTING.md](../CONTRIBUTING.md) が正本で、ここでは**各手順を回すのに何が要るか**だけを書きます。

- 個人のプラグイン (メンテナの repo-standards など) は**近道であって前提ではありません**。下の表の「リポジトリだけ」の列と「接続・認証」の列が揃えば、どの手順も回ります
- 手元に無い道具を、あるものとして扱わないでください。無ければ、その手順を飛ばした事実と理由を PR 本文に書きます
- 秘密の値 (トークン・鍵) はここにも PR にも書きません。置き場は gitignore 済みの `.env` / `.dev.vars` と、実行時の環境変数だけです ([docs/setup.md](setup.md))

## 棚卸し

| 作業 | リポジトリだけで済むもの | 個人のプラグイン (任意) | 接続・認証が要るもの |
|---|---|---|---|
| 視覚の証跡 (UI を変える PR) | CI の [visual-evidence.yml](../.github/workflows/visual-evidence.yml) が付ける before/after のコメントの画面を、本文で名指しする / `npm run shots -w @typedcode/e2e` で手元に撮る / ラベル `no-visual-change` | repo-standards の gyazo-capture (画面を撮って上げる MCP と、トークンの読み出し) | 手で上げるなら自分の Gyazo のアクセストークン。動きを WebP に束ねるなら `img2webp` (libwebp)。Gyazo が落ちていれば GitHub にサインイン済みのブラウザ |
| 検査 (完了の定義) | `npm run check` / `npm run check:fast` | なし | e2e が初回に Chromium を取得する (`npm run install-browsers -w @typedcode/e2e`)。`lint:workflows` は actionlint と shellcheck を取得する。どちらもネットワークが要る |
| 開発環境 | `npm run doctor` が足りないものを案内する | なし | Cloudflare (Turnstile・署名鍵) は [docs/setup.md](setup.md)。無くても editor の記録とローカル検証は動く |
| Issue の着手・プラン・PR | [docs/issue-workflow.md](issue-workflow.md) と [Issue テンプレート](../.github/ISSUE_TEMPLATE/)・[PR テンプレート](../.github/pull_request_template.md) で完結する | next-task (着手できる Issue と並行作業の収集。無ければ下の「着手の前に見るもの」を手で引く) | `gh` の認証。ラベル・コメント・PR の作成に書き込み権限が要る |
| 引き継ぎ | Issue / PR のコメント ([docs/issue-workflow.md](issue-workflow.md#コメントの置き場)「コメントの置き場」) | なし | `gh` の認証 |
| マージ後の掃除 | [scripts/sweep.sh](../scripts/sweep.sh) | なし | 初回だけ `git config alias.sweep '!bash scripts/sweep.sh'` (CONTRIBUTING.md「マージ後の掃除」) |
| 実装の委譲 | なし | なし | `.claude/agents/` のサブエージェントは Claude Code 専用。他のエージェントは自分で実装する |

## クラウドのセッションで自動で整うもの

Claude Code のクラウドのセッション (claude.ai/code) では、[.claude/settings.json](../.claude/settings.json) の SessionStart フックが [scripts/session-start.mjs](../scripts/session-start.mjs) を起動 (`startup`) と再開 (`resume`) のたびに呼ぶ (#1119)。スクリプトは `CLAUDE_CODE_REMOTE=true` のときにだけ動き、ローカルでは何も実行も出力もしない (手元の環境は開発者のもの)。

| 整えるもの | 条件 | すること |
|---|---|---|
| ロケール | `LANG` と `LC_ALL` がどちらも無い (コンテナは POSIX ロケールで、日本語を含むパスを使う E2E が時間切れで落ちる。#1100) | `CLAUDE_ENV_FILE` に `export LANG=C.UTF-8` を書く。以後の Bash コマンドに効く |
| Node | `node` が `package.json` の `engines` (`>=24`) を満たさない (クラウドの既定の node は 22 で、ほかの版は `/opt/node<版>` に入っている。[公式ドキュメント](https://code.claude.com/docs/en/cloud-environments)の Installed tools。22 のままだと `engine-strict` の `npm ci` が `EBADENGINE` で止まる) | `/opt/node*/bin`・nvm の `versions/node/*/bin`・`/usr/local/bin` の node を `--version` で確かめ、engines を満たすもののうち最も新しいものを PATH の先頭に置く。`CLAUDE_ENV_FILE` にも `export PATH="<その bin>:$PATH"` を書くので、以後の Bash コマンドにも効く。見つからなければ「Node が足りない」と出して、依存とブラウザを飛ばす |
| 依存 | `node_modules` が無いか、npm の `node_modules/.package-lock.json` が `package-lock.json` と食い違う | `npm ci --include=optional` (CI と同じ) |
| E2E のブラウザ | 毎回 (入っていれば Playwright が取得を飛ばし、1 秒かからない) | `npm run install-browsers -w @typedcode/e2e` (chromium) |

結果の 1 行と、失敗したときの補い方はセッションの文脈に出る。失敗してもセッションは止まらないので、出ていたら補い方のとおりに打ち直す。

次のものはフックでは整わず、claude.ai の環境設定と利用者の側に残る。

- **ネットワーク**: 新しい環境は Limited に「Allow package managers」が付いた状態で始まる。`registry.npmjs.org` と GitHub (actionlint・shellcheck の取得) は既定の許可一覧に入っている。Playwright の配布元は入っていないので、chromium を取得するには環境の **Allowed domains** に `cdn.playwright.dev` と `playwright.download.prss.microsoft.com` を足す ([既定の許可一覧](https://code.claude.com/docs/en/cloud-environments#default-allowed-domains))。ネットワークが None なら、依存もブラウザも入らない
- **`gh` の認証**: Issue・PR への書き込みに要る (上の棚卸しの表)
- **フックが走らないセッション**: 複数のリポジトリを開いたセッションと、プロジェクトのスレッドでは、リポジトリの `.claude/settings.json` のフックが走らない。その場合は、`node -v` が 24 未満なら 24 以上の node がある bin を PATH の先頭に置き (`export PATH="<bin>:$PATH"`)、`export LANG=C.UTF-8`・`npm ci --include=optional`・`npm run install-browsers -w @typedcode/e2e` を手で打つ
- **古いコミットで始まったセッション**: 環境のキャッシュに前のセッションの clone が残っていると、セッションが GitHub のブランチの先頭ではなく、キャッシュに残った同名のローカルブランチの古いコミットで始まることがある。開始時のフックも、その古い作業ツリーのスクリプトで走る (#1133。[#1125 の 3 回目の確認](https://github.com/shinyaoguri/typedcode/pull/1125#issuecomment-7849795977))
  - 見分け方: 始めに `git log -1 --format=%H` と `git ls-remote origin refs/heads/<ブランチ>` を比べる。違っていて、`git reflog --date=iso` の古い時刻に同じブランチの checkout が残っていれば、キャッシュの clone で始まっている
  - そのセッションで続けるなら: `git fetch origin <ブランチ> && git merge --ff-only FETCH_HEAD` でブランチを進めてから、`CLAUDE_CODE_REMOTE=true node scripts/session-start.mjs` でフックを手で実行する。手で実行したフックには `CLAUDE_ENV_FILE` が渡らないので、表示される `export LANG=…`・`export PATH=…` を打つ
  - 次からのセッションのために: 環境の **Allowed domains** にホストを 1 つ足して保存し、すぐ外して保存する。許可するホストを変えるとキャッシュが作り直される ([公式ドキュメント](https://code.claude.com/docs/en/cloud-environments))。[#1125 の 4 回目の確認](https://github.com/shinyaoguri/typedcode/pull/1125#issuecomment-7857057711)は、これで最新のコミットから始まった
- **個人の設定**: `~/.claude` (個人のプラグインやフック) はクラウドに届かない。プラグイン無しでの回し方は、この文書の他の節を参照

## プラグイン無しで視覚の証跡を載せる

AGENTS.md と PR テンプレートの「見た目の証跡」を、プラグイン無しで満たす順です。根拠は [ADR-0036](adr/0036-visual-evidence-on-prs.md) と [ADR-1390](adr/1390-count-ci-captures-named-in-the-body.md)。

1. **CI のコメントの画面を名指しする (既定)**。UI に触れた PR には、visual-evidence が base と head で撮った before/after をコメントします。変化が写っている画面のファイル名を、本文の「見た目の証跡」に 1 行で書けば足ります。画像を貼る必要はありません (クラウドのエージェントが本文に画像記法を書くと、リンクに変わって検査に数えられないため、この書き方を使います)

   ```
   自動撮影: 02-editor.png, 01-editor-typing.webp
   ```

   - ファイル名は `packages/e2e/tests/shots.spec.ts` の `SHOTS` にあるので、PR を開くときに書けます。撮影は十数分かかり、`require-visual-evidence` はそれまで赤く、コメントが付くと自動でやり直されます。push したら撮り直しを待ちます
   - 変えた画面が `SHOTS` に無ければ、撮影 spec に足します。その PR から撮られます (before は「base に無い画面」になる)
   - 名指しした画面が撮れていない・before と after が同じ画像のときは、検査が画面と理由を挙げて落とします
   - before と after が同じ画像の画面は Gyazo へ上げず、コメントの「変化のない画面」に名前だけが載ります。Gyazo の要求の上限 (HTTP 429) に達すると、残りは上げず、コメントの先頭にその旨とやり直し方が出ます (#1518)。このときも、変化が撮れている画面は証跡として数えます ([ADR-1521](adr/1521-count-captures-while-gyazo-is-limited.md))

   fork からの PR とリポジトリに `GYAZO_ACCESS_TOKEN` が無いときは、コメントは付きません
2. **手元で撮って上げる**。撮るのは `npm run shots -w @typedcode/e2e` (出力は `packages/e2e/shots/`。before は main で同じコマンドを打つ)。動きはアニメーション WebP にします (GIF にしない)。上げるのは Gyazo の Upload API で、トークンは自分のものを環境変数で渡します:

   ```bash
   curl -s -F "access_token=$GYAZO_ACCESS_TOKEN" -F "imagedata=@packages/e2e/shots/<file>.png" \
     https://upload.gyazo.com/api/upload
   ```

   返った `url` は**引いて 200 を確かめてから**貼ります (`curl -sI <url> -o /dev/null -w '%{http_code}\n'`)。Gyazo の障害は「上げられたのに URL が死んでいる」形で現れます
3. **Gyazo が落ちていたら** (トークン無しの POST が 400 でなく 5xx、返った URL が 404): GitHub にサインイン済みのブラウザで、PR のコメント欄にファイルを添付して得た URL を使います。GitHub には添付の API が無いので、ブラウザを操作できないセッションでは通りません
4. **どれも通らなければ**、証跡を載せられなかったことと理由を本文に書き、PR を Draft にして人へ返します。`no-visual-change` は見た目が本当に変わらないときだけのラベルで、証跡を載せられなかったときの逃げ道にはしません

## 着手の前に見るもの

next-task が無いときは、並行作業と重ならないことを次の 3 つで確かめます。

```bash
gh issue list --state open --label "verify: triaged" --json number,title,labels   # 着手できる Issue (severity の順に選ぶ)
node scripts/inflight.mjs                                                         # in-flight の PR が触っているファイルと、他が持っている Issue
node scripts/inflight.mjs --paths <触るつもりのパス>...                            # そのパスに触っている open な PR (無ければ「重なりなし」)
```

`gh pr list --json files` を手で引くと、既定で 30 件・1 PR あたり 100 ファイルで黙って切れます。[scripts/inflight.mjs](../scripts/inflight.mjs) は REST の `gh api` でページを回して全件を引き、引けなかった PR はそう名指しします (#1120)。GraphQL を断られるクラウドのセッションでも動きます (#1134)。

他が持っている Issue、in-flight の PR と触るファイルが重なる Issue、同じ親の鎖で先行がまだマージされていない Issue は避けます。
