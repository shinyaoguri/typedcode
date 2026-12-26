# packages/verify-cli — 分析層・三層保証・プロセス要約・操作の記録・署名の受領の出力

`--- Analysis (advisory) ---`・`--- Assurance ---`・`--- Process summary ---` の出力と、`--analysis-*` / `--result-json` / `--aggregate-bundle` / `--analyzer` を触るときに読む。[AGENTS.md](../AGENTS.md) から移した節。

## 分析層の出力 (ADR-0009)

- 検証 (`--- Checks ---`) と**直交する advisory** を `--- Analysis (advisory) ---` セクションに出す。判定ではない (**exit code には一切影響させない** — ここを破ると ADR-0009 の直交性が壊れる)
- 各 signal は severity (`INFO`/`NOTICE`/`REVIEW`) + summary + **evidence (event index)** を出す。evidence は人間が当該イベントを検分するためのリンクで ADR-0009 上必須
- `--analysis-json <out.json>` (任意): 全 proof 分の `{filename, valid, policy, analysis, coverageIntervals}` を JSON でファイル出力する (`policy` は受理ポリシーの結果。ADR-0043)。`coverageIntervals` (#1019) は shared の `summarizeCoverageIntervals` の結果をそのまま全区間載せる。サーバの時刻を含むので `analysis` には入れず、`--analysis-bundle` / `--aggregate-bundle` に出さない。テキスト出力に書くのは、集計に失敗したときの 1 行だけ。分析器の評価ハーネス / コホート集計の機械可読な入口 (Phase 8 W5)。advisory のみで exit code 非干渉
- `--result-json <out.json>` (任意, #588): 入力ごと・proof ごとの検証の結論 `{filename, valid, integrityValid, failedCheck, errorMessage, rootAnchored, temporal, policyViolations, spec, languageHistory}` を JSON でファイル出力する (`spec` / `languageHistory` は #933 で足した。検証に使った仕様 `legacy-typing-proof@1.2.0` / `typing-proof@1` / `typing-proof@2` と、新仕様の言語の切り替えの履歴 `[{sequence, language}]`。選べなかった入力の `spec` と、legacy・導けなかった proof の `languageHistory` は null で、読めなかった入力には付かない)。検査を実施した proof には `recordedOperations` (下の「操作の記録」の値そのもの。#1145) も付き、**検索語と置換の文字列 (利用者が入れた値) をそのまま含む**。`checkpointReceipts` (下の「署名チェックポイントの受領」の値そのもので、区間は全件。#1147) も同じ条件で付く。**対応していない版・仕様と構造不正の入力にだけ `support` が付く** (#995): `{status, code, declared}` (`status` は `unsupported` / `malformed`、`declared` は正規化した自己申告)。e2e が stdout の文言ではなく **「どの検査で落ちたか」(`failedCheck`)** を assert するための口。`failedCheck` は `resultJson.ts` の純関数 `deriveFailedCheck` が `FullVerificationResult` のフィールドから導く列挙 (`unreadable` / `version` / `root` / `metadata` / `chain` / `finalHash` / `checkpoint` / `content` / `rootAnchor` / `sessionToken` / `policy` / `other`。valid は null)。複数の検査が同時に落ちたときは、`deriveFailedCheck` の**診断の優先順位**で代表 1 つを選ぶ (version → root / metadata → chain・finalHash・checkpoint・content → rootAnchor → sessionToken → 署名 cp → policy → other。定義は `resultJson.ts` のコメント、固定は `resultJson.test.ts` の `... beats ...` / `... wins over every other failure`)。**検査の実行順で最初に落ちたものでも、`errorMessage` の先頭の文言と同じものでもない** (例: nonce の書き換えは `errorMessage` がハッシュ不一致の文言で `failedCheck` は `root`。token の失敗は Layer 1 で決まるがチェーンの失敗より後に選ぶ)。優先順位は `errorMessage` の順 (shared の `verificationError`) に沿わせてあるので、shared の順を変えたら `resultJson.ts` と `resultJson.test.ts` も直す。`--analysis-json` と違い読めなかった入力 (ZIP 内の壊れた proof・未対応拡張子・検証中の例外) も `unreadable` で載る。`valid` は CLI の gate 込みの総合 (exit code の元と同じ値)、`integrityValid` は受理ポリシーと gate を足す前の shared の値。advisory のみで exit code 非干渉
- `--analysis-bundle <out.json>` (任意, ADR-0024 Tier A): 全 proof 分の **content-free な派生バンドル** `{filename, schema, notice, integrityValid, processSummary, analysis, assurance}` を出力する。**events / ソース / fingerprint を含まない** (Tier A)。ただしファイル名・`reflectionNotes`・分析器の自由記述を含むので**授業内レビュー用で学外へ共有しない** (README に開示。ADR-0024 Amendment)。ファイル名は外さない (既存の採点運用)。コホート基準 (ADR-0025) の入力フォーマット。組み立ては shared の `buildAnalysisBundle` に委譲 (CLI は result の content-free な派生物を渡すだけ)。advisory のみで exit code 非干渉。`integrityValid` は **gate 込みの総合 valid ではなく `assurance.integrity !== 'failed'`** (`toBundleIntegrityValid`, #219) — 契約は「整合性検証を通ったか」で、ADR-0031 の `'partial'` (検査を省略した) を失敗に潰さない
- `--aggregate-bundle <out.json>` (任意, ADR-0024 Tier S, #304): 全 proof 分の集計バンドルを出力する。中身は shared の `toAggregateBundle` が Tier A から **allowlist で 1 項目ずつ**書き出した数値とカテゴリだけ。**`filename` を足さない** (Tier A と違う。ZIP のエントリ名に学籍番号や氏名が入りうる)。CLI 側で spread や項目の追加をしない — 出す項目を変えるときは shared の `aggregateBundle.ts` と ADR-0024 Amendment を直す。`cliAggregateBundle.test.ts` が、外部 analyzer・ファイル名・reflectionNote に詰めた `SECRET-*` の不在と、入力の sha256 が変わらないことを実プロセスで固定する。advisory・exit code 非干渉
- `--analyzer <module>` (任意・反復可) / `--no-default-analyzers` (ADR-0023 / プラットフォーム方針): 採点者/研究者の**外部 Analyzer** (ADR-0009 契約を default / `analyzer` / `analyzers` で export する ES モジュール) を**フォークせず**差し込む。既定では同梱分析器に**追加**、`--no-default-analyzers` で既定を外して外部のみ。読込は `src/analyzers.ts` の `loadExternalAnalyzers` (動的 import + 契約バリデーション + 重複 id 拒否) で、**分析ロジックは外部モジュール側**。`runAnalysis(input, analyzers)` に渡すだけ。advisory のみで exit code 非干渉。**注意**: 任意モジュールを動的 import する = 任意コード実行。信頼できるモジュールのみ
- 分析ロジックは shared の `runAnalysis` に委譲。**CLI 側に分析器を書かない** (`--analyzer` も読込 I/O のみで中身は外部)
- **分析できなかった分析器は `Analysis unavailable: <id> (<status>), ...` に出す** (#301): shared の `runAnalysis` が分析器ごとに期限 (`ANALYZER_TIMEOUT_MS` = 10 秒、CLI オプションは足さない) を付け、throw・期限切れ・不正な出力を `analysis.analyzerStatus` に残す。解決しない Promise を返す `--analyzer` でも、期限後に検証結果を最後まで出して exit code を返す (`cliExitProcess.test.ts` が実時間 10 秒で固定)。`No analysis signals.` は、検査した proof で、全分析器が ok で 0 件のときだけ (検査していない proof では `Analysis:    NOT EVALUATED` を出し、0 件なら Authorship に signal 数も出さない。#1320)。id と message は `safe()` を通す。ok の分析器が 0 なら Assurance の Authorship に signal 数と `review N%` を出さない (`summarizeAnalysisForAssurance` が undefined)。期限は非同期の待ちにしか効かず、同期の無限ループは止まらない (外部分析器は信頼済みコードの前提、README に明記)。`VerifyProofOptions.analysisTimeoutMs` はテストの継ぎ目
- **分析の材料の量は signal の後に `Keystroke samples:` と `Inserted chars:` の行で出す** (#721): shared の `AnalysisReport.coverage` を写すだけで、CLI 側で数え直さない。色を付けず、exit code・`--result-json`・`--aggregate-bundle` には入れない (`--analysis-json` / `--analysis-bundle` には `analysis` ごと載る)。対応が取れない編集が 1 件でもあれば、不正を意味しない旨の 1 行を添える。`coverage` の無いレポートでは行ごと出さない

## 三層保証サマリ (ADR-0020)

- ヘッダ直下に `--- Assurance ---` (Integrity / Timeline / Authorship) を出す。対応していない版などで検査していない proof は `Integrity:  NOT EVALUATED` (`FAILED` でも `PARTIAL` でもない。#995)。導出は shared の `deriveAssurance` に委譲 (CLI 側で再実装しない)
- Authorship は常に `ADVISORY` 表記 — 判定に見せない (ADR-0009/0020)。exit code にも不干渉
- **入力の出どころは shared の `inputOriginOf` の 4 つの値で書き分ける**: Pure Typing を崩したのが「内部貼り付けの記録はあるが、この proof だけでは出所を確認できない挿入」だけなら、`Authorship` と `Pure Typing: NO` に `external input present` と書かず `internal paste recorded, origin cannot be verified from this proof alone` と書く。両方あれば両方を書く。`Internal pastes whose source text is in this proof: N` は、貼った文字列が proof の中にあった回数だけで、記録があるだけのものは数えない (検証 Web の「タイピング」カードと同じ値)

## プロセス要約 (Phase 8 W3)

- `--- Process summary ---` に作業時間・挿入/削除・実行/停止/離脱/外部入力と見どころ (event index 付き) を出す。中立な記述で判定に影響しない。出所を確認できない内部貼り付けは `externalInputCount` の内数なので、外部入力の件数から引いて `N internal paste(s) of unverified origin` と並べる
- 抽出は shared の `summarizeProcess` に委譲 (CLI 側で再実装しない)

## 操作の記録 (#1145・#1146)

- `--- Recorded operations ---` に、typing-proof@2 で増えた記録 (編集の原因・検索と置換・撮影の失敗・最後の実行環境の確認) を出す。値は shared の `summarizeRecordedOperations` のものだけで、CLI 側で数え直さない (検証 Web のカードと同じ値)。判定にも exit code にも影響しない
- **記録の有無を 4 つに分ける** (ADR-0068 の決定 3): `Not recorded by this proof version` (legacy・`@1`。件数を出さない) / `no record` / `Unknown`・`origin unknown`・`number of matches unknown` / `Not shown: the proof did not pass the hash chain check.` (中身を出さない)。検査を実施していない proof では節ごと出さない
- 先頭の `Characters by origin` は答案の文字の由来 (`characterOrigins`。#1146)。数えられなかったとき (null) は `could not be counted` とその理由を出し、0 と出さない。`--result-json` でも null のまま出す
- 何を何に置き換えたかの記録が無い置換 (`detail.replacements.unrecorded`) は `Replace: no record of what was replaced with what` として、記録の欠けで出す。不正を示す言葉は使わない
- **検索語と置換の文字列は利用者が入れた値**: JSON の書き方で引用してから `safe()` を通す (改行・ESC は `\n`・`\u001b` と書き表し、1 行に収める)。proof が先頭しか持たない文字列には元の長さを添える (`safe()` が表示のために切った `(sanitized)` とは別)
- 文字列が入るファイルは `--result-json` だけ。`--analysis-json`・`--analysis-bundle`・`--aggregate-bundle` には渡さない (`recordedOperations.test.ts` が実プロセスで、`SECRET-*` の不在を固定)

## 署名チェックポイントの受領 (#1147)

- `Anchoring` の行の続きの `Checkpoint receipts:` に、typing-proof@2 が残す「署名 cp を受け取った」記録から読める時刻の範囲を出す。値は shared の `summarizeCheckpointReceipts` のものだけで、並べる区間も `displayedIssueIntervals` が選ぶ (検証 Web の「時刻アンカー」カードと同じ値)。判定にも exit code にも影響しない
- **書くのは「A の発行より後、B の発行より前」だけ** (`recorded after signed checkpoint #A was issued (…) and before signed checkpoint #B was issued (…)`)。その間に何をしていたか・なぜ空いたかを推測する言葉と、不正を示す言葉を使わない (`checkpointReceipts.test.ts` が全部の状態で固定)
- テキスト出力は、2 つの発行の間が長い数件だけを並べ、絞ったことと全件数を書く。`--result-json` の `checkpointReceipts.intervals` は全件
- 下界に数えない受領 (署名 cp が proof に無い・鍵の環境を信頼しない) は、落とさずに件数と理由を書く
- **記録の有無を分ける** (ADR-0068 の決定 3): `not recorded by this proof version` (legacy・`@1`。件数を出さない) / `no record` / `not shown` (チェーンか署名 cp の検査を通らなかった proof)。検査を実施していない proof では行を出さない
- `--analysis-json`・`--analysis-bundle`・`--aggregate-bundle` には渡さない
