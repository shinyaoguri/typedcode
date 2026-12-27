# packages/verify — ディレクトリとデータフロー

どこに何があるかと、ファイルの投入から結果の表示までの流れ。[AGENTS.md](../AGENTS.md) から移した節。

## ディレクトリ一覧

| ディレクトリ | 役割 |
|---|---|
| `ui/` | `AppController`, `TabBar`, `ActivityBar`, `StatusBarUI`, `ResultPanel`, `VerificationProgressView` (検証の進み具合の表示。段階の状態の正本。`ResultPanel` が 1 つ持つ。#1344), `Sidebar`, `AnalysisReportCard` (ADR-0009 の advisory 表示。打鍵動態の旧 `TypingPatternCard` はここに統合済み), `ProcessSummaryCard` (W3 プロセス要約), `RecordedOperationsCard` (typing-proof@2 で増えた記録と、答案の文字の由来。#1145・#1146), `CheckpointReceiptsSection` (署名 cp の受領から読める時刻の範囲。時刻アンカーのカードの中。#1147), `ClassMaterialsCard` (授業の配布物との照合。#1258), `inputConditionsRows` (入力条件の照合の行。試験束縛と授業の配布物のカードが共有する。#1315・#1324), `ChartEventSelector`, `WorkbenchLayout` (下のパネルと右のサイドバーの開閉・タブ・大きさ。#1442), `TimelineSection` (左のサイドバーの節目), `ScreenRecords` (画面の記録の一覧), `processMoments` (節目の名前と値の文), `resultCards` (カードの開閉), `elapsedText` (分:秒の表記) |
| `ui/controllers/` | `VerificationController`, `TabController` (描き直しの判断に使う「最後に描いたタブとその状態」もここだけが持つ。#1345), `FileController`, `FolderController`, `ChartController` |
| `state/` | `VerificationQueue`, `UIStateManager`, `VerifyTabManager`, `ChartState` |
| `charts/` | `processLanes` (「書いた字と消した字」の帯の図の値を作る純関数。#1442), `ProcessLanesView` (その図), `TimelineChart`, `MouseChart`, `IntegratedChart`, `SeekbarController` (Chart.js), `DeferredChartPanels` (見えているパネルだけを描き、非表示のパネルはタブを表示したときに描く。#1073 / #1077), `pointSeries` (統合グラフの点の系列の定義の一覧。種類ごとの高さ・色・形。#1353), `typingSpeedSeries` (統合グラフとタイムラインが共有する速度の系列), `eventIndexLookup` (点からイベント列の位置を引く表) |
| `services/` | `specResult` (`verifyProofBySpec` の結果を既存の表示が読む形へ写す純関数。写しは verify-cli と同じ shared の `projectSpecResult` / `projectExamBinding`), `proofEvents` (検査していない proof の events と本文を、読める形のときだけ返す), `FileSystemAccessService`, `FolderSyncManager`, `SyntaxHighlighter`, `TrustCalculator`, `tabTrust` (タブの材料から信頼度を求め、status に写す。結果パネルと一覧の両方が通る), `verdictHeadline` (最上部の整合性の文と時刻の文の選び方。#1441), `DiffService`, `ChartPreferencesService`, `LayoutPreferencesService` (枠の開閉の保存。#1442), `proofVerification` (shared への委譲アダプタ + 総合判定 / 保証入力の写像), `submissionReading` (提出物 (ZIP・JSON 単体・フォルダのファイルの一覧) を verifier で 1 回だけ読み、一覧の材料を取り出す。Worker が呼ぶ), `folderSubmission` (開いたフォルダに直接あるファイルの材料と、最後に付けた照合。#1281), `submissionScreenshots` (verifier の画像の照合を表示の形に写す), `screenshotImageUrl` (画像の表示用の URL を作る・解放する。#1284), `classMaterials` (授業の配布物の原本 `.tcclass` の読み込みと、照合のカードを出すかの決め方。照合は shared の `checkClassAttachments`。#1258) |
| `workers/` | `verificationWorker.ts` (Web Worker のメッセージ入出力のみ)、`verificationWorkerCore.ts` (メッセージ 1 件ごとの処理: 提出物の読み込み・proof の検証・提出物を手放す。検証は `services/proofVerification` と verifier へ) |
| `status/` | 開発者向けの状況ページ (`status/index.html` の入口。検証画面とは別。#1506)。[status-page.md](status-page.md) |

## データフロー

```
File Selection (drag&drop / FSA API)
  ├─ ZIP・JSON 単体 (#1264)・フォルダの中の ZIP (#1399。FileController.openZip から。行の置き場だけが違う)
  │   → FileController.processFile → VerificationQueue.readSubmission (バイト列を Worker へ)
  │   → workers/verificationWorkerCore (read) → services/submissionReading.readSubmissionInput
  │      ├─ @typedcode/verifier/legacy-view の readSubmissionWithDetail (1 回の読み込み・1 つの展開の予算で、
  │      │  proof・同梱ソース・画像・一覧に出すだけのファイルを読む。不変条件 9)
  │      ├─ checkSubmissionWithDetail (同梱ソースと画像の照合。提出物の単位で 1 回。不変条件 12)
  │      └─ container は Worker に残し、一覧の材料 (SubmissionReading) をメインスレッドへ返す
  │   → FileController.importReading (行・タブ・照合の結果・スクリーンショットを付ける)
  │   → proof を提出物の中の位置 (SubmissionRef) で VerificationQueue へ
  │   (授業の一覧 attachments.json もここでタブに付く。採点者が .tcclass を渡すと、FileController.loadClassPackageForTab が
  │    同じ提出物のタブをメインスレッドで照合する。再検証はしない。#1258)
  ├─ フォルダ (FSA) に直接あるファイル (#1281。不変条件 16)
  │   → FolderController → FileProcessor → FileController.addFolderFile (行・タブ・FolderSubmission の材料)
  │     → VerificationQueue (proof を送る)
  │   → ファイルが揃ったら FileController.settleSubmission → VerificationQueue.readSubmission (ファイルの一覧を Worker へ)
  │     → readSubmissionInput (ZIP と同じ) → 照合の結果・スクリーンショット・授業の一覧をタブに付ける
  └─ それ以外のファイル (平文) → FileProcessor → FileController
  → VerificationQueue (イベント数の少ない順。Worker が持つ提出物の proof は位置で指し、持たなければ proof を送る)
  → workers/verificationWorker.ts → verificationWorkerCore (verify)
     ├─ 提出物を持つ: verifySubmissionFileWithDetail → services/proofVerification.verifyToResultData
     └─ 持たない (フォルダの proof・Worker を作り直した後): services/proofVerification.runProofVerification
        (@typedcode/verifier の verifyProofWithDetail → verifyToResultData)
     どちらも中身は shared の verifyProofBySpec (不変条件 15。仕様の識別・metadata / chain / PoSW / finalHash / content / checkpoint /
     署名済み cp / sessionStartToken 突合・問題パッケージの束縛の合成は**すべて shared**。対応していない版は検査しない。
     問題パッケージは services/examPackageInput が中身で .tcexam / exam-package@2 に分けて読み、検証せずに渡す)
     ├─ services/specResult (shared の projectSpecResult) で既存の結果の形に写す = verify-cli と同じ判定
     │  (#218: package を渡したのに exam ブロックが無い proof は、黙って無視せず束縛の失敗にする)
     └─ runAnalysis (ADR-0009。advisory のみ・valid に不反映・失敗しても検証結果を落とさない)
  → VerificationController.handleComplete (タブ status を決める唯一の場所。services/tabTrust の結果から写す。同梱ソースと画像の照合をここで合流させる)
  → TabController.renderResult (tabTrust → TrustCalculator / deriveAssurance → verdictHeadline)
  → ResultPanel + charts (見えているパネルだけを描き、非表示のパネルはタブを表示したときに描く = charts/DeferredChartPanels。#1073 / #1077)
```

ネットワークには出ない (Workers の `/api` を呼ばない)。人間証明 (attestation) の `signature` は検証しない (検証 API は撤去済み。ADR-0017 / #340。export 前 attestation は #415 で署名自体をやめ、新しい proof は `'unsigned'`、旧 proof の HMAC 値は legacy として読むだけ)。

**Worker 内で検証を再合成しないこと** (#211)。過去にここでレイヤを組み直していたため、
`sessionStartToken` ↔ 署名 cp の sessionId 突合 (spec §6.3) が web だけ欠落し、`chainValid` に
署名 cp の失敗を畳み込んで整合性チップが誤って FAILED になっていた。web↔CLI の結論一致は
`services/__tests__/webCliParity.test.ts` (#216) が CI で固定する — verify-cli の `verifyProof` を
実際に呼んで `valid` / 三層保証 / exam 束縛 / スクショ集計 (tampered・chainOnly) を突き合わせるので、
片側だけ直すと落ちる。同じ内容の ZIP とフォルダの結論の一致 (画像・同梱ソース・読めない proof・上限) は `ui/__tests__/folderSubmissionParity.test.ts` (#212 / #1281) の担当。

## サイドバーの描き直し (#1079 / #1089 / #1090)

`Sidebar` は行・フォルダ・パスの表を変えるたびに一覧全体 (`#file-list`) を作り直す (検証の状態の更新は、その行の状態の部分だけを書き換える。下の「状態の更新は行の状態の部分だけを書き換える」)。ZIP・フォルダ・フォルダ内の ZIP の一括の読み込みや、一度に投入した複数のファイルでこれを 1 件ずつ行うと、N 件で N(N+1)/2 行を作る (200 ファイルの ZIP で 20,100 行)。そのため一括の読み込みは `Sidebar.beginBatch` / `batch` で包み、その間の描き直しを溜めて、開いている一括が無くなったときに 1 回だけ描く。包む場所は次の 4 つ。監視による 1 件ずつの追加・変更・削除は包まない。

| 包む場所 | 範囲 | await をまたぐか |
|---|---|---|
| `importFilesInOrder` (`ui/fileInput.ts`。`AppController.handleFilesSelected` = 選択ダイアログ・案内パネルへのドロップ・サイドバーへのドロップの共通の入口) | 投入した全件の取り込み | またぐ (1 件ずつ読み込んでは登録する) |
| `FileController.processFile` | 読み終えた ZIP・単体のファイルの登録 (同期部分)。投入から来たときは上の入れ子 | またがない |
| `FolderController.openFolder` | ルートの行から照合まで | またぐ (1 件ずつ読み込んでは登録する) |
| `FolderController.processZipWithinFolder` | 読み終えたフォルダ内の ZIP の登録 (同期部分)。フォルダを開くときは上の入れ子 | またがない |

- **状態はその場で登録し、描画だけを溜める**: 行・パスの表 (`getFileIdByPath` などが引く)・状態 (`updateFileStatus`) は一括の間も即座に変わる。描く材料を集めて終わりに `addFiles` で渡す作りにすると、読み込みの途中に届いた検証の完了や照合の結果を、後から古い pending で上書きする (行がまだ無い間の `updateFileStatus` は空振りする)。読み込みの途中でもパスで引ける必要がある (フォルダの照合・ZIP の取り込み直し)
- **一括の間、`#file-list` の DOM は状態より古い**: 行の DOM を直接触る処理 (`updateFileProgress` の進捗バー) は、行がまだ描かれていなければ空振りするが、値は状態に残るので最後の描画に出る。DOM を読んで判断する処理を足さない
- **提出物の一覧も同じ一括の終わりに 1 回だけ描く** (#1443): `Sidebar` が最後の一括を閉じたときに `onEntriesChange` を 1 回呼び、`SubmissionListController.sync` が行をそろえる。一括でない追加・削除では、描き直しのたびに呼ぶ
- **一括の間は次の検証を始めない** (`VerificationQueue.setHeld`。#1443): 理由は [verification.md](verification.md)
- **await をまたぐ一括は finally で閉じる**: 閉じ忘れると、以後のすべての描き直し (他の読み込み・検証の完了) が止まる。一括の数は Sidebar 全体で数えるので、開いている間は他の操作の描き直しも溜まる。そのため一括は読み取りを終えてから開き、await をまたぐのは読み込みと登録が交互に続く入口 (`importFilesInOrder` と `openFolder`) だけにする (複数のファイルの投入やフォルダを開いている間は、行の出現も他の操作の描き直しもそこまで溜まる)
- **利用者の操作は溜めない**: 行の選択 (`setActiveFile`) とフォルダの開閉 (`toggleFolder`) は一括の間でもその場で描く (そのときまでに登録した行もそこで描かれる)

`ui/__tests__/sidebarBatch.test.ts` (ZIP・フォルダ・複数のファイルの投入のそれぞれで、行の生成がファイル数に比例する・最後の一覧が 1 件ずつ描いた場合と同じ・途中の検証の完了が残る・読み取りの失敗で成功済みの行が消えない) と e2e `verify-web-sidebar-rows.spec.ts` (実ブラウザでの行の生成数。複数のファイルは `#file-input` から入れて `AppController` の配線も通す) が固定する。

### 状態の更新は行の状態の部分だけを書き換える (#1090)

検証の状態 (待ち・検証中・判定・キャンセル。`updateFileStatus`) が変わっても一覧全体は作り直さず、描かれているその行の状態の部分だけをその場で書き換える (状態の変わるたびに作り直すと、proof が N 個の ZIP の検証で検証中と判定の 2 回ずつ、延べ約 2N² 行を作る。200 個で 80,400 行)。行の要素は残るので、選択の印や他の行 (回っている検証中のアイコン) は触らない。進みだけの更新 (`updateFileProgress`) は前から進みのバーの幅だけを書き換えている。

- **状態で変わる表示は `paintFileStatus` に書く**: 行の状態の部分 (`data-status`・`.file-item-status` のクラスとアイコン・`verifying` の間だけの進みのバー) は、行を作るとき (`createFileItem`) と状態が変わったときの両方が `paintFileStatus` を通る。だから書き換えた行は、同じ状態で作り直した行と同じになる。状態で変わる表示を `createFileItem` に直接書くと、状態の更新で古いまま残る
- **フォルダの行は子の状態を出さない**: `createFolderItem` が出すのは件数 (直下のファイルと子フォルダの数) だけなので、状態の更新で祖先のフォルダ行は描き直さない。フォルダに子の状態から決まる表示 (集計・アイコン) を足すなら、状態の更新で祖先の行も追従させる
- **行が描かれていなければ何もしない**: 閉じたフォルダの中の行は描かれていないので書き換えない。状態は `files` に登録済みなので、フォルダを開いたときの描画に出る
- **一括の間は溜める**: 一括の読み込みの間は `#file-list` が状態より古い (まだ描いていない行がある) ので、状態の更新も描き直しを溜め、一括の終わりの描画に任せる (上の「状態はその場で登録し、描画だけを溜める」)
- 一覧全体の描き直しは、行・フォルダの追加と外し、行の選択 (`setActiveFile`)、フォルダの開閉で起きる。提出物が 1 件なら、最初に検証の済んだ proof は自動で開かれる (`openTabForFile` → `setActiveFile`。2 件以上なら提出物の一覧を出す。#1443) ので、ZIP を 1 つ入れて全件の検証が終わるまでに作る行は 2N 行 (最初の描画と、自動で開くときの描き直し)

`ui/__tests__/sidebarStatusUpdate.test.ts` (50 / 200 個の proof の ZIP の検証で行の生成が N 行・状態の更新ごとの一覧が全体を描き直した一覧と同じ・閉じたフォルダの中の行・一括の間の状態の更新) と e2e `verify-web-sidebar-status.spec.ts` (実ブラウザの検証で行の生成が 2N 行以下・終わった後の行が全体の描き直しの後と同じ) が固定する。
