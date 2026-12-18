# エージェントの作業環境: 何がリポジトリだけで済み、何が外に要るか

AGENTS.md の手順を、個人のプラグインを入れていないエージェント (Codex・クラウドのセッション・別の人の Claude Code) でも辿れるようにするための棚卸しです (#689)。規約そのものは [AGENTS.md](../AGENTS.md) と [CONTRIBUTING.md](../CONTRIBUTING.md) が正本で、ここでは**各手順を回すのに何が要るか**だけを書きます。

- 個人のプラグイン (メンテナの repo-standards など) は**近道であって前提ではありません**。下の表の「リポジトリだけ」の列と「接続・認証」の列が揃えば、どの手順も回ります
- 手元に無い道具を、あるものとして扱わないでください。無ければ、その手順を飛ばした事実と理由を PR 本文に書きます
- 秘密の値 (トークン・鍵) はここにも PR にも書きません。置き場は gitignore 済みの `.env` / `.dev.vars` と、実行時の環境変数だけです ([docs/setup.md](setup.md))

## 棚卸し

| 作業 | リポジトリだけで済むもの | 個人のプラグイン (任意) | 接続・認証が要るもの |
|---|---|---|---|
| 視覚の証跡 (UI を変える PR) | CI の [visual-evidence.yml](../.github/workflows/visual-evidence.yml) が付ける before/after のコメントを本文へ写す / `npm run shots -w @typedcode/e2e` で手元に撮る / ラベル `no-visual-change` | repo-standards の gyazo-capture (画面を撮って上げる MCP と、トークンの読み出し) | 手で上げるなら自分の Gyazo のアクセストークン。動きを WebP に束ねるなら `img2webp` (libwebp)。Gyazo が落ちていれば GitHub にサインイン済みのブラウザ |
| 検査 (完了の定義) | `npm run check` / `npm run check:fast` | なし | e2e が初回に Chromium を取得する (`npm run install-browsers -w @typedcode/e2e`)。`lint:workflows` は actionlint と shellcheck を取得する。どちらもネットワークが要る |
| 開発環境 | `npm run doctor` が足りないものを案内する | なし | Cloudflare (Turnstile・署名鍵) は [docs/setup.md](setup.md)。無くても editor の記録とローカル検証は動く |
| Issue の着手・プラン・PR | AGENTS.md「Issue と着手」と [Issue テンプレート](../.github/ISSUE_TEMPLATE/)・[PR テンプレート](../.github/pull_request_template.md) で完結する | next-task (着手できる Issue と並行作業の収集。無ければ下の「着手の前に見るもの」を手で引く) | `gh` の認証。ラベル・コメント・PR の作成に書き込み権限が要る |
| 引き継ぎ | Issue / PR のコメント (AGENTS.md「コメントの置き場」) | なし | `gh` の認証 |
| マージ後の掃除 | [scripts/sweep.sh](../scripts/sweep.sh) | なし | 初回だけ `git config alias.sweep '!bash scripts/sweep.sh'` (CONTRIBUTING.md「マージ後の掃除」) |
| 実装の委譲 | なし | なし | `.claude/agents/` のサブエージェントは Claude Code 専用。他のエージェントは自分で実装する |

## プラグイン無しで視覚の証跡を載せる

AGENTS.md と PR テンプレートの「before/after を本文へ」を、プラグイン無しで満たす順です。根拠は [ADR-0036](adr/0036-visual-evidence-on-prs.md)。

1. **CI のコメントを写す (既定)**。UI に触れた PR には、visual-evidence が base と head で撮った before/after の表をコメントします。その表を本文の「見た目の証跡」へ写せば足ります。fork からの PR とリポジトリに `GYAZO_ACCESS_TOKEN` が無いときは、コメントは付きません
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

`gh pr list --json files` を手で引くと、既定で 30 件・1 PR あたり 100 ファイルで黙って切れます。[scripts/inflight.mjs](../scripts/inflight.mjs) は切れた分を引き直し、引けなかった PR はそう名指しします (#1120)。

他が持っている Issue、in-flight の PR と触るファイルが重なる Issue、同じ親の鎖で先行がまだマージされていない Issue は避けます。
