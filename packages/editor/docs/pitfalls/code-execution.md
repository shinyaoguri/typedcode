# packages/editor — 罠: コード実行まわり (実行の配線)

コード実行を editor へつなぐ配線 (`execution/RuntimeManager.ts`・`execution/codeExecutionRecording.ts`・`execution/compilerMarkers.ts`) を触るときに読む。[AGENTS.md](../../AGENTS.md)「よくある罠」に見出しがあり、ここが本文 (理由・経緯・回帰テスト)。罠を足すときは、ここに本文を書き、AGENTS.md には見出しを 1 行足す。

**実行器 (`executors/`)・`CodeExecutionController`・ターミナル・`@wasmer/sdk`・Pyodide の罠は `packages/code-runtime` に移った**: [packages/code-runtime/docs/pitfalls/code-execution.md](../../../code-runtime/docs/pitfalls/code-execution.md)。

`core/`・`services/`・`ui/` などで始まるコードのパスは `packages/editor/src/` から見たもの。

いまここに置く罠は無い。HTML プレビュー (`BrowserPreviewPanel`) とその罠 (iframe の opaque origin。#291 / #299) は #953 で撤去した (経緯は ADR-0041)。
