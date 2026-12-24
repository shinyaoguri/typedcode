# @typedcode/author

TypedCode の作問画面 (`/author`)。教員が教材フォルダ (問題文・初期コード・ヒント・解答例・ケース・プログラムが読む教材ファイル) をブラウザで編集し、解答例を実行して一括検証し、署名済みの封印問題 (`.tcexam`) と未封印の配布物 (`.tcclass`) を書き出す (private。npm へは公開しない)。鍵・問題はこの端末から外部へ送信されない。

## 構成

| 場所 | 役割 |
|---|---|
| `index.html` / `src/main.ts` | ページのエントリ。本番は自分の origin の `/` で配る (#858) |
| `src/AuthorPage.ts` | 画面の殻 (組み立て・書き出しのパネル・実行と検証の配線) |
| `src/workspace/` | 教材フォルダの読み書き・文書の状態 (`AuthorWorkspace`)・定義ファイルの読み書き・問題のコピー |
| `src/ui/` | エクスプローラー・エディタ群・フォーム・プレビュー・ダイアログ |
| `src/verification/` | 解答例 × ケースの一括検証 (実行は `@typedcode/code-runtime`)。画面での進行とターミナルの実行との排他は `verificationRun.ts` |
| `src/distribution.ts` ほか | 試験定義と問題列から配布物を組み立てる |
| `src/config/deliveryHeaders.ts` | 配信ヘッダ (COOP / COEP / CSP) の正本。build が `_headers` を出し、`vite preview` も同じ値を返す |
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

本番は `packages/author/dist` をそのまま author 用の Pages プロジェクトへ送り、自分の origin で配る (#858 / ADR-0052)。production は `https://author.typedcode.dev`、beta は `https://author-beta.typedcode.dev`、staging と PR の preview は `staging.<author のプロジェクト>.pages.dev` / `pr-<N>.<author のプロジェクト>.pages.dev` (プロジェクト名はリポジトリの variable `CLOUDFLARE_AUTHOR_PROJECT_NAME`。例: `typedcode-author`)。editor の origin の旧入口 `/author`・`/author.html` は author の `/` へ 302 で転送する。教材フォルダ・表示言語・テーマの記憶は origin ごとなので、editor の origin で開いていた教材フォルダは author の origin で開き直す。

## 依存関係

版は各パッケージの `package.json` を参照してください (README には書き写しません)。

| パッケージ | 用途 |
|---------|---------|
| @typedcode/shared | 配布物の形式・署名・検証と型定義 |
| @typedcode/code-runtime | コード実行 (実行器・ターミナル。内部ライブラリ) |
| @typedcode/app-ui | 共有 UI (モーダル・ダイアログの a11y・markdown・Monaco の設定・外からの文字列のドロップ・共通 CSS。内部ライブラリ) |
| monaco-editor | 本文・コードのエディタ |
| @xterm/xterm | ターミナルの CSS (xterm.css。ターミナル本体は code-runtime) |
| yaml | 問題・試験・ケース定義 (YAML) の解析と書き戻し |
| vite | ビルドツール (rolldown) |
