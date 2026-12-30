# packages/code-runtime — AGENTS.md

`@typedcode/code-runtime` は **editor と `/author` が共有する、ブラウザ内のコード実行の内部ライブラリ** (private。配布しない。#928 / ADR-0052)。アプリのビルドに取り込まれる。

このファイルには、毎回読む責務・不変条件・罠の見出しだけを置く。理由・例外・回帰テストは [docs/pitfalls/code-execution.md](docs/pitfalls/code-execution.md) にあるので、コードを触る前に読む。

## 責務と境界

- **持つ**: 言語別の実行器 (`src/executors/`。C / C++ = Wasmer、JavaScript / TypeScript = sandbox iframe の Worker、Python = Pyodide の runner)、実行コントローラ (`src/execution/CodeExecutionController.ts`)、ターミナル (`src/terminal/`。xterm と stdin の行規律)、ターミナルのコマンド行 (`src/shell/`。`gcc`・`./main`・`ls` など。#1619)、非対話の実行 (`executors/nonInteractive/`)、実行系が外へ取りに行く配信元とヘッダ (`src/origins.ts`。runner のページの CSP を含む)、配信物に置くファイルの場所 (`src/deliveryPaths.ts`。runner のページ・Wasmer の worker。#897)、その場所の配信ヘッダの規則 (`src/deliveryHeaders.ts`。editor と author の `_headers` が共有する。#858)、アプリの Vite 設定の補助 (`vite.ts`)
- **持たない**: 実行の記録 (proof のイベント・所有タブ・`RuntimeManager`・コンパイラ診断のマーカー。editor の `execution/`)、文言 (翻訳は editor / author が持ち、`CodeExecutionController` に `translate` を渡す)、画面の組み立て。`@typedcode/editor` / `@typedcode/author` は import しない

## 入口 (package.json の `exports`)

barrel (`index.ts`) は置かない。入口を 1 つにまとめると、C / C++ の実行系 (`@wasmer/sdk`) が JS だけの利用にも付いてくる (#617)。サブパスは `./execution`・`./terminal`・`./shell`・`./non-interactive`・`./executor-types`・`./files`・`./program-sources`・`./error-marker-range`・`./origins`・`./delivery-paths`・`./delivery-headers`・`./c/lazy` (最初の実行まで読まない入口)・`./c/executor`・`./c/worker-executor`・`./cpp`・`./javascript`・`./typescript`・`./python`・`./python/protocol`・`./vite`。新しい入口は `exports` へ 1 行ずつ足す。

## 重要な不変条件

1. **`CodeExecutionController` は i18n を読まない**: 文言は `translate(key, params)` をコンストラクタで必須で受ける。editor は `` k => t(`notifications.${k}`) `` を渡す。通知の文言と記録される description は、この関数の返り値だけで決まる
2. **C / C++ の実行系は最初の実行まで読み込まない (#617)**: `CodeExecutionController` は `./c/lazy` の入口だけを静的に import する。`CExecutor` / `CppExecutor` / `@wasmer/sdk` を静的に import する経路を足さない
3. **`CLANG_ASSETS_ORIGIN`・`CROSS_ORIGIN_ISOLATION_HEADERS`・`PYODIDE_VERSION`・Pyodide の追加ライブラリと PyPI の配信元・runner のページの CSP は `origins.ts` が正本**: アプリの CSP と `_headers` の規則 (editor と author の `config/deliveryHeaders.ts`。runner のページと Wasmer の worker の規則は `deliveryHeaders.ts` の `codeRuntimeHeaderRules`) はここから読む。実行系の取得元を変えるときは両方を同じ変更で見る。`origins.ts`・`deliveryPaths.ts`・`deliveryHeaders.ts` は code-runtime の中を相対の import で読まない (アプリの `vite.config.ts` がパッケージ名で読み、Node がそのまま読む。`deliveryHeaders.ts` は自分のパッケージ名で読み、`_headers` の書式は root の `scripts/pages-headers.mjs` を相対パスで読む)
4. **npm の依存として見えない実行系 (clang の bundle・Pyodide・`p5.min.js` の中身) のライセンス文は `licenses/` に原文で置き、`src/runtimeLicenses.ts` が版と結ぶ (#1415・#1439)**: `CLANG_VERSION`・`PYODIDE_VERSION`・p5 の版を変えるとテストが落ちるので、上流の文を取り直してから版を合わせる
5. **アプリの `vite.config.ts` は `vite.ts` を相対パスで読む** (`../code-runtime/vite.ts`): パッケージ名で読むと設定の読み込みで外部の依存として扱われ、TypeScript のまま Node に渡って失敗しうる

## よくある罠

見出しだけを並べる。本文は [docs/pitfalls/code-execution.md](docs/pitfalls/code-execution.md) の同じ見出し。

- `@wasmer/sdk` を上げたら本番ビルドで C を動かす (#364)
- C / C++ の利用者のソースには何も前置しない (#709)
- C++ のコンパイルは `-xc++` を渡さず、`-fno-exceptions` を付ける (#871 / #573)
- C / C++ には `-D_WASI_EMULATED_PROCESS_CLOCKS` と `-lwasi-emulated-process-clocks` を渡す (#714)
- C / C++ のスタックは `memoryLimits.ts` の大きさで明示してリンクする (#1462)
- C / C++ が使えるメモリの上限は 1 GiB で、`malloc` の失敗は支援コードが知らせる (#1479)
- C / C++ の実行時エラーは、SDK の文言の最初の 1 行だけを見て説明にする (#1463)
- clang のドライバの子プロセスは実行器が起こす (#573 / ADR-0067)
- C のコンパイルフラグは `C_COMPILE_FLAGS` の 1 か所に固定し、C++ に混ぜない (#710)
- ユーザーの JS / TS は opaque origin の sandbox iframe 内の Worker でだけ実行する (#290 / ADR-0041)
- Python (Pyodide) は、エディタのメインスレッドでも同じ origin でも動かさない (#649 / #719 / ADR-0047 / ADR-0056)
- Pyodide の本体は自分の配信物から読み、追加ライブラリだけを jsDelivr から取る (#1414)
- Wasmer の `Process.kill()` は、走っている wasm を止めない (#711 の実測)
- 対話の実行の stdin の行規律はターミナルが持つ (#707)
- C / C++ の実行系は、最初の実行まで読み込まない (#617)
- clang の bundle の取得の進み具合は展開後の量で数え、取得の失敗だけを `ClangFetchError` で返す (#1069)
- 入力ファイルと生成物 (C / C++) は、渡さない実行の形を変えず、回収の失敗を終了コードに混ぜない (#992)
- C の複数ソースの run (#713) は、渡さない run の形を変えず、入口と選んだファイルを自分の名前で置く
- コマンド行の `gcc` は clang の引数を読み替えるだけで、タブのソースを書き換えない (#1619 / ADR-1619)
- C の実行ボタンは、`shell/runLine.ts` の作る 1 行を打つ (#1628 / ADR-1628)
- 非対話の実行 (一括検証の基盤) は対話の実行の挙動を変えない (#802 / ADR-0051)
- p5.js のスケッチは専用の runner のページで動かし、止めるときは iframe を捨てたうえで固まったプロセスも手放す (#1295 / ADR-0706)

## テスト

ユニットテストは `src/**/__tests__/` (vitest。既定は node 環境で、DOM が要るファイルは `// @vitest-environment happy-dom`)。書き方は [packages/shared/AGENTS.md](../shared/AGENTS.md) の「テスト規約」。実ブラウザでの実行は `packages/e2e` (`code-execution*.spec.ts`・`python-isolation.spec.ts`・`production-build.spec.ts`) が担う。カバレッジの床は `vitest.config.ts` の `coverage.thresholds` ([ADR-0039](../../docs/adr/0039-raise-coverage-floors-in-dedicated-prs.md))。

C の代表教材で動くことを確かめた関数と書式・確かめていない範囲は [docs/c-course-programs.md](docs/c-course-programs.md) (#1291)。
