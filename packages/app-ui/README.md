# @typedcode/app-ui

editor と `/author` が共有する、画面まわりの内部ライブラリ (private。npm へは公開しない)。

## 構成

| 場所 | 役割 |
|---|---|
| `src/modal.ts` | `showModal` (editor の `ui/components/Modal.ts` が再 export する) |
| `src/dialogA11y.ts` | `attachDialogA11y` / `showStaticDialog` (role・フォーカスの閉じ込め・復帰) |
| `src/markdown.ts` | `renderMarkdown` (marked + DOMPurify。受験時と出題プレビューで共通) |
| `src/monacoConfig.ts` | `configureMonacoWorkers` (Monaco の worker 設定) |
| `src/externalTextDrop.ts` | `attachExternalTextDrop` (外から落とした文字列を、そのままの形で Monaco に入れる。落とす先の表示は `styles/components/_external-text-drop.css`。コードに重なって出る部品の上では、検索・置換の窓とコマンドパレットの欄に任せ、ほかの所では断る) |
| `src/betaNotice.ts` | `createBetaNotice` (beta のビルドの titlebar に出す印・注意書き・安定版へのリンク。見た目は `styles/components/_beta-notice.css`) |
| `src/findWidget.ts` | `isInFindWidget` (要素が Monaco の検索・置換の窓の中にあるか)、`isInEditorOverlay` (要素が、コードに重なって出る部品の中にあるか) など |
| `styles/` | editor と `/author` が共有する CSS 部品 (`variables/_colors`・`layout/_titlebar`・`layout/_main`・`components/_activitybar`・`_statusbar`・`_tabs`・`_markdown`・`_modals`・`_problem-panel`・`_external-text-drop`・`_beta-notice`) |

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
| dompurify | markdown 描画のサニタイズ |
| marked | markdown 描画 |
| monaco-editor | Monaco の worker 設定・外からの文字列のドロップ (peerDependencies。アプリが持つ) |
| vite | `?worker` の型 |
