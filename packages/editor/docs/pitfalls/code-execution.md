# packages/editor — 罠: コード実行まわり (HTML プレビュー・実行の配線)

HTML プレビュー (`ui/components/BrowserPreviewPanel.ts`) と、コード実行を editor へつなぐ配線 (`execution/RuntimeManager.ts`・`execution/codeExecutionRecording.ts`・`execution/compilerMarkers.ts`) を触るときに読む。[AGENTS.md](../../AGENTS.md)「よくある罠」に見出しがあり、ここが本文 (理由・経緯・回帰テスト)。罠を足すときは、ここに本文を書き、AGENTS.md には見出しを 1 行足す。

**実行器 (`executors/`)・`CodeExecutionController`・ターミナル・`@wasmer/sdk`・Pyodide の罠は `packages/code-runtime` に移った**: [packages/code-runtime/docs/pitfalls/code-execution.md](../../../code-runtime/docs/pitfalls/code-execution.md)。

`core/`・`services/`・`ui/` などで始まるコードのパスは `packages/editor/src/` から見たもの。

- **HTML プレビュー iframe は opaque origin (#291/#299)**: `#preview-iframe` は `sandbox="allow-scripts allow-modals allow-forms"` の 3 トークンだけを持つ。**`allow-same-origin` を足さない** (`allow-scripts` と併用すると同一 origin の学習者 HTML が親 DOM・localStorage・proof の IndexedDB に届き、sandbox 自体も外せる)。`allow-top-navigation*` / `allow-popups` / `allow-downloads` も付けない = トップレベル遷移・ポップアップ・ダウンロードは不可。親の `crossOriginIsolated` (COOP/COEP `credentialless`) はこのままで維持される。内容の投入は **`srcdoc` に一本化** (Blob URL / `src` と混在させると残った srcdoc が優先され再表示が空になる = #299。placeholder は `removeAttribute('srcdoc')` + `about:blank`)。親から `contentWindow` の中身 (scrollX 等) には触れないので、親子通信は **postMessage + 受信側で `e.source` を検査** (opaque origin なので `e.origin` は `'null'`)。スクロール保存/復帰は `BrowserPreviewPanel` が末尾に注入するブリッジ script 経由。srcdoc は親の CSP (#411) を継承するので、学習者の inline の script とイベントハンドラのために親の `script-src` に `'unsafe-inline'` が要る (外すのはプレビューを専用ページにする #897)。外部のサイトの画像・スクリプト・スタイルシート・通信は、親の CSP の許可先に無いので読めない (#411 のメンテナ決定。外部の教材は許可しない)。回帰は `packages/e2e/tests/browser-preview.spec.ts` (本番の CSP の下では `production-build.spec.ts`)
