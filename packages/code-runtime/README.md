# @typedcode/code-runtime

editor と `/author` が共有する、ブラウザ内のコード実行の内部ライブラリ (private。npm へは公開しない)。C / C++ (Wasmer の Clang)・JavaScript・TypeScript・Python (Pyodide)・p5.js のスケッチ (描画の場所を渡したアプリだけ) を実行し、ターミナル (xterm) へ出力する。

## 構成

| ディレクトリ | 役割 |
|---|---|
| `src/executors/` | 言語別の実行器。C / C++ は専用の module Worker の中で動く (#711): `c/LazyClangExecutor.ts` = 最初の実行まで読まない入口 (#617)、`c/ClangWorkerExecutor.ts` = メイン側の代理 (停止で Worker を terminate)、`c/clangWorker.ts` = Worker のエントリ (`CExecutor` / `CppExecutor` と `@wasmer/sdk` を読むのはここだけ)、`c/clangWorkerHost.ts` = Worker の中でメッセージを executor の呼び出しに写す、`c/clangWorkerProtocol.ts` = 代理と Worker の間のメッセージ、`c/clangDiagnostics.ts` = clang の診断の読み取り (純粋関数)、`c/workspaceLayout.ts` = sandbox の中の配置とファイル名。`files/` = C / C++ と p5.js (#1296。入力だけ) に渡す入力ファイルと、作業フォルダに書かれた生成物の型・上限・検査と回収 (#992 / #1306。検査は画面からも使うので SDK を読まない)。TS は Monaco 同梱の TS worker で transpile (型チェックなし。#605)。Python は opaque origin の sandbox iframe (同じ origin の runner のページを `src=` で読む。#897) の中の classic Worker (`python/PythonRunner.ts` / `pythonRunnerDocument.ts` / `pythonRunnerWorkerSource.ts`) で Pyodide を動かし、stdin は runner の SharedArrayBuffer の行チャネルで渡す (ADR-0047 / ADR-0056)。`sandbox/` = JS / TS を opaque origin の sandbox iframe 内の Blob Worker で動かす `SandboxRunner` と、その runner (runner のページのスクリプト。CSP は `origins.ts`)・Worker のソース (文字列定数)・メッセージの検査・上限 (ADR-0041)。`p5/` = p5.js のスケッチの実行器 `P5Executor` と、その runner のスクリプト (#1295。親側は `SandboxRunner` を使う)。`p5AssetsSource.ts` = `loadImage` と `loadJSON` を入力ファイルの名前で引けるようにする部分 (#1296)、`p5SaveSource.ts` = canvas を PNG にして親へ渡す部分 (#1297。受け取った中身の検査は `sandbox/savedImage.ts`)。`runnerPages.ts` = runner のページ (HTML と classic script 1 本) をビルドで組み立てる (#897)。`nonInteractive/` = stdin を一括で渡して stdout を回収する非対話の実行の入口 (`runNonInteractive`。教員用の一括検証が使う。#802) |
| `src/execution/` | `CodeExecutionController` (言語に応じた実行器の選択・実行・中断。文言は `translate` を注入で受ける) |
| `src/terminal/` | `CTerminal` (xterm.js)・stdin の行規律 (`stdinLineDiscipline.ts`)・明暗の配色 (`terminalThemes.ts`) |
| `src/origins.ts` | `CLANG_ASSETS_ORIGIN`・`CROSS_ORIGIN_ISOLATION_HEADERS`・Pyodide の版・Pyodide の追加ライブラリと PyPI の配信元・runner のページの CSP (アプリの CSP と `_headers` / dev サーバのヘッダが読む) |
| `src/deliveryPaths.ts` | 実行系が配信物の中に置くファイルの場所 (runner のページのディレクトリ・Wasmer の worker の `wasm-runtime/`) と、親が iframe に読ませる runner のページの URL (#897) |
| `vite.ts` | アプリの Vite 設定へ足す実行系の設定 (`codeRuntimeViteConfig({ assetsDir })`。Wasmer の worker と glue の差し替えと `wasm-runtime/` への出力・wisp の stub・wasm・glue のチャンク・runner のページの出力と dev サーバでの配信) |

## 使い方

アプリはサブパスで import する (barrel は置かない。#617)。

```ts
import { CodeExecutionController } from '@typedcode/code-runtime/execution';
import { CTerminal } from '@typedcode/code-runtime/terminal';

const controller = new CodeExecutionController({
  translate: (key, params) => t(`notifications.${key}`, params),
});
```

アプリの `vite.config.ts` は `vite.ts` を相対パスで読む (`import { codeRuntimeViteConfig } from '../code-runtime/vite.ts'`)。

## 開発

```bash
npm run typecheck -w @typedcode/code-runtime
npm run test:run -w @typedcode/code-runtime
npm run test:coverage -w @typedcode/code-runtime
```

## 依存関係

版は各パッケージの `package.json` を参照してください (README には書き写しません)。

| パッケージ | 用途 |
|---------|---------|
| @typedcode/shared | 実行結果の型 (`CodeExecutionOutcome` など) |
| @wasmer/sdk | C / C++ の実行 (WebAssembly ランタイム) |
| p5 | p5.js のスケッチの実行。改変せずに別ファイルで配る (LGPL-2.1。ライセンス文とソースの在処も配信物に置く) |
| pyodide | Python の実行 (Pyodide の本体)。ビルドが配信物へそのまま写す (`pyodide-lock.json` だけは追加ライブラリの場所を書き換える。#1414。MPL-2.0) |
| @xterm/xterm | ターミナルエミュレータ |
| @xterm/addon-fit | ターミナルの自動リサイズ |
| vite-plugin-wasm | WASM サポート (`vite.ts` が返すプラグイン) |
| monaco-editor | TypeScript の transpile (peerDependencies。アプリが持つ) |
| vite | `vite.ts` の型 |
