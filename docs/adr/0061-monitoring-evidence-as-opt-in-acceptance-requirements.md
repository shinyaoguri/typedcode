# ADR-0061: 監視証拠の不足を、proof ごとに帰属させた opt-in の受理要件にする

- **Status**: Accepted
- **Date**: 2026-12-10
- **Deciders**: @shinyaoguri
- **PR / Commit**: (#722 を閉じる PR)

## Context

画面共有と撮影の記録は、検証の結論に効くのが「画像の改ざん」(exit 1) だけで、それ以外は warning (CLI) と表示 (Web) にとどまっていた ([#722](https://github.com/shinyaoguri/typedcode/issues/722))。

- 再現 A: 試験で画面共有を断り (optOut のイベントあり・画像 0 枚)、正しい試験パッケージと ADR-0043 の 4 つの受理フラグで検証すると exit 0
- 再現 B: 撮影イベントを含む proof の ZIP から `screenshots/` (manifest と画像) を除き、イベントは残したまま検証すると exit 0 (chainOnly の warning だけ)

exit code だけを見る採点運用では、この不足を見落とす。一方で、#300 / ADR-0043 は「不受理は要求された証拠水準に届かないという検証結果で、受領・保存・救出を拒むことではない」「厳格化は採点者の opt-in に限る」と決めている。2026-12-10 の決定 (#722 のコメント) で次が確定した。

- 要件は verify-cli の opt-in のオプションで指定する。exam-package@1 の core はキー集合が固定 (ADR-0053) なので、問題パッケージには載せない
- 要件は「チェーンが要求する画像がそろい改ざんが無い」と「試験の区間で画面共有の記録が続いている」の 2 つに分ける
- 共有の空白をどこまで許すかは #724 の実測の後に決める。それまでは空白を理由つきで報告するだけにする
- 既定は今の warning のまま、Web は表示だけ。配慮が要る受験者には、採点者がこの要件を使わないことで対応する

ADR-0043 の受理ポリシーは「検証済みの proof の値」だけを材料にしていた。監視の要件は、proof の外にある未署名の材料 (ZIP の画像と manifest) を使い、しかもその材料は proof 横断 (撮影はセッション単位で、全タブのチェーンに記録される) である。帰属の決め方と、閾値を保留したまま何で落とすかの線引きが新しく要るので、ADR-0043 の追記ではなく別の判断として残す。

## Considered Options

### Option A: ADR-0043 の `AcceptancePolicy` に 2 つの要件を足し、`verifyProofFile` で評価する
- Pros: 受理の要件が 1 つの型にまとまる。
- Cons: `verifyProofFile` / `verifyProofBySpec` は ZIP の画像を持たない。渡せる型にすると、画像を渡さずに要件だけ立てた呼び出しが黙って通る (fail-open)。

### Option B: 要件を別の型 (`MonitoringPolicy`) にし、shared の純関数で評価して `policy.violations` に合流させる
- Pros: 画像を持つ呼び出し側 (verify-cli) だけが評価でき、`verifyProofFile` に渡しても型で弾ける。違反は ADR-0043 と同じ `policy.violations` の code で出るので、`--result-json` の `failedCheck: policy` や exit code の意味は変わらない。
- Cons: `AcceptancePolicyResult` に「監視の要件を立てたか」(`monitoringApplied`) の欄が増える。

### Option C: 問題パッケージ (exam-package) に監視の要件を書く
- Pros: 試験ごとの条件を出題者が配れる。
- Cons: exam-package@1 の core はキー集合が完全一致の検査で、新しい版が要る (ADR-0053)。決定で外した。

## Decision

**Option B** を採る。

1. shared の `monitoringEvidence.ts` に、proof 1 件分の監視証拠の要約 `summarizeMonitoringEvidence` と、違反を列挙する `evaluateMonitoringPolicy`、受理ポリシーの結果へ合流させる `applyMonitoringPolicy` を置く。verify-cli と verify (Web) は同じ要約を使う。
2. **材料はその proof の検証済みチェーン**。画像の真正な記録は `screenshotCapture.imageHash`、共有の記録は `screenShareStart` / `screenShareStop` / `screenShareOptOut`。自己申告の `proof.mode` や manifest の存在そのものは使わない。整合性が落ちた proof では要約も評価もしない (ADR-0043 決定 3)。
3. **帰属は proof ごと**: ZIP の画像は、その proof のチェーンが記録した imageHash に当たるものだけをその proof の証拠に数える。別の proof のチェーンにしか無い画像で、この proof の欠けを埋めない。画像 1 枚の存在で試験全体を監視済みとしない。JSON 単体の入力は「検査できない」として「撮影 0 件」と分ける。
4. 要件と違反の code:
   - `--require-screenshots`: `screenshots-not-inspectable` (JSON 単体) / `screenshots-not-recorded` (チェーンに撮影が 0 件) / `screenshots-missing` (チェーンが記録した画像が manifest か ZIP に無い。件数と manifest の有無つき) / `screenshots-tampered` (帰属した画像のハッシュ不一致。件数つき)
   - `--require-screen-share`: `screen-share-not-recorded` (共有の開始が 1 件も無い) / `screen-share-opted-out` (共有なしを選び、開始が 1 件も無い)
5. **共有の空白は報告だけ**: 区間は `examOpened` (無ければ最初のイベント) から最後のイベントまで。共有していない区間を、理由 (`before-start` / `stopped` (停止の理由は allowlist で丸める) / `opted-out`) と長さつきで `monitoring.screenShare.gaps` に並べる。違反にするのは共有の記録が 1 件も無い proof だけで、途中の停止・再開までの空白・途中の optOut では落とさない。
6. 既定は off で、立てなければ出力も `--result-json` の形も変えない。Web は `summarizeMonitoringEvidence` の値を「監視の記録」の行に表示するだけで、タブの status や `valid` には効かせない (ADR-0043 決定 6)。同じ材料から CLI と Web が同じ要約を出すことはパリティテストが固定する。
7. **共有の開始は、共有中に作ったタブにも載せる** (#978): class / exam は起動時の選択ダイアログで共有を始めてからタブを作るので、開始の記録が無いと `--require-screen-share` が正直な提出を落とす。editor は、記録先の callback より前に始まった共有の開始を callback を付けた後 (起動時の opt-out と同じ Phase 5.5) に 1 回だけ記録し、`screenShareStart` をセッションのスナップショット (#405) として後から作るタブへ流し直す。流し直すのは**共有中の間だけ**: `screenShareStop` と `screenShareOptOut` でスナップショットから消し (止まった共有を後のタブで「共有中」に見せない)、開始は opt-out を消す (opt-out と排他)。授業の方針でスクリーンショットをやめたときも消す。
8. CLI と Web の材料をそろえる: 画像の入力は shared の `toMonitoringScreenshotInput` だけで組み、`manifestPresent` は「manifest が 1 件以上の entry を挙げていたか」とする (Web は manifest が無いのと空なのを区別できないため、CLI もそれに合わせる)。要約を出す条件は両方とも shared の `integrityValid` (token・署名 cp の失敗を含む整合性) が通ったときだけ。
9. 違反は不正の認定ではない。CLI は監視の違反があるとき、その旨と「提出物は保存・検証されている。学生と確かめる」を 1 行添える。

## Consequences

### Positive
- 採点者は、監視を前提にした試験で再現 A / B を exit 1 にできる。`--result-json` の `failedCheck: policy` と code で、改ざん (`integrityValid: false`) と分けて読める。
- 剥ぎ取り・manifest 欠損・一部欠損・改ざん・未撮影・拒否・JSON 単体が別の code / 件数になり、proof ごとに帰属する。

### Negative / Trade-offs
- 共有の空白は今は合否に効かない。共有を始めて数秒で止めた proof も `--require-screen-share` を通る (空白は `--- Monitoring ---` と `--result-json` の `monitoring` に出る)。
- クライアントが初めから観測を偽る (撮影の記録そのものを作り話にする) 残余リスクは、この要件では塞がらない。要件が確かめるのは「チェーンに記録された監視の記録と、提出された画像の対応」まで。
- `--require-screenshots` は JSON 単体の入力を常に落とす。監視を求める試験では ZIP を提出物の単位にする運用が前提になる。

### Follow-ups / 残課題
- #724 の実測の後に、空白の許容値を決めて違反に足す (そのときはこの ADR を改訂する)。
- 試験中に共有できなかった受験者は、提出を救出して教員が確認する手順で扱う (ADR-0042 の救出は監視の成否に依存しない)。

## References

- 実装: [`packages/shared/src/monitoringEvidence.ts`](../../packages/shared/src/monitoringEvidence.ts)、[`packages/shared/src/screenshotVerification.ts`](../../packages/shared/src/screenshotVerification.ts) `checkScreenshotArtifacts`、[`packages/verify-cli/src/verify.ts`](../../packages/verify-cli/src/verify.ts)、[`packages/verify/src/services/screenshotSummary.ts`](../../packages/verify/src/services/screenshotSummary.ts) `summarizeTabMonitoring`
- テスト: [`packages/shared/src/__tests__/monitoringEvidence.test.ts`](../../packages/shared/src/__tests__/monitoringEvidence.test.ts)、[`packages/verify-cli/src/__tests__/cliMonitoringPolicy.test.ts`](../../packages/verify-cli/src/__tests__/cliMonitoringPolicy.test.ts)、[`packages/verify/src/services/__tests__/monitoringParity.test.ts`](../../packages/verify/src/services/__tests__/monitoringParity.test.ts)、[`packages/e2e/tests/verify-cli-monitoring.spec.ts`](../../packages/e2e/tests/verify-cli-monitoring.spec.ts)
- 関連 ADR: [ADR-0042](0042-rescue-code-before-proof.md) / [ADR-0043](0043-acceptance-policy-separated-from-integrity.md) / [ADR-0053](0053-versioned-verification-contracts.md)
- 関連 issue: #722、#978 (起動時の共有の開始)、#724 (空白の実測)、#300 (保全と受理の分離)、#147 / #213 (スクリーンショットの検証と剥ぎ取り)
