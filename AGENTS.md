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

TypedCode はブラウザベースのコードエディタで、編集操作とキーストロークを SHA-256 ハッシュチェーンに記録し、書いた過程を後から検証できる証明を生成します (著述性は参考情報に留める。[ADR-0020](docs/adr/0020-three-layer-assurance-vocabulary.md)。PoSW は `typing-proof@2` で外し、以前の形式 (legacy 1.2.0) にだけ残る。[ADR-0068](docs/adr/0068-threat-model-and-drop-posw.md))。さらに Cloudflare Workers による ECDSA-P256 署名付きチェックポイントで時刻アンカリングを行います。版の正本は git の `v*` タグと [GitHub Releases](https://github.com/shinyaoguri/typedcode/releases) で、ここには写しません ([ADR-0055](docs/adr/0055-release-channels-and-calendar-versioning.md))。ルートの `package.json` の `version` は `0.0.0` のままで、ビルドは読みません (About の版はビルドに渡したタグ名から決まる。#842)。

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
| verifier | [packages/verifier/AGENTS.md](packages/verifier/AGENTS.md) | proof 1 件と、提出物 (ZIP・JSON・ファイル群) の検証と、記録の再生の入口 (公開 API と公開型) |
| editor | [packages/editor/AGENTS.md](packages/editor/AGENTS.md) | キーストローク記録、エクスポート |
| author | [packages/author/AGENTS.md](packages/author/AGENTS.md) | 作問画面 (`/author`)。教材フォルダの編集・一括検証・`.tcexam` / `.tcclass` の書き出し |
| code-runtime | [packages/code-runtime/AGENTS.md](packages/code-runtime/AGENTS.md) | ブラウザ内のコード実行 (editor と /author が共有する内部ライブラリ) |
| app-ui | [packages/app-ui/AGENTS.md](packages/app-ui/AGENTS.md) | 共有 UI と共通 CSS (editor・/author・検証 Web が共有する内部ライブラリ) |
| verify | [packages/verify/AGENTS.md](packages/verify/AGENTS.md) | 証明検証 UI、Worker ベースの検証 |
| verify-cli | [packages/verify-cli/AGENTS.md](packages/verify-cli/AGENTS.md) | CLI 検証ツール |
| structure-history | [packages/structure-history/AGENTS.md](packages/structure-history/AGENTS.md) | 試作: C の構造の変化 (#1022) |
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

# 検査をまとめて回す。push の前に必ず回すのは check:fast と、変更に応じた E2E (範囲は CONTRIBUTING.md「完了の定義」/ ADR-1040。E2E の全件は CI)
npm run check       # typecheck → lint → lint:workflows → check-deps → test:coverage → scripts/*.test.mjs (PR ゲートのテスト) → build → test:dist (verify-cli) → Workers の --dry-run → e2e → test:build (本番ビルドの e2e)
npm run check:fast  # 上から e2e と test:build を除いたもの (build・test:dist・dry-run は含む)

# 検査の内訳 (lint:docs / lint:changelog / check-deps)・検査ではないもの (mutate / coverage:ratchet / shots / bench:*)・
# リリースの下見 (scripts/release.mjs) は CONTRIBUTING.md「個別のコマンド」
```

## 開発フロー

- ブランチ運用は**タグ式 GitHub Flow** (main 1 本 + `v*` タグ。beta 版 `vYYYY.M.P-beta.N` は、確認したコミットを手で昇格すると beta 環境へ出る (目安は週 1 回)。production へ出るのは beta を昇格した正式版 `vYYYY.M.P` (2 月・8 月のメンテナンス期間中は何回でも) と、期間外に `release/A.B` から出す patch `vA.B.P` だけ。`release/*` は期間外の緊急修正のときだけ、そのサイクルの最後の正式版のタグから切る)。手順は [CONTRIBUTING.md](CONTRIBUTING.md)、根拠は [ADR-0028](docs/adr/0028-tag-based-github-flow.md)・[ADR-0055](docs/adr/0055-release-channels-and-calendar-versioning.md)・[ADR-0065](docs/adr/0065-maintenance-month-releases.md)・[ADR-1528](docs/adr/1528-promote-beta-from-a-confirmed-commit.md)
- **利用者に見える変更は `changelog.d/` に断片を 1 つ足す** (リリースのノートの材料。書き方は [changelog.d/README.md](changelog.d/README.md))
- **作業は git worktree で行う** (メインのチェックアウトのブランチを切り替えない)
- **マージしたら、メインのチェックアウトから `git sweep` を実行して** worktree とローカルブランチを掃除する (使用中・dirty な worktree は自動スキップ。[ADR-0029](docs/adr/0029-merge-cleanup-script.md))
- PR タイトルは CI (`pr-title` job) が Conventional Commits を検査する。落ちたら型を `feat|fix|docs|refactor|test|chore|ci|perf|build` から選び直す
- **editor / author / verify の見た目・動きを変える PR は、本文に before/after の証跡を示す**。CI が PR にコメントする画面なら `自動撮影: <ファイル名>` と名指しし、無い画面は撮影 spec に足すか画像を載せる (リポジトリにコミットしない。手順は [docs/agent-environment.md](docs/agent-environment.md)、手元で撮るのは `npm run shots -w @typedcode/e2e`。根拠は [ADR-0036](docs/adr/0036-visual-evidence-on-prs.md)・[ADR-1390](docs/adr/1390-count-ci-captures-named-in-the-body.md))
- **新しい仕組みは実害を示せるときだけ足す**: 新しいゲート・検査・フック・ラベル・ワークフローは、塞ぐ実害を Issue 番号で示せるときだけ足す (消すときは要らない)。「あると良さそう」なら起票して待たせる

## Issue と着手

Issue の起票から PR の close までの規律の全文 (トリアージ判定の区分と印・作業中に踏んだ問題の行き先・Issue 本文の型・コメントの置き場・ラベル) は [docs/issue-workflow.md](docs/issue-workflow.md) にある。起票・トリアージ・着手・PR の前に、当たる節を読む。根拠は [ADR-0035](docs/adr/0035-triage-gate-for-issues.md)・[ADR-0038](docs/adr/0038-every-pr-closes-an-issue.md)。毎回守る要点は次のとおり。

- **着手できるのは `verify: triaged` の付いた Issue だけ**。印はメンテナが付ける (エージェントが付けてよいのは、自分で起票し受け入れ条件を書いた Issue だけ)。選ぶ前に `node scripts/inflight.mjs` で、触るファイルが重なる作業を避ける。着手したら `status: in progress` を付け、merge か中断で外す
- 着手時に、受け入れ条件を現行コードと突き合わせたプラン (変更点・確認方法) を Issue にコメントする。事実のずれは先に本文を直す。条件を緩める・絞る・差し替えるときは、本文は直さず根拠をコメントして人の判断を待つ
- **PR は必ず Issue を閉じる** (`Closes #N` を PR 本文に書く。CI の `require-issue` が見る)。「Test plan」に受け入れ条件と確かめ方の対応表を置く。段階に分ける作業は、段階ごとに sub-issue を切って閉じる
- 決定・発見・中断時の引き継ぎは、その場で Issue / PR にコメントする。会話や記憶にしかない情報を作らない
- エージェントが新しく書く Issue / PR の本文と長いコメントは、先頭に `**要約**:` と `**人が判断すること**:` を置く

## ドキュメント階層

仕様は [docs/system-spec.md](docs/system-spec.md) (定数・アルゴリズム・用語集)、判断の根拠は [docs/adr/](docs/adr/)、開発の進め方は [CONTRIBUTING.md](CONTRIBUTING.md)、変更履歴は [GitHub Releases](https://github.com/shinyaoguri/typedcode/releases) (材料は [`changelog.d/`](changelog.d/README.md) の断片。[CHANGELOG.md](CHANGELOG.md) は 1.4.0 までの記録) が真実の在処です。コードの触り方は本ファイルと `packages/*/AGENTS.md`、利用者視点の使い方は `packages/*/README.md`、手順ごとに要る道具・認証と個人のプラグイン無しでの回し方は [docs/agent-environment.md](docs/agent-environment.md) にあります。

**`AGENTS.md` は小さく保つ** (#687): Codex は root から起動ディレクトリまでの `AGENTS.md` を結合し、既定では合計 32 KiB で読み込みを止める。`packages/*/AGENTS.md` に置くのは、責務と境界・不変条件・罠の見出し・読む入口まで。理由・経緯・手順・表・一覧は `packages/*/docs/` に書き、`AGENTS.md` には見出しを 1 行だけ足す。このファイルにも、毎回は要らない詳細を足さない (置き場は `CONTRIBUTING.md` か `docs/`)。root と各 `packages/*/AGENTS.md` の合計は、`npm run lint` (`scripts/check-agents-size.mjs`) が検査する (#1279)。

## 環境設定

初回セットアップ (`.env` / `.dev.vars` の作成、Turnstile と署名鍵の用意) の手順は [docs/setup.md](docs/setup.md)、各変数の意味と不変条件は [packages/workers/AGENTS.md](packages/workers/AGENTS.md) を参照。**秘密情報を AGENTS.md や docs に書き写さないこと** (置き場は gitignore 済みの `.env` / `.dev.vars` のみ)。

## i18n

対応ロケール: `ja` (日本語), `en` (English)
検出順序: localStorage → ブラウザ言語 → 既定 (`ja`)

翻訳ファイル: `packages/{editor,author,verify}/src/i18n/translations/{ja,en}.ts`
型: `packages/{editor,author,verify}/src/i18n/types.ts` (新キー追加時は型も同時更新)
