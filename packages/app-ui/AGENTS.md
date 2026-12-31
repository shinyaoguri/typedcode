# packages/app-ui — AGENTS.md

`@typedcode/app-ui` は **editor・`/author`・検証 Web が共有する、画面まわりの内部ライブラリ** (private。配布しない。#928 / ADR-0052)。アプリのビルドに取り込まれる。

## 責務と境界

- **持つ**: `showModal` (`src/modal.ts`)、ダイアログの a11y (`src/dialogA11y.ts` = `attachDialogA11y` / `showStaticDialog`)、問題文の markdown 描画 (`src/markdown.ts` = marked + DOMPurify)、Monaco の worker 設定 (`src/monacoConfig.ts`) と配色 (`src/monacoThemes.ts`。#1301 / #1432)、外から Monaco への文字列のドロップ (`src/externalTextDrop.ts` = `attachExternalTextDrop`。付ける側は `dropIntoEditor` を切る。#1167)、ファイルのツリー (`src/fileTree.ts` = `FileTree`。#1394)、ファイル名で開く一覧 (`src/quickOpen.ts` = `QuickOpen`。#1636)、サイドバーの幅を変える境目 (`src/paneSash.ts` = `PaneSash`。#1608)、右クリックのメニュー (`src/contextMenu.ts` = `showContextMenu`。#1508)、ボタンで開くメニュー (`src/dropdownMenu.ts` = `DropdownMenu`。3 つのアプリの設定メニュー。#1551)、Monaco の検索・置換の窓と、コードに重なって出る部品の DOM の見分け (`src/findWidget.ts`。editor の記録の範囲と共有する。#1217 / #1244)、beta のビルドの印 (`src/betaNotice.ts`。beta かの判定と置き場所はアプリが持つ。#1103)、About の骨組み (`src/aboutDialog.ts`) とタブのドラッグでの並べ替え (`src/tabDragReorder.ts`。#1339)、3 つのアプリの色の正本 (`styles/variables/_colors.css`。#1432) と、editor と `/author` が同じ枠を使うための CSS 部品 (`styles/`。`layout/_titlebar`・`layout/_main`・`components/_scrollbar`・`_controls`・`_dialog`・`_about`・`_strip`・`_activitybar`・`_statusbar`・`_tabs`・`_markdown`・`_problem-panel`・`_external-text-drop`・`_beta-notice`・`_file-tree`・`_sash`・`_context-menu`)、アイコンの CSS (`styles/icons/_codicons.css`。CDN からは読まない) と、共有部品が出すアイコン (`src/icons.ts`。#1446)、配信物に入る外部のソフトウェアのライセンスの一覧を作る Vite の補助 (`vite.ts`。アプリは相対パスで読む。#1415)
- **持たない**: カウントダウン・ロック画面 (editor の `ui/components/Modal.ts`)、翻訳 (呼び出し側が文言を渡す)、アプリ固有の画面と状態。`@typedcode/editor` / `@typedcode/author` / `@typedcode/verify` は import しない

## 入口 (package.json の `exports`)

`./markdown`・`./dialog-a11y`・`./modal`・`./monaco-config`・`./monaco-themes`・`./external-text-drop`・`./find-widget`・`./beta-notice`・`./about-dialog`・`./tab-drag-reorder`・`./file-tree`・`./quick-open`・`./pane-sash`・`./context-menu`・`./dropdown-menu`・`./icons`・`./third-party-licenses-path`・`./styles/*` (CSS はアプリの CSS から `@import "@typedcode/app-ui/styles/components/_tabs.css"` の形で読む。順序はアプリの CSS が決める)。検証 Web が使うのは `./beta-notice`・`./dialog-a11y`・`./modal`・`./about-dialog`・`./tab-drag-reorder`・`./dropdown-menu`・`./quick-open`・`./icons`・`./third-party-licenses-path` と、CSS のアイコン・`variables/_colors.css`・`components/_scrollbar.css`・`_controls.css`・`_dialog.css`・`_about.css`・`_strip.css`・`_pane.css`・`_tabs.css`・`_activitybar.css`・`_statusbar.css`・`_quick-open.css`・`layout/_titlebar.css` だけで、Monaco と markdown の入口は使わない (成果物に入らないことを `production-build.spec.ts` が見る)。

## 触る前に読む

| 触るもの | 先に読む |
|---|---|
| 色・枠・寸法、画面に足す部品 (3 つのアプリとも。VS Code の標準テーマにそろえる) | [docs/workbench-look.md](docs/workbench-look.md) |

## 重要な不変条件

1. **ダイアログは `dialogA11y.ts` の `attachDialogA11y` を使う (#305)**: 閉じる経路を 1 つの冪等な close に集約し、その中で `close()` を呼ぶ。詳しくは [editor の罠](../editor/docs/pitfalls/recording-ui-build.md)
2. **問題文は `renderMarkdown` を通して描画する**: 受験時 (ProblemPanel) と出題プレビュー (`/author`) が同じレンダラを使い、DOMPurify で sanitize してから挿入する (ADR-0012)
3. **CSS の `@import` の順序を変えない**: editor の `main.css` と `/author` の `author.css` は、これらの部品を決まった順で読む。カスケードの順序が変わると見た目が変わる
4. **ライセンスの一覧は手で写さない (#1415)**: npm の分はビルドがバンドルから割り出す。ライセンス文の無いパッケージでビルドが止まったら、検査を緩めずに上流の文を出所付きで足す。1 ファイルに他のパッケージを束ねた依存は、割り出せないので `src/thirdPartyLicenses.ts` の `EMBEDDED_PACKAGES` に書く
5. **`showModal` の `data-dialog` / `data-action` は状態契約**: E2E が読む ([editor の docs/state-contract.md](../editor/docs/state-contract.md))
6. **同じ役の部品の見た目は、アプリの CSS に書き直さない** (#1550): 共通の側に 1 つだけ置く。左端のバーの写しは、検証 Web だけがずれる原因だった (#1551)
7. **Codicons の名前は `codicon codicon-save` のように完全な文字列で書く** (#1446): 組み立てた名前は、実物にあるかの検査 (`codicons.test.ts`) に掛からず、画面で空白になる。大きさは `--codicon-size` で変える

## テスト

ユニットテストは `src/__tests__/` (vitest。DOM が要るファイルは `// @vitest-environment happy-dom`)。書き方は [packages/shared/AGENTS.md](../shared/AGENTS.md) の「テスト規約」。見た目と a11y は `packages/e2e` が担う。**happy-dom (21) では DOMPurify が実ブラウザと同じには sanitize しない** (見出しのタグを落とし、`onerror` を残す) ので、`renderMarkdown` が危険な属性を除くことは happy-dom のユニットテストでは確かめられない。実ブラウザの E2E で見る (#1082。`author-workspace.spec.ts`)。カバレッジの床は `vitest.config.ts` の `coverage.thresholds` ([ADR-0039](../../docs/adr/0039-raise-coverage-floors-in-dedicated-prs.md))。
