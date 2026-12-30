# CLAUDE.md

@AGENTS.md

規約の正本は上で読み込んでいる [AGENTS.md](AGENTS.md) です。このファイルには、Claude Code にしか効かないものだけを置きます。

## モデルの役割分担 (コスト最適化)

メインセッションを高コストモデル (Fable など) で走らせている場合、**まとまったコード編集をメインループで直接行わない**。実装は `.claude/agents/` のサブエージェントに委譲し、メインループは要件整理・設計判断・タスク分解・結果レビュー・ユーザーへの報告に徹する。

| エージェント | モデル | 使いどころ |
|---|---|---|
| `implementer` | `opus` | 方針が固まった実装。複数ファイル編集・新機能・リファクタ・テスト作成 |
| `mechanic` | `sonnet` | 機械的変更。rename / i18n キー追加 / typo / 定型修正 / lint 対応 |

- モデルは frontmatter の `model:` にエイリアスで書き、実行時にその系列の最新版へ解決させる (版番号をここに書き写すと新モデルのたびに古くなるので書かない)
- 完了報告の前に、どちらも [CONTRIBUTING.md の「完了の定義」](CONTRIBUTING.md) の「手元で必ず回す範囲」を通す: 毎回 `npm run check:fast`、UI・振る舞いに触れたら関係する E2E の spec、配信・ビルドの設定に触れたら `npm run test:build -w @typedcode/e2e`。E2E の全件は CI に任せる。メインループは、サブエージェントが同じコミットで通した検査を回し直さず、報告の結果を使う
- 目安: **2 ファイル以上 or 数十行超**の編集は委譲する (数行の単発修正は往復のオーバーヘッドが上回る)
- 設計判断・コードレビュー・ADR / AGENTS.md / CLAUDE.md の更新はメインループが担う (委譲しない)

## セッションへのリンク

コミットメッセージと PR 本文に、Claude のセッションへのリンク (`Claude-Session:` 行・`claude.ai/code/session_…`・「project thread」の `claude.ai/code/project/…`) を入れません。エージェントとモデルの署名は残します。`.claude/settings.json` の `attribution.sessionUrl` でも止めていますが、Project のスレッドなど、この設定の一部しか読まれないセッションがあるので、ここにも書いています。

## 権限設定 (`.claude/settings.json`) の保証範囲

リポジトリが配る `.claude/settings.json` は、確認なしで通す読み取りコマンド (allow) と、常に拒否する操作 (deny) の一覧です (#688)。個人の設定 (`settings.local.json` や `~/.claude/`) は書き換えません。ほかに、クラウドのセッションでだけ依存・ブラウザ・ロケールを整える SessionStart フックを置いています (#1119。[docs/agent-environment.md](docs/agent-environment.md)「クラウドのセッションで自動で整うもの」)。`attribution` は、Claude Code が自動で足す行を止める設定です。`commit` と `pr` を空にして `Co-Authored-By: Claude` などを、`sessionUrl` でセッションへのリンクを止めています (共通の核の 11 と 13)。

- **allow に入れるのは、コマンド名だけで読み取りと分かるもの** (`gh pr view`・`gh issue list` など)。`gh api` は入れない。allow の規則はコマンド文字列の接頭辞に一致するので、`-X PATCH`・`-f`・GraphQL の mutation が後ろに付けば、同じ接頭辞のまま書き込みになる (接頭辞では GET に絞れない)。`gh api` の呼び出しと Issue / PR の更新は、そのつどの承認 (通常の許可経路) を通す
- **deny が止めるのは Claude Code 自身のツール呼び出し**。deploy・鍵生成・破壊的な git 操作は、その文字列で始まる Bash コマンドを拒否する。`Read(.env)` などの deny は、Read ツールと、Bash のうち Claude Code がファイル操作と認識するもの (`cat`・リダイレクトなど) を止める。許可されたコマンドの子プロセス (`npm run dev` が起動する vite や wrangler など) が同じファイルを読むことは止めない
- **実際に何ができるかは、この設定だけでは決まらない**。外側の sandbox (子プロセスのファイル・ネットワークの隔離)、GitHub トークンの権限、利用者の承認が別の層としてある。AGENTS.md の規約やこの設定の deny だけで、あらゆる副作用が遮断されるわけではない
