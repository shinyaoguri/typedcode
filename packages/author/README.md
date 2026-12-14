# @typedcode/author

TypedCode の作問画面 (`/author`)。教員が教材フォルダ (問題文・初期コード・ヒント・解答例・ケース) をブラウザで編集し、解答例を実行して一括検証し、署名済みの封印問題 (`.tcexam`) と未封印の配布物 (`.tcclass`) を書き出す (private。npm へは公開しない)。鍵・問題はこの端末から外部へ送信されない。

## 構成

| 場所 | 役割 |
|---|---|
| `index.html` / `src/main.ts` | ページのエントリ。本番では `author.html` として editor の dist に重ねる |
| `src/AuthorPage.ts` | 画面の殻 (組み立て・書き出しのパネル・実行と検証の配線) |
| `src/workspace/` | 教材フォルダの読み書き・文書の状態 (`AuthorWorkspace`)・定義ファイルの読み書き・問題のコピー |
| `src/ui/` | エクスプローラー・エディタ群・フォーム・プレビュー・ダイアログ |
| `src/verification/` | 解答例 × ケースの一括検証 (実行は `@typedcode/code-runtime`) |
| `src/distribution.ts` ほか | 試験定義と問題列から配布物を組み立てる |
| `src/i18n/` | `/author` の翻訳 (ja / en) |
| `src/styles/author.css` | `/author` のスタイル (共通のクロムは `@typedcode/app-ui/styles`) |

## 開発

```bash
npm run dev:author                           # http://localhost:5175 (npm run dev ならセットで起動。editor の /author はここへ 302)
npm run typecheck -w @typedcode/author
npm run test:run -w @typedcode/author
npm run test:coverage -w @typedcode/author
npm run build:author                         # packages/author/dist
```

本番の配信物は、build の後に `node scripts/stage-pages-dist.mjs --out ./dist` が editor の dist を土台に `author.html` と `author-assets/` を重ねて作る (verify は別の Pages プロジェクトへ送るので重ねない。#857)。

## 依存関係

版は各パッケージの `package.json` を参照してください (README には書き写しません)。

| パッケージ | 用途 |
|---------|---------|
| @typedcode/shared | 配布物の形式・署名・検証と型定義 |
| @typedcode/code-runtime | コード実行 (実行器・ターミナル。内部ライブラリ) |
| @typedcode/app-ui | 共有 UI (モーダル・ダイアログの a11y・markdown・Monaco の設定・共通 CSS。内部ライブラリ) |
| monaco-editor | 本文・コードのエディタ |
| @xterm/xterm | ターミナルの CSS (xterm.css。ターミナル本体は code-runtime) |
| yaml | 問題・試験・ケース定義 (YAML) の解析と書き戻し |
| vite | ビルドツール (rolldown) |
