# packages/editor — 罠: コード実行まわり (実行の配線)

コード実行を editor へつなぐ配線 (`execution/RuntimeManager.ts`・`execution/codeExecutionRecording.ts`・`execution/compilerMarkers.ts`) を触るときに読む。[AGENTS.md](../../AGENTS.md)「よくある罠」に見出しがあり、ここが本文 (理由・経緯・回帰テスト)。罠を足すときは、ここに本文を書き、AGENTS.md には見出しを 1 行足す。

**実行器 (`executors/`)・`CodeExecutionController`・ターミナル・`@wasmer/sdk`・Pyodide の罠は `packages/code-runtime` に移った**: [packages/code-runtime/docs/pitfalls/code-execution.md](../../../code-runtime/docs/pitfalls/code-execution.md)。

`core/`・`services/`・`ui/` などで始まるコードのパスは `packages/editor/src/` から見たもの。

- **C の複数ソースの実行 (#713) の start / result は入口のタブにだけ記録し、集合はタブの ID で持つ**: 自由利用 (`ModeCapabilities.programSources`) で、入口の C のタブ (`.c`) ごとに、一緒にコンパイルするほかの C のタブ (`.c` / `.h`) の ID を `services/ProgramSourcesStore.ts` (モード別の localStorage。引数 #712 の `RunArgsStore` と同じ流儀) に持つ。**集合を名前で持たない** (改名で別のタブを指す。同じ名前のタブが別の課題にもありうる)。`runTab` が実行の開始時に、ID から今あるタブを引き、C でなくなったタブ・閉じたタブを外して、名前 (`tabFullFilename`。ヘッダは `.h` のまま) と内容を `ExecutionTarget.program` に写す (`execution/programSources.ts`)。controller がそれをさらに複製して固定するので、実行中の編集・改名・削除はその run に効かない。名前の検査 (`@typedcode/code-runtime/program-sources` の `checkProgramSources`) に引っかかったら、run を始めずに通知する (記録しない)。**start / result は入口のタブ (#698 の所有タブ) の proof にだけ記録する** (`recordToOwnerTab`)。選んだタブの proof には何も足さない: そのタブで実行したわけではなく、1 回の実行を複数のチェーンに載せると、どの打鍵とどの実行が対応するかが曖昧になる (ADR-0066)。どのファイルを使ったかは、入口の start の `data.sources` (sandbox に置いた名前。入口が先頭) が持つ。診断のマーカーは、controller が開始時に固定した「ファイル名 → タブ」の表で振り分けた `onShowErrors(errors, tabId)` のタブに付け、開始時には入口と選んだタブのマーカーを消す (`execution/compilerMarkers.ts`。#741 の「表示中のタブではなく run の表で決める」と同じ)。集合を選んでいない実行は、今までどおり入口のタブを `main.c` に置く単一ファイルの実行のまま。回帰は unit の `execution/__tests__/programSources.test.ts`・`services/__tests__/ProgramSourcesStore.test.ts`、実 Clang の `@nightly` の `packages/e2e/tests/code-execution-c-multi-source.spec.ts`

HTML プレビュー (`BrowserPreviewPanel`) とその罠 (iframe の opaque origin。#291 / #299) は #953 で撤去した (経緯は ADR-0041)。
