# packages/editor — ディレクトリとデータフロー

どこに何があるかと、記録・export の流れ。[AGENTS.md](../AGENTS.md) から移した節で、守るべき規則は AGENTS.md の不変条件と [invariants.md](invariants.md) にある。

## ディレクトリ一覧

| ディレクトリ | 役割 |
|---|---|
| `core/` | `AppContext`, `EventRecorder` (中央イベント記録), `CommittedEventAppender` (確定したイベントを確定順に IndexedDB へ append する唯一の起点。#877), `mode.ts` / `workspace.ts` / `storageKeys.ts` (URL から mode・配布物の作業スペース・保存領域の名前空間を決める。#646 / #889), `entryPrefix.ts` (SEB 用の入口の接頭辞 `/seb` を分ける。#1049), `eventForSpec.ts` (全タブに同じ形で配るイベントを、タブの記録の仕様の形にする。#1175) |
| `app/` | 起動と画面の配線。`initializeApp.ts` (起動の段階の順序を決める唯一の場所。段階の中身は `main.ts` が渡す), `sessionResume.ts` (前のセッションを再開するか新しく始めるかの判断。新規のときの片付け方は `sessionStart.ts`), `codeExecution.ts` (実行ボタンと `CodeExecutionController` の配線。起動の Phase 7), 静的なボタンの配線・タブの切替・作業スペースへの移動・ダイアログなど |
| `tracking/` | イベント検出器: `InputDetector` (paste / drop), `pasteCommand.ts` (メニューとコマンドからの貼り付けを、キーと同じ paste イベントに乗せる。#1219), `CopyDetector` (copy / cut。Monaco がクリップボードへ書いた文字列を読む。`EditorController` が編集を記録する直前に `reportPendingCut` を呼ぶ = #1210), `OperationDetector` (composition 系の inputType は `CompositionTracker` (Monaco アダプタ) + `compositionCorrelation.ts` (純関数) が実際の composition に範囲で対応付けた編集にだけ付ける。文字種では推定しない = #720。`EditorController` が change ごとに記録と同じ順で `attribute` を呼び、帰属を `detectOperationType` の第 3 引数で渡す), `KeystrokeTracker` (keyDown/keyUp。**合成打鍵は `data.isTrusted=false` を載せる** = ADR-0018。信頼打鍵は省略し hash 不変)、`MouseTracker`, `WindowTracker`, `VisibilityTracker`, `NetworkTracker`, `ScreenshotTracker`, `editReason.ts` (変更イベントの `detailedReasons` から typing-proof@2 の `edit.kind` を決める純関数。#1143。対応は実ブラウザの観察の一覧 `__tests__/fixtures/monacoEditReasons.ts` に書く), `FindReplaceTracker` (typing-proof@2 のタブの検索と置換。#1143。窓の読み取りは `findController.ts`、欄の文字列の出どころは純粋な `FindFieldSource.ts`。legacy のタブでは、別のタブで貼った文字列での置換の前に外部入力を残す = #1195), `EnvironmentTracker` (`environmentProbe`。起動時と、typing-proof@2 のタブでは再開・復帰・タブの作成でも確かめる = #1143。**editor-assist 宣言** = Monaco 解決済み支援オプションを `editorAssist` に焼く = ADR-0019。provider は main.ts が `recordInitial` 前に注入、正規化は `editorAssist.ts` の純関数) |
| `editor/` | `EditorController` (1 回の変更イベントにつき `edit` の番号を 1 つ取る。#1175), `unknownEdit.ts` (Monaco の変更イベントを通らない記録 = 内部の貼り付けの通知の `edit`。変更イベントを通る編集の原因は `tracking/editReason.ts` が決める), `CursorTracker`, `typingAssist.ts` (補完・括弧の自動閉じ・自動インデントの設定と、試験の指定で切る処理。#1323), `ThemeManager` (Monaco の暗い配色は `@typedcode/app-ui/monaco-themes`。`/author` と共有する。#1301) |
| `execution/` | `RuntimeManager` (言語の実行系の準備状態)、`codeExecutionRecording.ts` (実行の start / result を所有タブへ記録)、`compilerMarkers.ts` (コンパイラの診断を所有タブのモデルへ)、`RunFiles.ts` (C / C++ と p5.js の実行に渡す入力ファイルと、実行が書いて次の実行へ渡すファイル。メモリだけ。#705 / #1306)、`ClassRunFiles.ts` (授業・課題の作業スペースで、タブの問題の教材を毎回 IndexedDB から読んで SHA-256 を確かめて渡し、生成物をタブごとに持つ。ADR-0715 / #1257)。`stopSketch.ts` (描き続けている p5.js のスケッチだけを止める。#1295)、`saveSketchImage.ts` (スケッチの canvas を PNG で保存し、できなければ理由を知らせる。#1297)。実行コントローラ本体 (`CodeExecutionController`) は `@typedcode/code-runtime` |
| (`executors/`) | 言語別の実行器は `packages/code-runtime/src/executors/` に移った (内訳は [code-runtime の README](../../code-runtime/README.md))。editor は `@typedcode/code-runtime/*` のサブパスから import する |
| `ui/components/` | 通知 / ドロップダウン / パネル / カウントダウン・ロック画面 (`Modal.ts`) / p5.js の描画の場所 (`DrawingPanel.ts`。#1295)。`showModal`・`dialogA11y`・markdown・`MonacoConfig`・`attachExternalTextDrop` (外からの文字列のドロップをコードに入れる。#1167)・About の骨組み・タブの並べ替え (`TabDragReorder`。検証 Web と共有する。#1339)・共通 CSS は `@typedcode/app-ui` |
| `ui/explorer/` | 左のバーのボタンで開くファイルの一覧 (#1394)。`ExplorerPanel.ts` (開閉と幅・描き直し・落とされたファイルを受けないこと)、`explorerNodes.ts` (タブと、実行で使うファイルから、ツリーの項目を作る純関数)、`RunFilesNotes.ts` (断った理由・再読み込みで消えることの案内と、使い方のページへのリンク)。実行で使うファイル (`RunFiles` / `ClassRunFiles`) は `app/codeExecution.ts` が `setRunFiles` で渡す (#1395)。ツリーの部品は `@typedcode/app-ui/file-tree`、幅を変える境目は `@typedcode/app-ui/pane-sash` (#1608)。タブとの配線は `app/explorer.ts` で、タブの列を描き直すたび (`TabUIController` の `onRender`) に一覧も描き直す |
| `config/` | 設定値。`proofSpec.ts` は新しいタブの記録の仕様 (legacy / typing-proof@2) を決める唯一の場所 (#935。既定は #1386 から typing-proof@2、dev ビルドだけ legacy に上書き可。exam は問題パッケージの形式が決める。`isLegacyWritingEnabled` は legacy で新しく書いてよいか = 新しいタブが legacy のときだけ真。#916 の決定 3) |
| `export/` | `ProofExporter`, README テンプレート、救出 (`rescueBundle.ts` の純関数 `buildRescueBundle` と `RescueExporter`。証明ではない `RESCUE_TC<ts>.zip`。導線は設定メニューの `#rescue-download-btn` と問題パネルの `#problem-rescue-btn`。#544 / ADR-0042) |
| `services/` | `TurnstileService`, `SessionStorageService`, `ScreenshotStorageService`, `SignedCheckpointService`, `CheckpointReceiptRecorder`、SEB の中で受けた記録の `SebAttestationRecorder` (手順)・`SebAttestationClient` (`/api/seb/*`)・`sebJsApi.ts`・`sebNonceUrl.ts` (#1052。配線は `app/sebAttestation.ts`)、授業・課題の `ClassProblemStore` (問題文と、問題 ID で引く教材の対応・タブと問題の結び付け)・`ClassMaterialStore` (教材の中身を SHA-256 で引く作業スペースごとの IndexedDB。ADR-0715 / #1257)・`PendingClassPackageStore` (作業スペースへの受け渡し。教材は対応だけ)・`classMaterials.ts` (配布物を対応と中身に分ける純関数) |
| (`terminal/`) | `CTerminal` (xterm.js) も `@typedcode/code-runtime/terminal` |
| `i18n/` | 翻訳 (ja/en) と型定義 |
| `dev/` | dev サーバだけで配るページの部品。`sebProbe.ts` / `sebProbeCore.ts` は Safe Exam Browser の調査ページ `/seb-probe.html` (#1043。[seb-probe.md](seb-probe.md))。vite build の入力 (`index.html` と `help/index.html`) に無いので dist に入らない |
| `help/` | 使い方のページ `/help/` (#1621。HTML は `packages/editor/help/index.html`)。エディタ本体とは別の入口で、`main.ts` を読まない。文は `content/{ja,en}.ts` の Markdown (本体のチャンクに入れないため、`i18n/` の辞書には置かない)。節の id (`helpLink.ts` の `HELP_SECTIONS`) は外からリンクされるので変えない。入口は設定メニューの `#help-link` (試験と SEB の中では隠す) と、エクスプローラーの案内。利用者に見える動きや上限を変えたら、ここの文も直す |

## データフロー

```
User Action
  → InputDetector (paste/drop 検出) / CopyDetector (コピー・切り取りの検出。#1210)
  → OperationDetector (Monaco 変更 → operation 種別)
  → KeystrokeTracker / MouseTracker / ...
  → EventRecorder (キューイング、fire-and-forget)
  → TypingProof.recordEvent() [shared]
  → HashChainManager → PoswManager (Web Worker)
  → StoredEvent (events に push = 確定) → 確定の通知 (setOnEventCommitted) → CommittedEventAppender → IndexedDB (イベント本体。確定順に append。#877)
     (proof へ直接記録した #0・languageSet・templateInjection・export 時の記録もここを通る。TabManager のデバウンス保存は後ろ盾)
  → sessionStorage (タブ状態。proof データは localStorage に置かない)
  → (cp 作成時) SignedCheckpointService → Workers /api/checkpoint/sign
     (typing-proof@2 のタブは、付けた署名を保存した後に CheckpointReceiptRecorder が checkpointReceived を記録する。#1147)
  → (SEB を指定した問題を SEB の中で開いたとき、起動のたびとタブが増えるたび) SebAttestationRecorder → Workers /api/seb/nonce・/api/seb/attest → sebAttestation を記録 (#1052)
```

エクスポート:

```
ProofExporter.exportAllTabsAsZip() (#download-btn / 問題パネルの #download-log-btn。タブ 0 なら export.noTabs を通知して戻る)
  → performSelfReview() (ADR-0022。capabilities.selfReview、exam は off。1 回だけ・任意の reflectionNote をアクティブなタブのチェーンへ)
  → performPreExportVerificationForAllTabs() (Turnstile。全タブに記録。exam / class は best-effort。assignment は casual と同じくブロックし、`.tcclass` の方針が上書きする)
  → タブごとに drainQueueOrAbort() → exportProof() (typing-proof@2 のタブは exportProofV2 で、 `mode` / `language` / `content` は proof の値のまま上書きしない = #935 / #1175)。最後の cp の署名は裏で送り始めるだけで、ここでは待たない
  → 全タブの署名を同時に待つ (waitForFlush()。上限 SIGNING_FLUSH_TIMEOUT_MS の 1 回分を全タブで共有 = #1186。署名が付き続ける間は SIGNING_FLUSH_MAX_MS まで延びる = #1058)。続けて await を挟まず全タブの proof を JSON 文字列にする (期限までに届いた署名は入り、後から届いた署名は入らない。足りないタブはログに警告 = #1009)
  → 全タブの proof がそろってから planExportFilenames() [shared] で ZIP 内の名前を決め、ソース・proof・問題文を入れる (名前は proof に入れた filename / language から作る。#1180。タブ名の `/`・`\`・先頭の `..` は `exportTabName` が直す。#1220)
  → (授業・課題で問題を読み込んだタブだけ) 問題文を <base>_problem(_N).md として同梱 (#778。証明の対象外)
  → addScreenshotsToZip(): 書き出した全 proof のイベントから collectRecordedCaptures() で撮影の記録 (imageHash と storageKey) を集め、ScreenshotTracker.getScreenshotsForExport() が返す、その記録に当たる画像と明細だけを入れる (#1181。1 件も無ければ screenshots/ を作らない)。前のセッションで撮った画像も storageKey で引く (#1215)
  → JSZip → ダウンロード (タブ 1 つなら中の proof と同じ base で <base>_TC<ts>.zip、2 つ以上なら ALL_TC<ts>.zip)
  ── ここで export の区間 (isExporting) を閉じる ──
  → ZIP に入れた全タブの proof.json に verifyExportedProof (`export/selfVerify.ts`。仕様で分けず、どの proof も verifyProofBySpec (fast)) をかけて自己検証 → 結果の通知 (全部 valid なら export.zipSuccessVerified、1 つでも invalid なら export.verifyFailed、invalid は無いが検証が throw したなら export.verifyUnavailable)
```

単一フライトのガード (`isExporting`) はダウンロードまでの区間だけを閉じる。ダウンロード後の自己検証 (`verifyAfterDownload`) は区間の外で走らせ、その間に押された次の export を無視しない (#565)。自己検証は ZIP に入れたのと同じ proof.json の文字列 (全タブ分) に shared の仕様別の入口 `verifyProofBySpec` を `mode: 'fast'` (PoSW を再計算しない) でかけ、全部の結果が整合しているか (`isSpecResultConsistent`) で通知を選ぶ (#586。#779 で全タブ版へ移し、#1034 で legacy 1.2.0 の proof も同じ入口に通した)。通知の欄は 1 つで続けて出すと上書きされるので、ダウンロード直後には通知を出さず、検証後の 1 回にまとめる。受理ポリシー (`require*`) は立てないので、証明 1 件ごとの結論は verify-cli の既定の証明の検証と一致する。見るのは証明だけで、verify-cli と verify が ZIP に対して行うソース・スクリーンショットとの照合はしないので、自己検証に通っても ZIP 全体が合格とは限らない。成功の通知は、検証したのが証明だけであることを文面で言う (#1184)。記録中のメモリ (`TypingProof`) ではなく ZIP と同じスナップショットを検証するので、検証の途中に次の export が同じ proof へ記録しても関係ない (`export/__tests__/ProofExporter.verifyAfterDownload.test.ts`)。検証の throw は ZIP が出た後の、証明の合否が分からない状態なので、`export.zipFailed` とも `export.verifyFailed` とも別の `export.verifyUnavailable` で知らせる。

問題文の同梱 (#778) は `ProofExporter.setProblemStatementResolver` で main が注入し、授業・課題 (`capabilities.problemPanel && !sealedProblem`) でだけ `ClassProblemStore` を filename で引く。試験 (封印) と練習には注入しない (試験に入れないのは、復号した問題文が開けるファイルとして残り、使い回しで流出しやすくなるため)。問題文は proof にもチェーンにも入れない (ADR-0014)。名前は shared の `planExportFilenames` の `problem` (proof と同じ番号)、検証側は `isSubmissionSourceEntry` がソースの候補から外す。問題を読み込んだ後に改名したタブは引けず、同梱されない (問題パネルの再表示と同じ制約)。
