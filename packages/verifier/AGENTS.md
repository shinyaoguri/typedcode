# packages/verifier — AGENTS.md

`@typedcode/verifier` は **proof 1 件を検証する入口** (private。npm へはまだ出さない = #813。#811 段階 E / ADR-0054)。公式の Web (`packages/verify`) と CLI (`packages/verify-cli`) は proof の検証をここ経由で行う。

## 責務と境界

- **持つ**: options の検査、shared の仕様別の入口 (`verifyProofBySpec`) の呼び出し、結果の公開型への写し (`src/project.ts`)、総合判定 `decision` と `reasons` (`src/decision.ts`)、公式の信頼の値 (`officialTrustSnapshot`。`src/trust.ts`)
- **持たない**: 検証のロジック (版・仕様の識別、各検査、問題パッケージの束縛の検証は shared)、スクリーンショット・同梱ソース・監視の判定 (アプリに残る)、表示、分析

## 入口 (package.json の `exports`)

- `.` (`src/index.ts`): 公開の入口。値は `verifyProof`・`officialTrustSnapshot`・`VERIFIER_RESULT_SCHEMA`・`REGISTERED_SPECS` だけ (`publicSurface.test.ts` が一覧を固定)
- `./legacy-view` (`src/legacyView.ts`): 公式アプリの既存の表示が shared の結果 (`detail` 付き) と events を読むための移行期間用。`verifyProof` と同じ経路 (`runVerification`) を通る

## 重要な不変条件

1. **隠れた入力を持たない**: fetch も時計も使わない。信頼 (`trust`) と評価時刻 (`evaluationTime`) は必須の入力で、欠けていれば `TypeError`。既定の registry や現在時刻へ黙って落とさない (`options.test.ts`・`trust.test.ts`)
2. **「検証済み」を申告する口を作らない** (ADR-0054 §1): shared へ渡す context は `src/context.ts` の `toSpecContext` が名前を挙げた値だけで組む。options・policy・trust を spread しない (未知のキー `examBindingVerified` などが素通しになる。`options.test.ts`・`examBinding.test.ts`)
3. **公開の結果に仕様ごとの内訳 (`detail`) を入れない**。公開型は `src/types.ts` で名前を付けて定義し、shared の `Spec*` の型名を公開しない。欄と union が shared と両方向で一致することは `publicTypes.test.ts` (型の検査。`npm run typecheck` で落ちる) が見る
4. **`decision` は公式アプリの総合判定と同じ結論にする**: `accepted` ⇔ verify-cli の `valid` (スクリーンショット・同梱ソース・監視の要件を除く) ⇔ Web の `isOverallValid`。規則は `src/decision.ts` の `decide` の注記。一致は verify の `src/services/__tests__/webCliParity.test.ts`・`specWebCliParity.test.ts` が固定する
5. **`legacy-view` は公開の契約ではない**: #813 の配布物に入れない。段階 F・G でアプリを提出物の単位の検証へ切り替えたら縮める。公式の Web・CLI は proof の検証をこのパッケージ経由で行い、shared の `verifyProofBySpec` を直接呼ばない
6. **shared の記録側・UI・分析を公開入口から export しない** (`TypingProof`・`Fingerprint`・`runAnalysis` など。`publicSurface.test.ts`)

## よくある罠

- **shared に検査・コード・欄が増えたら公開型も足す**: 足さないと `publicTypes.test.ts` で typecheck が落ちる。`decision.ts` の `FAILURE_ORDER` も `satisfies Record<CheckName, true>` で全検査を列挙させてある (検査が増えたのに `fail` を見落とす事故を防ぐ)
- **`officialTrustSnapshot` は呼ぶたびに複製を返す**: 返した値を書き換えても shared の registry は変わらない。アプリがテスト鍵を差し込むときは、返した値の一覧を置き換える (registry を書き換えない)
- **mode は `full` / `fast` だけ**: アプリの `audit` は shared の中でも `full` と同じなので、アプリ側で `full` に写して渡す

## テスト

ユニットテストは `src/__tests__/` (vitest、node 環境)。書き方は [packages/shared/AGENTS.md](../shared/AGENTS.md) の「テスト規約」。fixture は shared の凍結 proof を読むだけで作り直さない (`src/__tests__/fixtures.ts`)。カバレッジの床は `vitest.config.ts` の `coverage.thresholds` ([ADR-0039](../../docs/adr/0039-raise-coverage-floors-in-dedicated-prs.md))。
