# packages/verify — ディレクトリとデータフロー

どこに何があるかと、ファイルの投入から結果の表示までの流れ。[AGENTS.md](../AGENTS.md) から移した節。

## ディレクトリ一覧

| ディレクトリ | 役割 |
|---|---|
| `ui/` | `AppController`, `TabBar`, `ActivityBar`, `StatusBarUI`, `ResultPanel`, `Sidebar`, `AnalysisReportCard` (ADR-0009 の advisory 表示。打鍵動態の旧 `TypingPatternCard` はここに統合済み), `ProcessSummaryCard` (W3 プロセス要約), `ChartEventSelector` |
| `ui/controllers/` | `VerificationController`, `TabController`, `FileController`, `FolderController`, `ChartController` |
| `state/` | `VerificationQueue`, `UIStateManager`, `VerifyTabManager`, `ChartState` |
| `charts/` | `TimelineChart`, `MouseChart`, `IntegratedChart`, `SeekbarController` (Chart.js), `DeferredChartPanels` (表示しているパネルだけを描き、非表示のパネルはタブを表示したときに描く。#1073 / #1077), `typingSpeedSeries` (統合グラフとタイムラインが共有する速度の系列), `eventIndexLookup` (点からイベント列の位置を引く表) |
| `services/` | `specResult` (`verifyProofBySpec` の結果を既存の表示が読む形へ写す純関数。写しは verify-cli と同じ shared の `projectSpecResult` / `projectExamBinding`), `proofEvents` (検査していない proof の events を、読める形のときだけ返す), `FileSystemAccessService`, `FolderSyncManager`, `SyntaxHighlighter`, `TrustCalculator`, `DiffService`, `ChartPreferencesService`, `proofVerification` (shared への委譲アダプタ + 総合判定 / 保証入力の写像) |
| `workers/` | `verificationWorker.ts` (Web Worker のメッセージ入出力のみ。検証は `services/proofVerification` へ) |

## データフロー

```
File Selection (drag&drop / FSA API)
  → FileProcessor (JSON / ZIP)
  → 形式判定 (single / multi: タブ毎に独立 proof)
  → VerificationController → VerificationQueue
  → workers/verificationWorker.ts (Web Worker。メッセージ入出力のみ)
  → services/proofVerification.runProofVerification (不変条件 15)
     ├─ shared の verifyProofBySpec (仕様の識別・metadata / chain / PoSW / finalHash / content / checkpoint /
     │  署名済み cp / sessionStartToken 突合・問題パッケージの束縛の合成は**すべて shared**。対応していない版は検査しない。
     │  問題パッケージは services/examPackageInput が中身で .tcexam / exam-package@1 に分けて読み、検証せずに渡す)
     ├─ services/specResult (shared の projectSpecResult) で既存の結果の形に写す = verify-cli と同じ判定
     │  (#218: package を渡したのに exam ブロックが無い proof は、黙って無視せず束縛の失敗にする)
     └─ runAnalysis (ADR-0009。advisory のみ・valid に不反映・失敗しても検証結果を落とさない)
  → VerificationController.handleComplete (タブ status を決める唯一の場所)
  → TabController.renderResult (TrustCalculator / deriveAssurance)
  → ResultPanel + charts (選択中のパネルだけを描き、非表示のパネルはタブを表示したときに描く = charts/DeferredChartPanels。#1073 / #1077)
```

ネットワークには出ない (Workers の `/api` を呼ばない)。人間証明 (attestation) の `signature` は検証しない (検証 API は撤去済み。ADR-0017 / #340。export 前 attestation は #415 で署名自体をやめ、新しい proof は `'unsigned'`、旧 proof の HMAC 値は legacy として読むだけ)。

**Worker 内で検証を再合成しないこと** (#211)。過去にここでレイヤを組み直していたため、
`sessionStartToken` ↔ 署名 cp の sessionId 突合 (spec §6.3) が web だけ欠落し、`chainValid` に
署名 cp の失敗を畳み込んで整合性チップが誤って FAILED になっていた。web↔CLI の結論一致は
`services/__tests__/webCliParity.test.ts` (#216) が CI で固定する — verify-cli の `verifyProof` を
実際に呼んで `valid` / 三層保証 / exam 束縛 / スクショ集計 (tampered・chainOnly) を突き合わせるので、
片側だけ直すと落ちる。スクショの**読込経路** (ZIP vs フォルダ) の一致は `screenshotParity.test.ts` (#212) の担当。
