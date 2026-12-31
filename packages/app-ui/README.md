# @typedcode/app-ui

editor・`/author`・検証 Web (verify) が共有する、画面まわりの内部ライブラリ (private。npm へは公開しない)。

入口は `package.json` の `exports` で部品ごとに分かれていて、アプリは使う部品だけを取り込む。検証 Web が使うのは画面部品 (`./beta-notice`・`./dialog-a11y`・`./about-dialog`・`./tab-drag-reorder`・`./quick-open`・`./icons`) と、アイコン・色・ステータスバーの CSS だけで、Monaco と markdown の描画は取り込まない (e2e の `production-build.spec.ts` が dist で確かめる)。

## 構成

| 場所 | 役割 |
|---|---|
| `src/modal.ts` | `showModal` (editor の `ui/components/Modal.ts` が再 export する) |
| `src/dialogA11y.ts` | `attachDialogA11y` / `showStaticDialog` (role・フォーカスの閉じ込め・復帰) |
| `src/markdown.ts` | `renderMarkdown` (marked + DOMPurify。受験時と出題プレビューで共通) |
| `src/monacoConfig.ts` | `configureMonacoWorkers` (Monaco の worker 設定) |
| `src/externalTextDrop.ts` | `attachExternalTextDrop` (外から落とした文字列を、そのままの形で Monaco に入れる。落とす先の表示は `styles/components/_external-text-drop.css`。コードに重なって出る部品の上では、検索・置換の窓とコマンドパレットの欄に任せ、ほかの所では断る) |
| `src/betaNotice.ts` | `addBetaNotice` (beta のビルドで、タイトルバーの上に印・注意書き・安定版へのリンクの帯を足す。見た目は `styles/components/_beta-notice.css`) |
| `src/aboutDialog.ts` | `openAboutDialog` (About の骨組みと閉じ方)・`formatAboutDate`。文言・項目・リンク先はアプリが渡し、見た目は `styles/components/_about.css` (editor と検証 Web) |
| `src/tabDragReorder.ts` | `TabDragReorder` (タブのドラッグでの並べ替えとクリックの見分け。並び・選択・描き直しはアプリが関数で渡す。editor と検証 Web) |
| `src/fileTree.ts` | `FileTree` (ファイルのツリー。role=tree・矢印キーでの移動・フォルダの開閉・描き直しでのフォーカスの保持。項目と選んだときの動作はアプリが渡す。見た目は `styles/components/_file-tree.css`。editor のエクスプローラーと、`/author` の解答例の確認) |
| `src/paneSash.ts` | `PaneSash` (サイドバーの境目を引いて幅を変える。開閉はアプリが渡し、幅はここが残す。見た目は `styles/components/_sash.css`。editor のエクスプローラー。#1608) |
| `src/quickOpen.ts` | `QuickOpen` (ファイル名で開く一覧。候補の絞り込みと並びは `src/fileFilter.ts`)、`wireQuickOpen` (タイトルバーの欄と Ctrl/Cmd+P で出す。editor と検証 Web)。見た目は `styles/components/_quick-open.css`。3 つのアプリが使う。#1636 |
| `src/dropdownMenu.ts` | `DropdownMenu` (ボタンで開くメニューの開閉・Escape・`aria-expanded`。項目の HTML はアプリが書き、見た目は `styles/components/_activitybar.css`。3 つのアプリの設定メニューと、editor のエクスプローラーの「…」。#1551) |
| `src/findWidget.ts` | `isInFindWidget` (要素が Monaco の検索・置換の窓の中にあるか)、`isInEditorOverlay` (要素が、コードに重なって出る部品の中にあるか) など |
| `styles/variables/_colors.css` | 3 つのアプリの色の正本 (VS Code の標準テーマの値。決まりは [docs/workbench-look.md](docs/workbench-look.md)) |
| `src/icons.ts` | 共有する部品が自分で出すアイコン (Codicons) のクラス |
| `styles/icons/_codicons.css` | 3 つのアプリのアイコン (VS Code の Codicons。#1446 / #1556)。CSS の先頭で読み、自分の配信物に含める (CDN からは読まない)。どの意味にどのアイコンを使うかは [docs/workbench-look.md](docs/workbench-look.md#アイコン) |
| `vite.ts` | `thirdPartyLicenses` (配信物に入る外部のソフトウェアのライセンスの一覧 `third-party-licenses.txt` を出す。#1415) |
| `styles/` のほか | editor と `/author` が共有する CSS 部品 (`_scrollbar`・`_controls`・`_dialog`・`_about`・`_strip`・`_activitybar`・`_statusbar`・`_beta-notice`・`_quick-open`・`layout/_titlebar` と `utilities/_visually-hidden` は検証 Web も使う。`layout/_titlebar`・`layout/_main`・`components/_controls`・`_dialog`・`_activitybar`・`_statusbar`・`_tabs`・`_markdown`・`_problem-panel`・`_external-text-drop`・`_beta-notice`・`_file-tree`。`_sash` は editor だけ) |

## 使い方

```ts
import { showModal } from '@typedcode/app-ui/modal';
import { renderMarkdown } from '@typedcode/app-ui/markdown';
```

```css
@import "@typedcode/app-ui/styles/components/_tabs.css";
```

## 開発

```bash
npm run typecheck -w @typedcode/app-ui
npm run test:run -w @typedcode/app-ui
npm run test:coverage -w @typedcode/app-ui
```

## 依存関係

版は各パッケージの `package.json` を参照してください (README には書き写しません)。

| パッケージ | 用途 |
|---------|---------|
| @vscode/codicons | 3 つのアプリのアイコンの CSS と font (版は固定する) |
| dompurify | markdown 描画のサニタイズ |
| marked | markdown 描画 |
| monaco-editor | Monaco の worker 設定・外からの文字列のドロップ (peerDependencies。アプリが持つ) |
| vite | `?worker` の型 |
