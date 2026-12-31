# packages/verify-cli — 試験の束縛・スクリーンショット・受理ポリシー

`--exam-package` / `--submitted-at`、スクリーンショットの検証、`--require-*` のフラグ (受理ポリシー)、`--class-package` (授業の教材の照合) を触るときに読む。[AGENTS.md](../AGENTS.md) から移した節で、終了コードなどの不変条件は AGENTS.md にある。

## 試験モード (ADR-0006) の検証

- `--exam-package <file.tcexam>` (任意): 指定すると shared の `verifyExamBinding` で署名→packageHash→root→内容ハッシュ→識別子照合→time-box まで完全検証する。**未指定でも** `proof.exam` のある proof は root 束縛 (自己完結) を検証し「package 未提供」を明示する
- **識別子は束縛合格時のみ検証済み** (#273): `CLIExamResult` の `examId` / `problemId` / `variant` は、束縛が合格したときだけ shared の `verifiedIds` (署名済み manifest 側の値) になり `identifiersVerified: true`。package 未提供・束縛失敗では proof の自己申告値のままで `identifiersVerified: false`、`Exam:` 行に `(self-reported)` を付ける。**検証済みに見せない**ことが不変条件で、表示値は従来どおり `safe()` を通す
- **監督コードなしの試験 (#1624 / ADR-1624)**: 仕様の結果の limitation `exam-start-not-bound` から `CLIExamResult.withoutProctorCode` を作り、`Proctor code: none` の行と案内を出す。`Root binding` の行には `T0` と書かない。exit code は変えず、`--result-json` にも項目を足さない (`temporal` が `exam-t0` にならない)
- `--submitted-at <ISO>` (任意): time-box の `withinWindow` 判定 (Moodle 提出時刻)。未指定なら window 表示のみ
- package 指定で束縛失敗は **exit 1**。exam 束縛のみ失敗時は出力ヘッダに束縛理由を出す (chain の成功メッセージを誤表示しない)
- **`--exam-package` を渡したら `exam` ブロックの無い proof も必ず束縛検証にかける** (#218)。呼び出し側で `proof.exam &&` を条件にすると、casual proof が何も検証されないまま exit 0 で通る (採点ゲートのサイレント無効化)。判定は shared の `projectExamBinding` が fail-closed (`reason: 'Proof has no exam block'`) で持つ。ZIP では per-proof に失敗させる (不変条件 3 と同型)
- **束縛が「対象外の proof」で落ちても `integrity` は落とさない**: これはゲートの誤用であって改ざんではない (ADR-0020 の語彙)。`deriveAssurance` へ渡す `exam.present` を固定値 `true` にしないこと
- `--submitted-at` は time-box (advisory) 専用。`--exam-package` 無しでは効かないので warning を出す (exit code は変えない)
- ロジックは全て shared (束縛は `verifyProofBySpec`、取込の形の確認は `parseExamPackageManifestResult`) に委譲。CLI は薄いラッパに留める。`.tcexam` の取込は理由つきの `parseExamPackageManifestResult` を使い、未知の `formatVersion` (新旧) と形式不正を出し分ける (null を返す旧 `parseExamPackageManifest` は使わない。#223)
- **対応していない版 (#223 / #995)**: 判定 (`support`) は shared の `verifyProofBySpec` が持つ。`supported` 以外は exit 1 で、`errorMessage` を `Error:` に出し、各検査の行は `FAIL` ではなく `NOT EVALUATED` にする (検査していないので改ざんとは言えない)。`failedCheck` は版・識別子の問題なら `version`、版は合うのに構造が合わない 1.2.0 なら `metadata` (shared の `unsupportedLayer`)。**自己申告の `proof.version` は生で stdout にも JSON にも出さず**、shared が正規化した `support.declared` だけを使う (shared AGENTS.md 不変条件 11)

- **新仕様 (typing-proof@2 / exam-package@2。#933・#1141)**: `--exam-package` は中身で形式を分ける (`kind` / `specVersion` を持てば新仕様で、`parseExamPackageV2` で形だけ確かめ、不正なら全体を exit 1。違う版は「対応していない版」と言い、壊れたファイルと分ける = #1403。読めなくても別の版で読み直さない)。束縛は新仕様の proof ごとに shared の `verifyProofBySpec` が 1 つの検査 (`problemBinding`) として行い、出力は `Binding: PASS / FAIL` の 1 行 (段ごとの合否は作らない)。出題者鍵は shared の `EXAM_AUTHORITY_KEYS`。**パッケージを渡したのに束縛しない組み合わせは失敗にする**: exam ブロックの無い proof (#218 と同じ)・legacy の proof に新仕様のパッケージ・新仕様の proof に `.tcexam` か別の版のパッケージ (`exam-package-malformed`)

## スクリーンショット検証 (#147)

- ZIP 入力のとき、`screenshots/manifest.json` の entry と画像バイト列を突合し、さらにチェーンの `screenshotCapture.imageHash` (改ざん不能な唯一の真正記録) との裏付けを検査する。判定は **shared の `summarizeScreenshotArtifacts` / `checkScreenshotImage`** (verify web と同一実装) — CLI 側で再実装しない
- **改ざん (tampered) は exit 1** (web の error 軸 / integrity failed と同じ結論)。欠損・chainOnly (チェーンに記録があるのに manifest に無い = 剥ぎ取り疑い) は warning のみで exit 非干渉
- チェーンが健全でスクショだけ改ざんのときは、出力ヘッダに改ざん枚数を出す (#217)。exam 束縛のみ失敗と同型で、chain の成功メッセージを `Error:` として誤表示しない (両方落ちたときは両方出す)
- JSON 単体入力は画像が無いので未検査 — 出力に `Screenshots: not checked` を明示する (overclaim 防止)
- サマリは ZIP 単位で一度だけ計算し全 proof に共有する (スクショはセッション単位で proof 横断)。`deriveAssurance` へは `screenshotsTampered` として渡る

## 監視証拠の要件 (#722 / ADR-0061)

- `--require-screenshots` / `--require-screen-share` (任意・boolean)。判定は shared の `summarizeMonitoringEvidence` / `evaluateMonitoringPolicy` / `applyMonitoringPolicy` に委譲し、CLI は ZIP の画像の判定 (`checkScreenshotArtifacts` の per-entry の結果) と proof のイベントを渡すだけ。**CLI に判定式を書かない**
- 要件は `AcceptancePolicy` ではなく `MonitoringPolicy` (材料の画像が proof の外にあり、shared の検証の入口に渡しても評価できないため。渡せる型にすると黙って通る)。違反は `verify.ts` が `policy.violations` に合流させ、`valid` と、監視の違反だけで落ちたときの `errorMessage` を作り直す。`resultJson.ts` の `failedCheck` は `policy` になる
- 画像は proof ごとに帰属させる (その proof のチェーンの imageHash だけ)。ZIP 単位の `screenshotSummary` (#147) は従来どおり proof 横断で、`tampered > 0` の exit 1 もそのまま
- 整合性が落ちた proof では要約も評価もしない (`policy.evaluated: false`。`monitoring` は付かない)
- 要件を立てなければ出力・`--result-json` の形を変えない。立てたときは `--- Acceptance policy ---` の `Applied:` にフラグが並び、`--- Monitoring ---` 節 (画像と共有の空白、離脱と撮影の間隔) が出る。共有の空白は報告だけで合否に効かない (#724 の後に閾値)
- 離脱と撮影の間隔 (`monitoring.observation`、#724) も報告だけ。shared が数えた値をそのまま並べ、警告の色・違反・exit に結びつけない。画面共有の記録が無い proof では行を出さない (共有していないのを「撮れなかった」と見せない)
- 監視の違反があるときは、不正の認定ではない旨の 1 行を添える (文言を消さない。#300)

## SEB の要件 (#1053 / ADR-0064)

- `--require-seb` (任意・boolean)。形は監視証拠の要件と同じ: 照合と判定は shared の `summarizeSebEvidence` / `applySebPolicy` (`sebEvidence.ts`。規則と code は [system-spec §6.4](../../../docs/system-spec.md#64-試験束縛検証-grader-adr-0006)) に委譲し、CLI は検証の結果・イベント・パッケージを渡したかどうかを渡すだけ。**CLI に照合の式を書かない**
- **一致以外はすべて違反**。照合の対象外 (仕様が記録しない・`--exam-package` が無い・束縛を確かめていない・パッケージが SEB を指定していない) も受理しない。渡し忘れや取り違えを「SEB で受けた」と読ませないため
- 違反は `policy.violations` に合流させる (監視証拠の違反の後)。整合性が落ちた proof では照合も評価もしない (`seb` は付かない)
- **問題束縛に落ちた proof** は、shared が受理ポリシーを評価しない (`policy.evaluated: false`) ので違反は空のまま。exit 1 は束縛の失敗が立て、`failedCheck` は `other` になる。照合できなかった理由は `seb.code` (`seb-binding-not-verified`) に残る。`exam` の無い proof にパッケージを渡したときは受理ポリシーを評価するので、同じ code が違反にも入る
- 要件を立てなければ出力・`--result-json` の形を変えない。立てたときは `Applied:` に `--require-seb` が並び、`--- SEB ---` 節 (code・件数) と `--result-json` の `seb` が出る
- **言いすぎない文言を消さない**: 一致には「SEB で受けた証明ではない」、記録の違反には「不正の認定ではない」の 1 行を添える。対象外の code には後者を付けない (受験者の記録の話ではない)
- 記録の URL とハッシュは受験者が書ける値で、shared が結果に入れない。出力に足さない

## 入力条件の要件 (#1324 / ADR-1017)

- `--require-input-conditions` (任意・boolean)。形は SEB の要件と同じで、照合と判定は shared の `summarizeInputConditions` / `applyInputConditionsPolicy` (`inputConditions.ts`。規則と code は [system-spec §6.4](../../../docs/system-spec.md#64-試験束縛検証-grader-adr-0006)) に委譲する。**CLI に照合の規則を書かない**
- **SEB の要件との違いは 2 つ**: 指定なしと許可は違反にしない (破る条件が無い)。`--exam-package` と照合できた proof には、要件を立てなくても `--- Input conditions (advisory) ---` 節と `--result-json` の `inputConditions` を出す (採点者が条件と記録を見比べる材料。合否には効かない)
- 照合できない理由 (`input-*`) は、要件を立てたときだけ出す。立てていない採点者には関係が無い
- 違反は `policy.violations` に SEB の違反の後で合流させる。整合性が落ちた proof・問題束縛に落ちた proof の扱いは SEB の要件と同じ
- **言いすぎない文言を消さない**: 記録の違反には「不正の認定ではない」の 1 行を添える。照合できない code には付けない (受験者の記録の話ではない)

## 受理ポリシー (ADR-0043)

- 4 つの opt-in 要件を受理ポリシーとして評価する: `--require-root-anchor` (`root-anchor-missing`) / `--require-anchor-density` (`anchor-density-sparse`) / `--require-signed-checkpoints` (`signed-checkpoints-missing`) / `--require-final-anchor` (`terminal-anchor-missing`。未署名の末尾の件数つき)。判定は shared の `evaluateAcceptancePolicy` (shared の仕様ごとの検証器が呼ぶ) に委譲し、CLI はフラグを通すだけ。**CLI に判定式を書かない**
- 結果は整合性 (`integrityValid`) と違反 (`policy.violations`) に分かれて返る。総合 `valid` (= exit code) は `integrityValid && violations が空`。整合性が落ちた proof ではポリシーを評価しない (`policy.evaluated: false`)
- 出力は、フラグを 1 つでも立てたときだけ `--- Acceptance policy ---` 節を出す。**フラグ無しの出力は変えない** (既定のポリシーは空 = 従来どおりの結論。不足は warning のまま)。`--analysis-json` の各要素にも `policy` を載せる。`--analysis-bundle` (Tier A) には載せない (content-free な派生物で、ポリシーは採点側の設定)
- 違反した proof も、他の入力の検証と `--analysis-*` / `--extract-sources` を止めない (不変条件 6 の経路)
- time-box (`--submitted-at`) と LMS の受領時刻はポリシーに入れない (ADR-0013 の advisory のまま)
- `--require-final-anchor` は #236(b) (署名 token の再取得) の着地前は、短時間の試験以外で常用しない (README に明記)

## アンカー密度 gate (ADR-0016)

- `--require-anchor-density` (任意・boolean): 署名 cp が「主張したイベント数 / 経過時間」に対して**疎**な proof を **exit 1** にする (採点向け opt-in)。既定は warning のみで `Anchoring` 行の下に `! Anchoring is sparse …` を出す
- 判定は shared の受理ポリシー (ADR-0043、`anchor-density-sparse`) に委譲。CLI は `verifyProofBySpec` の `policy` にフラグを通すだけ。閾値 (cadence×5) は shared の `computeDensity` が単一ソース。密度不足は `signedCheckpoints.valid` を落とさない (Anchoring 行は `VERIFIED` + `! Anchoring is sparse`、Acceptance policy 節に違反)。cp が 0 件の proof は対象外 (`density: null`)。cp の存在を求めるのは `--require-signed-checkpoints`
- 末尾 1 個の署名 cp で長いチェーンをアンカーする手口を捕捉する (`coverageRatio` は 1.0 でも疎)。**非破壊** (proof フォーマット不変)

## root アンカー gate (ADR-0017)

- `--require-root-anchor` (任意・boolean): root がサーバアンカーされていない (`sessionStartToken` 無し = オフライン劣化 / 旧 proof) proof を **exit 1** にする (採点向け opt-in)。既定は warning のみで `Root anchor: unanchored` を出す。token はあるが検証できない proof (`rootAnchorFailure`、#329) は既定で exit 1 (整合性は落とさない) で、`Root anchor: UNTRUSTED (<理由>)` を出す (`no session start token` と出さない。keyId は `safe()` を通す)。gate を立てていても Error 行は token の失敗理由を優先する。**exam proof の免除は束縛が検証済み (`--exam-package` を渡し、束縛の検証に合格) のときのみ** (#131) — 自己申告の exam ブロックだけでは gate を回避できない
- 判定は shared の `verifyProofBySpec` に委譲 (受理ポリシーの `root-anchor-missing`。ADR-0043)。束縛の検証も入口が行い、CLI は問題パッケージを渡すだけ (「検証済み」と申告する口は無い。#995)。`sessionStartToken` の無い 1.2.0 の proof は `rootAnchored:false` で受理する (要件を立てなければ)

## 授業の教材の照合 (#1258 / ADR-0715)

- `--class-package <file.tcclass>` (任意): 授業・課題の配布物の原本 (`readClassPackage` が読めるもの)。読めなければ全体を exit 1 にする (`--exam-package` と同じ)。照合は shared の `checkClassAttachments` に委譲し、CLI は提出物 (`readSubmission` の `classAttachments`) と原本を渡して表示するだけ
- **照合は参考で、合否に入れない**: `valid`・`summary`・終了コードを変えない。一覧は学生のエディタの自己申告なので、`match` でも受理の条件にしない。照合の節は proof の合否の後に `--- Class materials (advisory) ---` として出し、`--result-json` の要素に `classMaterials` を足す
- 補助の指定 (`tcclass/3`。#1315) の照合も同じ節の `Typing aids:` の行に出す。コードは shared の `checkTypingAssist` が決め、CLI は文にするだけ。違いは先頭 5 件まで並べる
- SEB の指定 (`tcclass/4`。#1639) の照合も同じ節の `SEB:` の行に出す。コードは shared の `withClassSebEvidence` が決める。**`--require-seb` の材料にはしない** (原本に署名も束縛も無い)。要件の結果の `seb` とは別の `classMaterials.seb` に入れ、記録の URL とハッシュは出さない。位置は先頭 5 件まで並べる
- 渡さなければ出力・`--result-json` の形を変えない (照合もしない)
- 一覧から来る文字列 (問題 ID・教材と生成物の名前) は未信頼なので `safe()` を通す (不変条件 4)
- 検証の例外で止まった proof・読めなかった proof には照合を出さない (照合は proof の中の雛形の記録を読むため)
