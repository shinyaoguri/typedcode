# AGENTS.md

このファイルは、本リポジトリで作業する AI エージェント (Claude Code・Codex など) と人間に共通する規約の正本です (#351)。詳細はサブシステムの `AGENTS.md` と `docs/` に委譲しています。Claude Code は `CLAUDE.md` の `@AGENTS.md` からこのファイルを読み込みます。特定のエージェントにしか効かない設定 (Claude Code のサブエージェントなど) は、そのエージェント用のファイル (`CLAUDE.md`・`.claude/`) に置きます。

<!-- repo-core:begin sha256=db4c0334333a 生成物。直すのは shinyaoguri/claude-plugins の plugins/repo-standards/core/core.md -->
## 共通の核

shinyaoguri のリポジトリに共通する最低限の規約。**食い違うときは、この節の外に書いたリポ固有の規約が優先する。**

1. 変更は Issue から始め、PR 本文の `Closes #N` で閉じる (コミット側に書くと squash で消える)。閉じる Issue が無い例外には `no-issue` ラベルを付ける。CI が紐づけを見ていないリポでは任意
2. main へは PR と CI を通してだけ入れる。直接 push・force push・検査の迂回をしない
3. ブランチは `<type>/<短い説明>`。PR タイトルとコミットは Conventional Commits (`<type>(<scope>): <要約>`。type は feat / fix / docs / refactor / test / chore / ci / perf / build)。squash merge なので、PR タイトルがそのまま履歴になる
4. 1 PR は 1 つの説明で筋が通る範囲にする。途中で見つけた問題は、根本原因が同じなら同じ PR で直し、違えば起票する
5. 着手したら Issue に `status: in progress` を付け、merge か中断で外す
6. プラン・経過・決定は、会話や記憶ではなく Issue / PR に残す。PR 本文には目的・変更点・確認方法を書く
7. 恒久的な設計判断は ADR に書く。置き場は既にある所 (無ければ `docs/decisions/`)、新しい番号はその決定を扱う Issue の番号にする
8. バグ修正は、失敗する再現テストを先に書く
9. 新しいゲート・フック・ラベル・ワークフローは、塞ぐ実害を Issue で示せるときだけ足す
10. 秘密情報・個人情報・実データを、コミットにも投稿にも載せない
11. エージェントの投稿と、新しく作る Issue / PR の本文には、末尾にエージェント名とモデルの署名を付ける
12. PR 本文が揃い、必須チェックがあるリポでは、指示を待たず `gh pr merge --auto --squash` を掛けてよい。人の判断を待つ PR は Draft にして、理由を先頭に書く
<!-- repo-core:end -->

## プロジェクト概要

TypedCode はブラウザベースのコードエディタで、すべてのキーストロークを SHA-256 ハッシュチェーンと Proof of Sequential Work (PoSW) に記録し、改ざん耐性のあるタイピング証明を生成します。さらに Cloudflare Workers による ECDSA-P256 署名付きチェックポイントで時刻アンカリングを行います。版の正本は git の `v*` タグと [GitHub Releases](https://github.com/shinyaoguri/typedcode/releases) で、ここには写しません ([ADR-0055](docs/adr/0055-release-channels-and-calendar-versioning.md))。ルートの `package.json` の `version` は `0.0.0` のままで、ビルドは読みません (About の版はビルドに渡したタグ名から決まる。#842)。

**Tech Stack**: TypeScript 7, Vite 8 (rolldown), Monaco Editor, Wasmer SDK, Chart.js, Cloudflare Workers
**Node.js**: ≥24

## パッケージ構成

```
packages/
├── shared/     # コアライブラリ: TypingProof, Fingerprint, 検証, 型定義
├── verifier/   # 内部ライブラリ: proof と提出物の検証の入口 (公開 API と公開型。公式 Web・CLI が通る)
├── editor/     # Monaco ベースのエディタ
├── author/     # /author 作問画面 (教材フォルダの編集・検証・配布物の書き出し)
├── code-runtime/ # 内部ライブラリ: コード実行 (実行器・ターミナル・実行コントローラ)
├── app-ui/     # 内部ライブラリ: 共有 UI (showModal・dialogA11y・markdown・MonacoConfig・共通 CSS)
├── verify/     # 証明検証用 Web アプリ
├── verify-cli/ # CLI 検証ツール (Node.js ≥24)
├── workers/    # Cloudflare Workers (Turnstile + 署名チェックポイント)
└── e2e/        # Playwright E2E (編集→export→verify-cli round-trip、CI deploy ゲート)
```

サブシステムを触る場合は **必ず該当パッケージの `AGENTS.md`** を読むこと。各パッケージの責務 / 境界 / 不変条件 / 罠が記述されています。詳細を `packages/<名>/docs/` に分けたパッケージでは、`AGENTS.md` の「触る前に読む」が指す文書も、当たる場面で読むこと。

| パッケージ | AGENTS.md | 主な責務 |
|---|---|---|
| shared | [packages/shared/AGENTS.md](packages/shared/AGENTS.md) | 暗号証明エンジン、型定義の単一ソース |
| verifier | [packages/verifier/AGENTS.md](packages/verifier/AGENTS.md) | proof 1 件と、提出物 (ZIP・JSON・ファイル群) の検証の入口 (公開 API と公開型) |
| editor | [packages/editor/AGENTS.md](packages/editor/AGENTS.md) | キーストローク記録、エクスポート |
| author | [packages/author/AGENTS.md](packages/author/AGENTS.md) | 作問画面 (`/author`)。教材フォルダの編集・一括検証・`.tcexam` / `.tcclass` の書き出し |
| code-runtime | [packages/code-runtime/AGENTS.md](packages/code-runtime/AGENTS.md) | ブラウザ内のコード実行 (editor と /author が共有する内部ライブラリ) |
| app-ui | [packages/app-ui/AGENTS.md](packages/app-ui/AGENTS.md) | 共有 UI と共通 CSS (editor と /author が共有する内部ライブラリ) |
| verify | [packages/verify/AGENTS.md](packages/verify/AGENTS.md) | 証明検証 UI、Worker ベースの検証 |
| verify-cli | [packages/verify-cli/AGENTS.md](packages/verify-cli/AGENTS.md) | CLI 検証ツール |
| workers | [packages/workers/AGENTS.md](packages/workers/AGENTS.md) | Turnstile + 署名チェックポイントの API |
| e2e | [packages/e2e/AGENTS.md](packages/e2e/AGENTS.md) | ブラウザ E2E (実エディタ → 証明 export → verify-cli 検証) |

## ビルド・開発コマンド

```bash
# 依存関係のインストール
npm install

# 開発 (全パッケージ同時。ポートは自動割当 = ADR-0030:
# 既定 editor 5173 / verify 5174 / author 5175 / workers 8787、使用中ならセットごと +10 へ。
# 実際の URL は起動バナーに表示され、/verify と /author のリダイレクト先 / VITE_API_URL も自動追従)
npm run dev

# 開発 (個別。こちらは従来どおりの固定ポート 5173 / 5174 / 5175 / 8787)
npm run dev:editor / dev:verify / dev:author / dev:workers

# ビルド (全パッケージ。個別は build:editor / build:verify / build:author / build:verify-cli)
npm run build

# Lint / Format (Biome, #157。CI の check job も同じコマンド)
npm run lint        # biome ci . + lint:docs + lint:changelog (チェックのみ。CI の check job も同じコマンド)
npm run lint:fix    # biome check --write . (安全な自動修正 + format)
npm run lint:workflows  # .github/workflows を actionlint + shellcheck で検査 (版と sha256 を固定して .cache/ に落とす。#351)

# ユニットテスト (カバレッジ付き。test:coverage を持つ全パッケージ。CI の test job も同じコマンド)
npm run test:coverage                       # = npm run test:coverage --workspaces --if-present
npm run test:run -w @typedcode/shared       # 個別実行 (カバレッジ無し。test:coverage も同様に -w で)

# E2E (Playwright。workers + editor の dev サーバを自動起動して round-trip 検証)
npm run test -w @typedcode/e2e
# 注: CI は「ユニット (test job) + e2e (e2e job)」を全 deploy のゲートにしている

# 手元で CI と同じ検査を 1 コマンドで (完了の定義 = CONTRIBUTING.md / ADR-0034)
npm run check       # typecheck → lint → lint:workflows → check-deps → test:coverage → scripts/*.test.mjs (PR ゲートのテスト) → build → test:dist (verify-cli) → Workers の --dry-run → e2e → test:build (本番ビルドの e2e)
npm run check:fast  # 上から e2e と test:build を除いたもの (build・test:dist・dry-run は含む)

# 検査の内訳 (lint:docs / lint:changelog / check-deps)・検査ではないもの (mutate / coverage:ratchet / shots / bench:*)・
# リリースの下見 (scripts/release.mjs) は CONTRIBUTING.md「個別のコマンド」
```

## 開発フロー

- ブランチ運用は**タグ式 GitHub Flow** (main 1 本 + `v*` タグ。beta 版 `vYYYY.M.P-beta.N` は日次で自動で beta 環境へ出る。production へ出るのは beta を昇格した正式版 `vYYYY.M.P` (2 月・8 月のメンテナンス期間中は何回でも) と、期間外に `release/A.B` から出す patch `vA.B.P` だけ。`release/*` は期間外の緊急修正のときだけ、そのサイクルの最後の正式版のタグから切る)。手順は [CONTRIBUTING.md](CONTRIBUTING.md)、根拠は [ADR-0028](docs/adr/0028-tag-based-github-flow.md)・[ADR-0055](docs/adr/0055-release-channels-and-calendar-versioning.md)・[ADR-0065](docs/adr/0065-maintenance-month-releases.md)
- **利用者に見える変更は `changelog.d/` に断片を 1 つ足す** (リリースのノートの材料。書き方は [changelog.d/README.md](changelog.d/README.md))
- **作業は git worktree で行う** (メインのチェックアウトのブランチを切り替えない)
- **マージしたら、メインのチェックアウトから `git sweep` を実行して** worktree とローカルブランチを掃除する (使用中・dirty な worktree は自動スキップ。[ADR-0029](docs/adr/0029-merge-cleanup-script.md))
- PR タイトルは CI (`pr-title` job) が Conventional Commits を検査する。落ちたら型を `feat|fix|docs|refactor|test|chore|ci|perf|build` から選び直す
- **editor / author / verify の見た目・動きを変える PR は、本文に before/after の画像を載せる**。動きはアニメーション WebP (GIF にしない)。画像はリポジトリにコミットせず Gyazo へ上げて URL を貼る (手順は [docs/agent-environment.md](docs/agent-environment.md)、手元で撮るのは `npm run shots -w @typedcode/e2e`。根拠は [ADR-0036](docs/adr/0036-visual-evidence-on-prs.md))
- **新しい仕組みは実害を示せるときだけ足す**: 新しいゲート・検査・フック・ラベル・ワークフローは、塞ぐ実害を Issue 番号で示せるときだけ足す (消すときは要らない)。「あると良さそう」なら起票して待たせる

## Issue と着手

Issue の起票から PR の close までの規律はこの節で完結する。判断の根拠は [ADR-0035](docs/adr/0035-triage-gate-for-issues.md)。

### 進め方

1. 変更は Issue の起票から始める。起票は雑でよい。未トリアージの Issue を調べて受け入れ条件を本文に書くところまでは、着手を待たずにしてよい (`verify: triaged` は付けない。判定の区分と印は下の「トリアージ判定」)
2. **着手できるのは `verify: triaged` の付いた Issue だけ**。このラベルはメンテナが付ける。エージェントが付けてよいのは、自分で起票し受け入れ条件を書いた Issue だけ。triaged の中は `severity:critical` → `high` → `medium` → `low` の順に選ぶ (無印は最後)。選ぶ前に `node scripts/inflight.mjs` で open な PR が触っているファイルと着手中の Issue を出し、触るファイルが重なる Issue は後回しにする (`--paths <パス>...` で絞れる。#1120)。着手したら `status: in progress` を付け、merge か中断で外す
3. 着手時に、Issue 本文と全コメントを読み、各受け入れ条件を現行コードと突き合わせて「まだ有効 / 既に満たされている / 差し替えが要る」をプランに書く。事実のずれ (行番号・綴り・数) は先に本文を直す。条件を緩める・絞る・差し替えるときは、本文は直さず根拠をコメントして人の判断を待つ
4. プラン (変更点・確認方法) を Issue にコメントする。PR を出した後に変わったら、差分を PR にコメントする
5. PR 本文の「Test plan」に、閉じる Issue ごとに受け入れ条件と確かめ方の対応表を置く (形は [PR テンプレート](.github/pull_request_template.md))。`Closes #N` は PR 本文に書く
6. **PR は必ず Issue を閉じる**。閉じる Issue が無い PR は CI の `require-issue` が落とす。見るのは本文の文字列ではなく、GitHub が実際に作った紐づけ (`Closes #N` が効いているか) なので、コードスパン・引用の中に書いた `Closes` は数えない。段階に分けて進める作業は、親を `Refs` で開いたままにせず、段階ごとに sub-issue を切ってそれを閉じる。受け入れ条件を持たない PR (依存の手動更新など) だけ、ラベル `no-issue` を付けて通す ([ADR-0038](docs/adr/0038-every-pr-closes-an-issue.md))。`release/A.B` 宛ての backport の PR も、`Closes #N` が既定ブランチ宛ての PR にしか効かないので、本文に元の fix の PR を書いて `no-issue` で通す (Issue は元の PR が閉じる。手順は CONTRIBUTING.md「本番緊急修正」)

移行: ゲートを入れた時点 (#377) で既に `status: in progress` の Issue は、印が無くても続けてよい。

### トリアージ判定

未トリアージの Issue を調べたら、コメントの先頭に `**トリアージ判定**: <区分>` を書き、区分ごとの印を付ける (#334)。メンテナは決めたら `status: needs decision` を外し、`verify: triaged` を付けるか閉じる。triaged の後で人の選択が要るようになった Issue (直し方の選択、満たせない条件の扱いなど) にも `status: needs decision` を付けて待つ。

| 区分 | 意味 | 印 |
|---|---|---|
| 着手可 | 受け入れ条件が現行コードで有効 | なし (メンテナが `verify: triaged` を付ける) |
| 方針の判断待ち | 受け入れ条件を確定するのに仕様や方針の選択が要る | `status: needs decision` |
| 条件の差し替え待ち | 受け入れ条件の絞り込み・差し替えを提案した (本文は直さない) | `status: needs decision` |
| close 候補 | 既に満たされている、または不要になった | `status: needs decision` |

### 作業中に踏んだ問題

起票の時点で行き先まで決める。「共通の核」の 4 を、このリポの行き先まで決めたもの。

| 踏んだもの | 行き先 |
|---|---|
| その PR の説明で筋が通る (同じ根の兄弟は常にここ) | 起票して、その PR で閉じる (既定) |
| 根が違い、受け入れ条件は書ける | 起票し、受け入れ条件を本文に書いて `verify: triaged` まで付ける |
| 受け入れ条件を書けない (仕様や方針の選択が要る) | `status: needs decision` を付けて置き、メンテナの判断を待つ |

### Issue 本文に書くこと

[Issue テンプレート](.github/ISSUE_TEMPLATE/) がこの型を強制する。

- **目的**: なぜやるのか。関連する ADR / [docs/system-spec.md](docs/system-spec.md) / 既存 Issue と対応付ける
- **内容**: 何をつくるか。実装方針が決まっている場合はその理由も
- **受け入れ条件**: いまのコードで確かめられる言い方で書く (「〜が改善されている」ではなく「〜を打つと〜になる」「〜という検査がある」)。入力・操作と、現在の結果・期待する結果の具体例を 1 つ以上置く。自動テストか手動確認かの別も書く
- **関連情報**: 該当ファイル・docs・ADR・依存 Issue へのリンク。前提知識のポインタを惜しまない
- **スコープ外**: やらないことを明示し、スコープの膨張を防ぐ

### コメントの置き場

- 置き場は、PR ができるまでは Issue、できてからは PR。受け入れ条件が動く話は Issue、恒久的な設計判断は ADR
- close の根拠は閉じた PR の対応表なので、Issue に完了報告は書かない。受け入れ条件の一部だけを片付ける PR は、その部分を sub-issue に切り出して閉じる。残りは親の受け入れ条件として残す (親を `Refs` で開けたまま、残作業をコメントに散らさない)
- **引き継ぎの真実は GitHub に置く**: 重要な決定・発見 (試して駄目だったアプローチ、既存コードの罠) はその場でコメントに記録する。中断時は「完了・残作業・注意点・次の一歩」の引き継ぎコメントを残す。セッションメモリ・チャット履歴は効率化のために使ってよいが、**そこにしかない情報を作らない**
- **人が読み止められる本文にする**: エージェントが新しく書く Issue / PR の本文と長いコメント (目安 1,000 字超) は、先頭に 3 行以内の `**要約**:` と `**人が判断すること**:` (無ければ「なし」) を置き、詳細はその後に続けるか `<details>` に畳む (PR テンプレートの先頭と同じ形)

### ラベル

- **状態ラベル**: `status: in progress` (着手中。並行セッションの重複を避ける) / `verify: triaged` (受け入れ条件が固まり、着手してよい) / `status: needs decision` (調べたが人の選択が要る。付ける場面は「トリアージ判定」)。`status: in progress` が付いたまま、参照する open PR も人の手も 3 日を超えて無い open Issue は、毎日の [claim-stall.yml](.github/workflows/claim-stall.yml) が赤くして名乗る (印は外さない。#469)。名乗られたら、閉じる / 印を外して残作業をコメントする / プランを更新して人の手を残す、のどれかをする
- **種類ラベル** (Issue / PR に一つ): `bug` / `enhancement` / `documentation` など。Issue テンプレートが自動で付けるものはそのまま使う。`security` は種類ラベルと併用する (例: `bug` + `security`)
- **パッケージラベル** (`pkg:shared` / `pkg:editor` / `pkg:author` / `pkg:verify` / `pkg:workers` / `pkg:e2e` / `pkg:repo`): PR には変更ファイルから labeler が自動で付ける ([.github/labeler.yml](.github/labeler.yml))。Issue には着手対象が明らかな場合に手で付ける
- `severity:*` はレビュー・トリアージ時の重要度の明示に使い、優先度もこれで表す (タイトルに `[P1]` などを書かない)

## ドキュメント階層

仕様は [docs/system-spec.md](docs/system-spec.md) (定数・アルゴリズム・用語集)、判断の根拠は [docs/adr/](docs/adr/)、開発の進め方は [CONTRIBUTING.md](CONTRIBUTING.md)、変更履歴は [GitHub Releases](https://github.com/shinyaoguri/typedcode/releases) (材料は [`changelog.d/`](changelog.d/README.md) の断片。[CHANGELOG.md](CHANGELOG.md) は 1.4.0 までの記録) が真実の在処です。コードの触り方は本ファイルと `packages/*/AGENTS.md`、利用者視点の使い方は `packages/*/README.md`、手順ごとに要る道具・認証と個人のプラグイン無しでの回し方は [docs/agent-environment.md](docs/agent-environment.md) にあります。

**`AGENTS.md` は小さく保つ** (#687): Codex は root から起動ディレクトリまでの `AGENTS.md` を結合し、既定では合計 32 KiB で読み込みを止める。`packages/*/AGENTS.md` に置くのは、責務と境界・不変条件・罠の見出し・読む入口まで。理由・経緯・手順・表・一覧は `packages/*/docs/` に書き、`AGENTS.md` には見出しを 1 行だけ足す。このファイルにも、毎回は要らない詳細を足さない (置き場は `CONTRIBUTING.md` か `docs/`)。

## 環境設定

初回セットアップ (`.env` / `.dev.vars` の作成、Turnstile と署名鍵の用意) の手順は [docs/setup.md](docs/setup.md)、各変数の意味と不変条件は [packages/workers/AGENTS.md](packages/workers/AGENTS.md) を参照。**秘密情報を AGENTS.md や docs に書き写さないこと** (置き場は gitignore 済みの `.env` / `.dev.vars` のみ)。

## i18n

対応ロケール: `ja` (日本語), `en` (English)
検出順序: localStorage → ブラウザ言語 → 既定 (`ja`)

翻訳ファイル: `packages/{editor,author,verify}/src/i18n/translations/{ja,en}.ts`
型: `packages/{editor,author,verify}/src/i18n/types.ts` (新キー追加時は型も同時更新)
