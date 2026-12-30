# packages/author — AGENTS.md

`@typedcode/author` は **教材フォルダの問題を編集・検証し、配布物 (`.tcexam` / `.tcclass`) を書き出す作問画面 (`/author`)** (private。ADR-0051 / ADR-0052、#807)。もとは editor の `authoring/`。

このファイルには、毎回読む責務・不変条件・罠の見出しだけを置く。理由・例外・表は [docs/](docs/) にあるので、当たる文書をコードを触る前に読む (置き場の規則は root の [AGENTS.md](../../AGENTS.md)「ドキュメント階層」)。

## 責務と境界

- **持つ**: 教材フォルダ (File System Access API) の読み書き・競合検出 (`workspace/`)、問題・試験定義・ケースの編集 UI (`ui/`・`AuthorPage.ts`)、問題の一括検証 (`verification/`。進行とターミナルの実行との排他は `verificationRun.ts`、問題ごとの結果と指摘は `workspaceChecks.ts`・`problemFindings.ts`)、配布物の組み立て (`distribution.ts`・`examPackageAuthoring.ts`・`classPackageAuthoring.ts`)、書き出す試験パッケージの形式の選択 (`config/packageSpec.ts`)、`.seb` の読み取り・Config Key の計算・設定の警告 (`seb/`)、`/author` 用の翻訳 (`i18n/`)
- **持たない**: 暗号・配布物の形式 (`@typedcode/shared`)、コード実行 (`@typedcode/code-runtime`)、共有 UI 部品 (`@typedcode/app-ui`)、記録・proof (editor。作問画面は proof を記録しない)
- **`@typedcode/editor` / `@typedcode/verify` の `src` は import しない** (相対パスでも)。`grep -rnE "(\.\./)+(editor|author|verify)/src" packages/{editor,author,verify}/src` が 0 件のまま保つ (ADR-0052)。editor 側からも author を import しない

## 触る前に読む

| 触るもの | 先に読む |
|---|---|
| 教材フォルダ・文書・コピー・ケースフォーム・表示の登録 (`workspace/`・`ui/`) | [docs/pitfalls/authoring.md](docs/pitfalls/authoring.md) |
| `data-*` 属性・dev フックと、それを読む E2E | [docs/state-contract.md](docs/state-contract.md) |
| 実行・ターミナル・Vite の実行系の設定 | [packages/code-runtime/AGENTS.md](../code-runtime/AGENTS.md) |
| 色・枠・寸法 | [packages/app-ui/docs/workbench-look.md](../app-ui/docs/workbench-look.md) |
| `showModal`・`dialogA11y`・markdown・共通 CSS | [packages/app-ui/AGENTS.md](../app-ui/AGENTS.md) |

## 重要な不変条件

1. **署名鍵・監督コードを教材フォルダ・IndexedDB・localStorage に書かない** (ADR-0051 D7)。配布のビューの入力欄 (`ui/ExportSecrets.ts`) にだけ置く
2. **IndexedDB の DB 名 (`typedcode-author-workspace`) と localStorage のキー (表示言語・テーマ) を変えない**。#858 で author は自分の origin に移ったが、分割より前の正式版の patch (`release/A.B`) は今も editor の origin に author を重ねて配る (ADR-0052 §2)。editor の「このモードをリセット」はセッション DB (`typedcode-session*`) だけを消し、作問画面の記憶を消さない。この約束は author 側 (`folderAccess.test.ts`) と editor 側 (`StorageClearHelper.test.ts`) の両方のテストが見張る
3. **dev フック `__tcTestAuthorWorkspace` は `main.ts` の `import.meta.env.DEV` ガードの中だけで読み込む**: 本番ビルドに残さない (`production-build.spec.ts` が見る)
4. **翻訳は editor から写した author の分だけを `i18n/` に持つ**: キーを足したら `translations/{ja,en}.ts` と `types.ts` を同時に直す。ja / en のキーの一致と、コードが読むキーの存在は `i18n/__tests__/translationKeys.test.ts` が見張る
5. **`workspace/settleOnCommit.ts` は editor の `services/IndexedDBHelper.ts` の複製**: author は editor を import しないので写した。どちらかを直したら両方直す
6. **試験パッケージの形式 (`legacy` の `.tcexam` / `exam-package@2`) の既定は `exam-package@2` (#1402)。legacy への上書きは `config/packageSpec.ts` の `import.meta.env.DEV` ガードの中だけ** (editor の `?tcProofSpec=` / localStorage `typedcode.dev.proofSpec` と同じ名前。本番ビルドに残さない。`production-build.spec.ts` が見る。#936)。既定の editor は legacy の `.tcexam` を開かない (#916 の決定 3) ので、本番で legacy を書く経路を作らない。入力の条件 (#1321) は legacy が持てないので、選択肢もその形式のときだけ出す (`CAN_SET_INPUT_CONDITIONS`)。新仕様は公開鍵を同梱しないので `embedPublicKey` の選択肢を出さず、legacy の経路と出力 (dev の上書きでだけ通る) は変えない

## 状態契約 (data-* 属性)

E2E (`packages/e2e`) は `/author` の状態を、翻訳テキストや CSS クラスではなく [docs/state-contract.md](docs/state-contract.md) の **data-\* 属性** と dev フック `__tcTestAuthorWorkspace` で読む。**この契約を変えるときは、`packages/e2e` の `author-*.spec.ts` と同じ PR で変える**。

## よくある罠

見出しだけを並べる。本文は [docs/pitfalls/authoring.md](docs/pitfalls/authoring.md) の同じ見出し。

- 教材フォルダのハンドルはセッション DB と別の IndexedDB に置く (#795 / ADR-0051)
- 教材フォルダの定義ファイルは `workspace/definitions.ts` を通して書く (#794 / ADR-0051)
- 作問画面の状態は `AuthorWorkspace` に置き、開いている文書のファイルを裏で読み直さない (#796 / ADR-0051)
- ファイルとフォルダの改名・移動・複製・削除は `workspace/fileOperations.ts` を通す (#1508 / #1509)
- エクスプローラーは、どのファイルも必ずどこかに 1 度は出す (#1509)
- 教材フォルダのファイルを文字として開くのは、UTF-8 のときだけ (#1509)
- 新しく付ける名前は `workspace/paths.ts` の `nameRejection` で確かめる (#1511)
- キーの割り当ては `ui/shortcuts.ts` の表に足し、Mac の Ctrl は取らない (#1512)
- 検索が読んだ内容を「読み込んだ」と数えない (#1512)
- ファイルの種類ごとの表示は `ui/documentViews.ts` に登録する (#797)
- 試験の条件は試験定義のファイルが持ち、書き出せない理由は書き出しと同じ判定から作る (#1445 / ADR-1445)
- SEB の指定は `.seb` への参照だけを持ち、Config Key を試験定義に書かない (#1605 / ADR-1605)
- 問題のコピーは保存済みの内容から作り、コピー先を覚えない (#800 / ADR-0051)
- ケースファイルのフォームは、利用者が触った欄だけを文書に書く (#798)
- 本番は自分の Pages プロジェクト・自分の origin で配り、配信ヘッダは `config/deliveryHeaders.ts` から作る (#858)
- Monaco の標準のドロップ (`dropIntoEditor`) を有効に戻さない (#1167)
- 解答例の確認の記録は画面の状態だけに置き、「古い」は確かめたときの内容と今の内容の比較で決める (#1444)
- 教材ファイルはバイト列のまま扱い、配布物と同じ規則で、書き出し・検証・実行の 3 つで同じに断る (#1256 / ADR-0715)

## 開発・配信

- dev: `npm run dev:author` (既定 5175。`npm run dev` はセットで起こし、使用中ならセットごと +10。editor の dev サーバの `/author` はここへ 302)。本番ビルドは `npm run build:author` で、`packages/author/dist` をそのまま author 用の Pages プロジェクトへ送る (production は `https://author.typedcode.dev`。editor の origin の `/author`・`/author.html` は 302 で転送。#858 / [ADR-0052](../../docs/adr/0052-independent-app-packages-and-deployments.md))。配信ヘッダ (COOP / COEP / CSP) は `src/config/deliveryHeaders.ts` が正本 (editor の CSP は掛からない)
- `vite.config.ts` は実行系の設定を `../code-runtime/vite.ts` から相対パスで読む。editor をビルドしなくても `npm run typecheck|test:run|build -w @typedcode/author` が通る

## テスト

ユニットテストは `src/**/__tests__/` (vitest。DOM が要るファイルは `// @vitest-environment happy-dom`)。書き方は [packages/shared/AGENTS.md](../shared/AGENTS.md) の「テスト規約」。画面の振る舞いは `packages/e2e` の `author-*.spec.ts`。カバレッジの床は `vitest.config.ts` の `coverage.thresholds` ([ADR-0039](../../docs/adr/0039-raise-coverage-floors-in-dedicated-prs.md))。
