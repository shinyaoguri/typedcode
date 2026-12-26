# packages/verifier — AGENTS.md

`@typedcode/verifier` は **proof 1 件と、提出物 (ZIP・proof の JSON 単体・フォルダ) を検証し、記録を再生する入口** (private。npm へはまだ出さない = #813。#811 段階 E・F / ADR-0054)。公式の CLI (`packages/verify-cli`) は提出物の入口 (`readSubmission` と `legacy-view` の `verifySubmissionWithDetail`) を通る (#1260)。公式の Web (`packages/verify`) は、ZIP (フォルダの中の ZIP も。#1399)・JSON 単体を検証 Worker が `legacy-view` の `readSubmissionWithDetail` で 1 回だけ読み、proof を 1 件ずつ `verifySubmissionFileWithDetail` で検証する (#1264)。Worker を作り直して container を失った proof だけ proof 1 件の入口 (`verifyProofWithDetail`) を通る。フォルダ (FSA) に直接あるファイルは、読み終えた一覧 (`SubmissionFile[]`) を同じ `readSubmissionWithDetail` に渡して照合し、proof は proof 1 件の入口で検証する (#1281)。

## 責務と境界

- **持つ**: options の検査、shared の仕様別の入口 (`verifyProofBySpec`) の呼び出し、結果の公開型への写し (`src/project.ts`)、総合判定 `decision` と `reasons` (`src/decision.ts`)、公式の信頼の値 (`officialTrustSnapshot`。`src/trust.ts`)、提出物を 1 回だけ読むこと (`src/readSubmission.ts`)、ファイルごとの結論への合流 (`src/submission.ts`)、記録の再生と共通イベントビュー (`src/replay.ts`・`src/replayEvents.ts`)
- **持たない**: 検証のロジック (版・仕様の識別、各検査、問題パッケージの束縛の検証は shared)、proof・同梱ソース・画像の選び方と照合 (shared の `readSubmissionProofs` / `matchSubmissionSources` / `checkScreenshotArtifacts` など)、監視とスクリーンショットの受理要件 (アプリが合流させる)、表示、分析

## 入口 (package.json の `exports`)

- `.` (`src/index.ts`): 公開の入口。値は `verifyProof`・`readSubmission`・`verifySubmission`・`SubmissionReadError`・`officialTrustSnapshot`・`VERIFIER_RESULT_SCHEMA`・`REGISTERED_SPECS` だけ (`publicSurface.test.ts` が一覧を固定)。`SubmissionContainer` は型だけ出す
- `./replay` (`src/replay.ts`): 記録の再生の公開の入口 (#1398)。値は `openReplay`・`verifyAndOpenReplay`・`openSubmissionReplays`・`REPLAY_VIEW_SCHEMA` だけ (`replay.test.ts` が一覧を固定)
- `./legacy-view` (`src/legacyView.ts`): 公式アプリの既存の表示が shared の結果 (`detail` 付き) と events を読むための移行期間用。`verifyProofWithDetail` は `verifyProof` と、`verifySubmissionWithDetail` は `verifySubmission` と同じ経路 (`runVerification` / `runSubmission`) を通る。`verifySubmissionWithDetail` だけが持つ口は 2 つ: `onFileResult` の 2 つ目の引数 (その proof の `detail` と、提出物の単位の照合) と、`onProofError` (proof 1 件の検証が投げても残りを続け、最後にその例外で reject する。CLI の #294 の振る舞いを保つため。#1260)。Web が proof を 1 件ずつキューに載せるための口 (#1264): `readSubmissionWithDetail` (`readSubmission` と同じ 1 回の読み込み・1 つの予算で、`include` が選ぶ表示だけのファイルも読む。証明の無い ZIP もファイルを返す)・`checkSubmissionWithDetail` (提出物の単位の照合。container ごとに 1 回)・`verifySubmissionFileWithDetail` (container の proof 1 件を `verifySubmission` と同じ手順で検証する)・`screenshotArtifactsOf` (照合した画像の一覧と本体)

## 重要な不変条件

1. **隠れた入力を持たない**: fetch も時計も使わない。信頼 (`trust`) と評価時刻 (`evaluationTime`) は必須の入力で、欠けていれば `TypeError`。既定の registry や現在時刻へ黙って落とさない (`options.test.ts`・`trust.test.ts`)
2. **「検証済み」を申告する口を作らない** (ADR-0054 §1): shared へ渡す context は `src/context.ts` の `toSpecContext` が名前を挙げた値だけで組む。options・policy・trust を spread しない (未知のキー `examBindingVerified` などが素通しになる。`options.test.ts`・`examBinding.test.ts`)
3. **公開の結果に仕様ごとの内訳 (`detail`) を入れない**。公開型は `src/types.ts` で名前を付けて定義し、shared の `Spec*` の型名を公開しない。欄と union が shared と両方向で一致することは `publicTypes.test.ts` (型の検査。`npm run typecheck` で落ちる) が見る
4. **`decision` は公式アプリの総合判定と同じ結論にする**: `accepted` ⇔ verify-cli の `valid` (スクリーンショット・同梱ソース・監視の要件を除く) ⇔ Web の `isOverallValid`。規則は `src/decision.ts` の `decide` の注記。一致は verify の `src/services/__tests__/webCliParity.test.ts`・`specWebCliParity.test.ts` が固定する
5. **`legacy-view` は公開の契約ではない**: #813 の配布物に入れない。段階 F・G でアプリを提出物の単位の検証へ切り替えたら縮める。公式の Web・CLI は proof の検証をこのパッケージ経由で行い、shared の `verifyProofBySpec` を直接呼ばない
6. **shared の記録側・UI・分析を公開入口から export しない** (`TypingProof`・`Fingerprint`・`runAnalysis` など)。依存は shared だけで、shared からは依存させない (値と型の一覧・依存の向きを `publicSurface.test.ts` が固定)
7. **1 つの提出物につき、ZIP の読み込みも展開の予算も 1 回だけ** (#1254): proof・同梱ソース・画像は、同じ `SubmissionEntries` から読む。表示だけのファイル (`readSubmissionWithDetail` の `include`) も同じ予算に載せる (#1264)。shared の `extract*FromZip` を並べて呼ばない (予算が別々になり、合計では上限を超える ZIP が通る。`readSubmission.test.ts`)
8. **`SubmissionContainer` は `readSubmission` だけが作る**: 同じ形の object は受けない。読めなかった証明を除いた中身を「読んだ提出物」として渡せると、不変条件 2 の申告の口になる (`verifySubmission.test.ts`)
9. **ファイルの結論には、同梱ソースの照合の失敗と画像の改ざんだけを合流させる**: `submissionSeverity` が `failure` のファイルと、改ざんされた画像 (`screenshots.tampered` が 1 以上) がある提出物の全ファイルは、受理できる proof でも `rejected` にする。どちらも `proof` の結果 (`integrity`) は変えない。欠けた画像 (`missing`)・記録だけの画像 (`chainOnly`) は警告で結論に入れず、受理の要件 (verify-cli の `--require-*`) も持たない。結論が verify-cli のファイルごとの `valid` と一致することは verify-cli の `submissionParity.test.ts` と、Web も含めて項目まで比べる verify の `src/ui/__tests__/submissionWorkerParity.test.ts` が固定する

10. **再生は「再現できていない」を黙って落とさない** (#1398): 適用できないイベントは位置と理由つきで止め、飛ばして続けるのは `allowPartial` を渡されたときだけ。飛ばした後と、対応していない版は、最後の文書が本文と一致しても `complete` にしない。1 イベントの適用の規則は shared の `replayStepOf` だけに置き、ここに書き起こさない (検証の内容再生とずれる)
11. **再生に「検証済み」を外から付けさせない** (#1398 / ADR-0054 §1・§3): 検証の結果を引数で受け取らない。`verifyAndOpenReplay` は、検証したのと同じ複製を開く。開いた後の再生は元の object を読まない

## よくある罠

- **shared に検査・コード・欄が増えたら公開型も足す**: 足さないと `publicTypes.test.ts` で typecheck が落ちる。`decision.ts` の `FAILURE_ORDER` も `satisfies Record<CheckName, true>` で全検査を列挙させてある (検査が増えたのに `fail` を見落とす事故を防ぐ)
- **`officialTrustSnapshot` は呼ぶたびに複製を返す**: 返した値を書き換えても shared の registry は変わらない。アプリがテスト鍵を差し込むときは、返した値の一覧を置き換える (registry を書き換えない)
- **画像の一覧 (manifest) の読み込みは失敗を握りつぶす**: shared の `readScreenshotArtifacts` は、一覧が読めないことを「壊れた一覧」に倒す。予算の超過と中断も例外に見えるので、`readSubmission` が読み終わりに予算と `signal` を確かめている。この確認を外さない
- **照合していないことを合格と書かない**: JSON 単体の `source`・`screenshots` と、画像の無い提出物の `screenshots` は `not-checked`。全ゼロの集計を返さない
- **mode は `full` / `fast` だけ**: アプリの `audit` は shared の中でも `full` と同じなので、アプリ側で `full` に写して渡す

## テスト

ユニットテストは `src/__tests__/` (vitest、node 環境)。書き方は [packages/shared/AGENTS.md](../shared/AGENTS.md) の「テスト規約」。fixture は shared の凍結 proof を読むだけで作り直さない (`src/__tests__/fixtures.ts`)。提出物の ZIP とフォルダは `src/__tests__/submissions.ts` がその場で組む。カバレッジの床は `vitest.config.ts` の `coverage.thresholds` ([ADR-0039](../../docs/adr/0039-raise-coverage-floors-in-dedicated-prs.md))。
