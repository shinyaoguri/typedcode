# @typedcode/verify-cli

TypedCode のタイピング証明ファイルを検証するコマンドラインツールです。

## インストール

現状 npm には**未公開**です。モノレポ内でビルドして使います:

```bash
npm run build:verify-cli
node packages/verify-cli/dist/cli.js <proof-file>
```

> 以降の例では `typedcode-verify` をコマンド名として表記しますが、公開前は `node packages/verify-cli/dist/cli.js` に読み替えてください。公開後は `npm install -g @typedcode/verify-cli` / `npx typedcode-verify` を予定。

`dist/cli.js` は `@typedcode/shared` ごと 1 ファイルにまとめた ESM bundle で (#298)、素の Node.js (>= 24) だけで動きます。tsx などの TypeScript 実行環境は不要で、`dist/cli.js` を単体で別の場所へ持ち出しても動作します。

## 使い方

```bash
# 単一の JSON ファイルを検証
typedcode-verify proof.json

# スクリーンショット付き ZIP を検証
typedcode-verify proof.zip

# 複数ファイルを指定 (すべて検証し、オプションは全入力に適用)
typedcode-verify file1.json file2.zip

# 検証モード (full | fast | audit。既定 full)
typedcode-verify proof.zip --mode fast

# 試験モード (ADR-0006): 問題パッケージ (.tcexam) を渡して束縛を完全検証
typedcode-verify ALL_TC.zip --exam-package p1.tcexam
# 提出時刻を渡すと time-box (提出期間内か) も判定
typedcode-verify ALL_TC.zip --exam-package p1.tcexam --submitted-at 2026-06-06T01:00:00Z

# アンカー密度 gate (ADR-0016): 署名 cp が疎な proof を fail させる (採点向け opt-in)
typedcode-verify ALL_TC.zip --require-anchor-density

# root アンカー gate (ADR-0017): root 未アンカー (serverNonce トークン無し) を fail させる (採点向け opt-in)
typedcode-verify ALL_TC.zip --require-root-anchor

# 受理ポリシー (#296): 署名 cp が 1 件も無い proof / 最終イベントまで署名が届いていない proof を fail させる
typedcode-verify ALL_TC.zip --require-signed-checkpoints
typedcode-verify ALL_TC.zip --require-final-anchor   # 短時間の試験向け (下の注意を参照)

# 外部 Analyzer を差し込む (ADR-0023。反復可。既定の分析器に追加される)
typedcode-verify proof.zip --analyzer ./my-analyzer.mjs

# 既定の分析器を外して外部のみ使う (--analyzer が最低 1 つ必要)
typedcode-verify proof.zip --analyzer ./my-analyzer.mjs --no-default-analyzers

# 分析結果を機械可読に書き出す
typedcode-verify ALL_TC.zip --analysis-json out.json      # {filename, valid, policy, analysis}
typedcode-verify ALL_TC.zip --result-json result.json     # {filename, valid, integrityValid, failedCheck, ...} どの検査で落ちたか
typedcode-verify ALL_TC.zip --analysis-bundle bundle.json # 授業内レビュー用の派生バンドル (ADR-0024 Tier A。学外へ共有しない)
typedcode-verify ALL_TC.zip --aggregate-bundle agg.json   # 集計・研究用の派生バンドル (ADR-0024 Tier S。数値とカテゴリだけ)

# 授業・課題の教材の一覧を配布物の原本と照合する (#1258。参考の表示で、終了コードは変えない)
typedcode-verify ALL_TC.zip --class-package week-5.tcclass

# 採点に使うソースを取り出す (proof ごとに submitted / verified / report.json を書く)
typedcode-verify ALL_TC.zip --extract-sources graded/
```

### オプション一覧

| オプション | 説明 |
|---|---|
| `--mode <full\|fast\|audit>` | 検証モード (既定 `full`)。`fast` は PoSW 反復をスキップ、`audit` は現状 `full` と同等 |
| `--exam-package <file>` | 試験束縛を完全検証 (ADR-0006)。legacy の `.tcexam` と、新仕様の `exam-package@2` (`kind` を持つ JSON) を渡せる。`typing-proof@2` の proof には `exam-package@2` を、legacy の proof には `.tcexam` を渡す (組み合わせが違えば束縛の失敗で exit 1) |
| `--submitted-at <ISO>` | 提出時刻。time-box (提出期間内か) を判定 |
| `--class-package <file>` | 授業・課題の配布物の原本 (`.tcclass`) を渡し、提出 ZIP の教材の一覧 (`attachments.json`) を proof ごとに照合する (ADR-0715 / #1258)。結果は `--- Class materials (advisory) ---` の節と `--result-json` の `classMaterials` に出る (`match` / `mismatch` / `unlisted` / `problem-mismatch` / `not-applicable` / `unidentified`)。一覧は学生のエディタの自己申告で、照合は参考。補完・括弧・字下げを切った配布物 (#1315) では、証明に残った補助の状態が指定どおりだったかも `Typing aids:` の行に出す (`classMaterials.assist`)。SEB を指定した配布物 (#1051) では、証明に残った SEB の記録が Config Key と合うかも `SEB:` の行に出す (`classMaterials.seb`。#1639。code は [SEB の要件](#seb-の要件---require-seb)と同じ 4 つと、対象外の `seb-not-specified` / `seb-unsupported-spec` / `seb-other-package`)。合否も終了コードも変えない。原本が読めなければ exit 1 |
| `--require-anchor-density` | アンカー密度が疎な proof を exit 1 にする (ADR-0016) |
| `--require-root-anchor` | root 未アンカーの proof を exit 1 にする (ADR-0017) |
| `--require-signed-checkpoints` | 署名 cp が 1 件も無い proof を exit 1 にする (#296) |
| `--require-final-anchor` | 最終イベントが署名 cp に覆われていない (未署名の末尾がある) proof を exit 1 にする (#296)。長いセッションでは使わない ([受理ポリシー](#受理ポリシー---require-)) |
| `--require-screenshots` | その proof のチェーンが記録した撮影の画像が ZIP にそろわない・ハッシュが合わない・撮影が 0 件・JSON 単体 (検査できない) の proof を exit 1 にする (#722。[監視証拠の要件](#監視証拠の要件---require-screenshots----require-screen-share)) |
| `--require-screen-share` | その proof のチェーンに画面共有の開始が 1 件も無い (拒否・未選択・共有なしを選択) proof を exit 1 にする (#722)。共有の空白は報告だけ |
| `--require-seb` | SEB (Safe Exam Browser) の記録が、`--exam-package` の Config Key に合わない proof を exit 1 にする (#1053)。記録が無い・照合できない proof も受理しない ([SEB の要件](#seb-の要件---require-seb)) |
| `--require-input-conditions` | 記録が、`--exam-package` の指定した入力の条件 (外からの貼り付けと入力の補助) に合わない proof を exit 1 にする (#1324)。照合できない proof も受理しない ([入力条件の要件](#入力条件の要件---require-input-conditions)) |
| `--allow-staging-keys` | staging の鍵で署名された token / 署名 cp も時刻証拠に数える (#321)。staging で作った proof を確かめるときだけ使う ([staging の鍵](#staging-の鍵---allow-staging-keys)) |
| `--allow-beta-keys` | beta の鍵で署名された token / 署名 cp も時刻証拠に数える (#845)。beta 版 (https://beta.typedcode.dev) で作った proof を確かめるときだけ使う ([beta の鍵](#beta-の鍵---allow-beta-keys)) |
| `--analyzer <module>` | 外部 Analyzer モジュールを読み込む (反復可、ADR-0023) |
| `--no-default-analyzers` | 同梱の分析器を外し、`--analyzer` で指定したものだけを使う |
| `--analysis-json <out.json>` | 分析レポートを JSON でファイル出力 |
| `--result-json <out.json>` | 検証の結論を JSON でファイル出力 (`typing-proof@2` では検索語と置換の文字列を含む。`failedCheck` = 落ちた理由の代表 1 つ。複数落ちたときは診断の優先順位で選ぶので、実行順で最初に落ちた検査や `errorMessage` の文言と一致するとは限らない。[書き出し](#分析結果の書き出し)) |
| `--analysis-bundle <out.json>` | 授業内レビュー用の派生バンドルを出力 (ADR-0024 Tier A。[書き出し](#分析結果の書き出し)) |
| `--aggregate-bundle <out.json>` | 集計・研究用の派生バンドルを出力 (ADR-0024 Tier S。[書き出し](#分析結果の書き出し)) |
| `--extract-sources <dir>` | ZIP の proof ごとに、同梱ソースと `proof.content` を `<dir>` へ書き出す ([書き出し](#ソースの書き出し---extract-sources)) |
| `--help`, `-h` | 使い方を表示 |

未知のオプションや値の欠落はエラーになります (`--require-root-anchr` のようなタイポでゲートが黙って無効化されるのを防ぐため)。

### 外部 Analyzer (ADR-0023)

TypedCode は「判定するツール」ではなく「多様な分析手法を載せる基盤」です。採点者・研究者は CLI を**フォークせず**、自前の分析器を差し込めます。

- `--analyzer <module>` に、ADR-0009 の Analyzer 契約を `default` / `analyzer` / `analyzers` で export する ES モジュールのパスを渡します (反復可)
- 既定では同梱の分析器に**追加**されます。`--no-default-analyzers` を付けると外部のみになります
- 分析結果は **advisory** で、**exit code には一切影響しません**。渡される検証結果は凍結済みで、書き換えようとすると分析器側で例外になります (他の分析器は止まりません)
- 分析器は**ハンドルを残さないでください** (タイマー・ソケット・開いたままのファイル)。CLI は終了コードを立てたあとイベントループが空になるのを待って終了するため、残ったハンドルはプロセスの終了を妨げます
- 分析器ごとに **10 秒の期限** があります (変更するオプションはありません)。期限までに返らない分析器は `timeout`、例外を投げた分析器は `failed`、契約に合わない出力 (配列でない戻り値、未知の severity、有限でない score / confidence、配列でない evidence、文字列でない summary) は `invalid-output` として記録され、他の分析器と検証結果の出力は続きます。期限の後に返ってきた結果は捨てます。契約に合わない signal だけが捨てられ、合う signal は残ります
- 分析できなかった分析器は `--- Analysis (advisory) ---` に `Analysis unavailable: boom (failed), hang (timeout)` の形で出ます。`No analysis signals.` は、検査した proof で、全分析器が正常に終わって signal が 0 件のときだけ出ます。対応していない版などで検査していない proof には、代わりに `Analysis:    NOT EVALUATED` と出ます。`--analysis-json` / `--analysis-bundle` の `analysis.analyzerStatus` に分析器ごとの状態 (`ok` / `failed` / `timeout` / `invalid-output`) が入ります。どの分析器も正常に終わらなかったときは、Assurance の Authorship 行に signal 数と `review N%` を出しません (「手掛かりなし」と区別するため)
- signal の後に、分析の材料の量が `Keystroke samples: 12 of 30 needed — …` と `Inserted chars: 76 — keystrokes 13, …, not matched 63 (8 edits)` の形で出ます。`No analysis signals.` が「見て何も無かった」のか「見る材料が足りなかった」のかを読み分けるための数値で、手掛かりでも判定でもありません。`not matched` は打鍵・日本語入力・貼り付けの記録に結び付けられなかった編集で、マウスでの補完の確定・音声入力・支援技術でも出ます (不正を意味しません)。機械可読な値は `--analysis-json` / `--analysis-bundle` の `analysis.coverage` です。この項目が無い古い JSON は「不明」として扱ってください
- 期限は非同期の待ちにしか効きません。**同期の無限ループ (`for (;;) {}`) は止まりません** — 外部分析器は信頼済みのコードとして扱う前提です

> ⚠️ `--analyzer` は指定したモジュールを動的 import します = **任意コード実行**。信頼できるモジュールのみを渡してください。

### 分析結果の書き出し

| フラグ | 対象読者 | 出力内容 |
|---|---|---|
| `--analysis-json <out.json>` | 担当教員・分析器の開発者 | proof ごとの `{filename, valid, policy, analysis, coverageIntervals}`。分析器の評価ハーネスの入口。`coverageIntervals` は分析の材料の量を、検証を通った署名チェックポイントで区切った区間ごとに数えたもの (全区間)。`firstUnattributedEventIndex` が、その区間で入力の記録と対応が取れない最初の挿入のイベントの番号で、検証 Web の「再生して見る場所の候補」と同じ位置を指す。集計に失敗すると `{status: "failed"}`、検査を実施していない proof には付かない。不正を意味する値ではない |
| `--result-json <out.json>` | CI・E2E・集計スクリプト | 入力ごと・proof ごとの `{filename, valid, integrityValid, failedCheck, errorMessage, rootAnchored, temporal, policyViolations, spec, languageHistory}`。`spec` は検証に使った仕様 (`legacy-typing-proof@1.2.0` / `typing-proof@2`。選べなければ null)、`languageHistory` は新仕様の言語の切り替えの履歴 (`[{sequence, language}]`。legacy は null)。`recordedOperations` は `typing-proof@2` で増えた記録の要約で、**検索語と置換の文字列をそのまま含みます** ([操作の記録](#操作の記録))。`checkpointReceipts` は署名チェックポイントの受領から読める時刻の範囲で、区間は全件入ります ([署名チェックポイントの受領](#署名チェックポイントの受領))。対応していない版・仕様の proof にだけ `support` (`{status, code, declared}`) が付く ([対応する版](#対応する版))。読めなかった入力も載る (`failedCheck: "unreadable"`)。stdout の文言を assert せずに結論を読むための入口 |
| `--analysis-bundle <out.json>` (Tier A) | **その授業の採点者** (授業内レビュー) | proof ごとの `{filename, schema, notice, integrityValid, processSummary, analysis, assurance}` |
| `--aggregate-bundle <out.json>` (Tier S) | 集計・研究 (授業の外を含む) | proof ごとの `{schema, notice, integrityValid, processSummary, analysis, assurance}` を数値とカテゴリだけに絞ったもの |

どれも advisory で exit code には影響しません。`--result-json` の `recordedOperations` には検索語と置換の文字列が入るので、Tier A と同じく学外へ共有しないでください。入力の proof / ZIP は読むだけで書き換えません。`--analysis-bundle` と `--aggregate-bundle` はどちらも検証済みの proof から作った**派生ビューで、単独では整合性を検証できません** (各要素の `notice` に固定文言で書いてあります)。整合性は full proof (Tier F) で確かめます。どちらもソース・打鍵・fingerprint は含みません。

**Tier A (`--analysis-bundle`) は学外へ共有しないでください。** ソースは含みませんが、次のものを含みます:

- `filename`: 入力のパスと ZIP のエントリ名 (学籍番号や氏名が入る運用がありえます)
- `processSummary.reflectionNotes`: 学生が提出前セルフレビューで書いた振り返り (自由記述)
- `processSummary.moments` と signal の `evidence`: イベントの位置 (event index)
- signal の `summary` / `summaryParams` / `evidence[].note` と `analyzerId`、`analysis.analyzerStatus` の `message`: 分析器が書く文字列。`--analyzer` の外部分析器は任意の文字列を入れられます

Tier A の `processSummary` のうち、入力の出どころに関わる項目は次のとおりです。

| 項目 | 意味 |
|---|---|
| `externalInputCount` | 外部入力の件数 (貼り付け・ドロップ・複数行の一括挿入など)。下の `unverifiedInternalPasteCount` も**含む**。エディタ内のコピーを貼ったという記録があり、その文字列がこの proof の中にある貼り付けは含まない |
| `unverifiedInternalPasteCount` | `externalInputCount` のうち、エディタ内のコピーを貼ったという記録はあるが、この proof だけでは出所を確認できない挿入の件数。別のタブで自分が書いたコードを貼るとこうなる |
| `verifiedInternalPasteCount` | エディタ内のコピーを貼った回数のうち、貼った文字列がこの proof の中にあったもの |
| `inputOrigin` | Pure Typing を崩したものの内訳。`pure-typing` (無い) / `external` / `unverified-internal-paste` / `mixed` (両方)。120 文字を超える 1 行で選択範囲を置き換えた挿入のように、上の 2 つの件数に入らないものも見て決める |
| `moments[].unverifiedInternalPaste` | 種類が `external-input` の見どころのうち、`unverifiedInternalPasteCount` に数えた挿入にだけ `true` が付く |

`externalInputCount` と `assurance.provenance.pureTyping` の意味は、ほかの 4 項目を足す前と同じです。`schema` も変わりません。値は、次の場合だけ変わりました。120 文字を超える 1 行の貼り付けで、エディタ内のコピーを貼ったという記録があり、その文字列がこの proof の中にあるものは、以前は外部入力に 1 件と数えていましたが、今は複数行の貼り付けと同じく数えません。

- `externalInputCount` (`--analysis-bundle` と `--aggregate-bundle`) と、`moments` の `external-input` から外れます
- 分析の signal (`example-pure-typing`。`--analysis-json` と `--analysis-bundle`) の `summaryParams.paste` と `evidence` からも外れます。ほかに数えるものが無ければ、この signal は出ません
- この場合を含む以前のバンドルで作ったコホート基準とは、値がずれることがあります

signal の `summaryParams` の `paste` / `drop` / `bulk` と `score` / `severity` は、この場合を除いて、4 項目を足す前と同じです。出所を確認できない内部貼り付けがあるときだけ `summaryParams.unverifiedInternalPaste` が増え、`summary` / `summaryKey` と `evidence[].note` の文字列が変わります。Tier S とコホート基準には、この内訳を出しません。

**Tier S (`--aggregate-bundle`) が含むのは次の項目だけです** (allowlist で 1 項目ずつ書き出し、上の項目と、型に無い余分なフィールドは出しません):

| 欄 | 項目 |
|---|---|
| 直下 | `schema` (`aggregate-bundle/1`)・`notice`・`integrityValid` |
| `processSummary` | `totalEvents`・`durationMs`・`contentChangeCount`・`insertedChars`・`deletedChars`・`deletionRatio`・`executionCount`・`hasRunResults`・`runSuccessCount`・`runFailureCount`・`pauseCount`・`longestPauseMs`・`focusLossCount`・`externalInputCount` (数値でなければ `null`) |
| `analysis` | `reviewPriority`・`analyzerStatusCounts` (`ok` / `failed` / `timeout` / `invalid-output` の件数)・`signals[]` の `dimension` / `severity` / `score` / `confidence` |
| `assurance` | `integrity`・`temporal`・`provenance` の `pureTyping` / `notableSignals` / `reviewPriority` |

`dimension` などの列挙値が既知の値でなければ `other` になります (外部分析器の独自の次元も `other` にまとまります)。配列の順序は入力の順序のままです。Tier S もコホート基準 (ADR-0025) の入力になり、既知の次元だけなら Tier A から計算したものと同じ結果になります。

### 操作の記録

`typing-proof@2` の proof には、編集の原因 (打鍵・貼り付け・すべて置換など)・検索と置換・撮影の失敗・実行環境の確認・入力の補助の状態が記録されます。プロセス要約の後の `--- Recorded operations ---` に、検証 Web の「操作の記録」カードと同じ値を出します (`--result-json` では `recordedOperations`)。中立な記述で、判定にも終了コードにも影響しません。

```
--- Recorded operations ---
Characters by origin:
  Total: 11 inserted, 9 left in the answer
  Typing: 7 inserted, 5 left in the answer
  From outside (paste, drop): 4 inserted, 4 left in the answer
Edits by cause:
  Typing: 7 edit(s), +7 chars
  Replace all: 2 edit(s), +4 chars
Text put in by replacing:
  pasted or dropped from outside: 2 edit(s), +4 chars
Find and replace:
  Replace "a" (typed) with "xy" (pasted or dropped from outside), 2 match(es) @ event 10
Failed screenshots: no record
Last environment check: 0s after the start, when recording started, completed @ event 1
```

- `Characters by origin`: 答案に入れた文字の累計 (`inserted`) と、最後の答案に残った文字 (`left in the answer`) を、由来ごとに数えたもの。残りの合計は答案の長さと同じです。元に戻す・やり直しで戻った文字と、動かしただけの文字は累計に足しません。記録の中からのコピーには、写した元が外部だった数 (`originally from outside`) を添えます。エディタの中で切り取って貼り戻した文字は、コピーと同じに記録の中からのコピーに入ります (切り取りの記録が無い、古い版のエディタが書き出した証明では、外部に入ります)。置換の文字列の一部だけが外部のときは、入った文字すべてを外部に数えます (上限)。合計が答案の長さと合わなければ、値を出さずに `could not be counted` と出します
- `Typing aids`: 補完・括弧の自動閉じ・自動インデントが使えたか (`on` / `off`)。`on in some checks, off in others` は記録によって違うこと、`not known` は読めない記録があることを示します
- `Not recorded by this proof version`: legacy 1.2.0 の proof。記録が 0 件だったという意味ではありません
- `no record`: 記録する版で、記録がありません。何を何に置き換えたかの記録が無い置換は `Replace: no record of what was replaced with what` と、その編集の位置で出します。どちらも不正を意味しません
- `Unknown` / `origin unknown` / `number of matches unknown`: 記録したときに決められなかったもの
- `Not shown: the proof did not pass the hash chain check.`: ハッシュチェーンの検査を通らなかったので、中身を出しません

検索語と置換の文字列は、改行や制御文字を `\n`・`\u001b` のように書き表して 1 行で出します。proof が先頭しか記録していない長い文字列には、元の長さを添えます。

### 試験モード (ADR-0006)

`proof.exam` を持つ答案は、`--exam-package` を**指定しなくても** root 束縛 (答案が「その問題・試験開始以降」に紐づくこと) を検証します。`--exam-package <file.tcexam>` を渡すと、問題の真正性 (出題者署名)・packageHash・復号した問題内容ハッシュ・提出期間まで完全に検証します (`--submitted-at` で提出時刻を指定)。

監督コードなしの試験の答案には `Proctor code: none` を出します。いつ始めたかはこの証明から分からないので、配った側の記録 (Moodle の受験開始など) で確かめてください。合否は変わりません。

## 出力例

```
=== TypedCode Proof Verification ===

✓ Verification PASSED

--- Details ---
Language:        javascript
Total Events:    1,234
Verify Duration: 1.8s

--- Checks ---
Metadata:    PASS
Hash Chain:  PASS
Pure Typing: YES (no paste/drop detected)
PoSW:        10,000 iterations/event — VERIFIED
Mode:        casual
Anchoring:   VERIFIED (12 signed checkpoints, 100.0% coverage)
```

複数 proof を含む ZIP では各 `*_proof.json` を順に検証し、末尾に `=== Summary: N/M proofs passed ===` を出します (1 件でも失敗すれば exit 1)。入力を複数渡したときも同様で、全入力の全 proof を検証して末尾に Summary を出します。存在しない・壊れている・未対応拡張子の入力は、他の入力の検証を止めずに失敗として数え (Summary では `✗`、エラーは stderr)、1 件でもあれば exit 1 です。複数入力のときの ZIP 内 proof は `<入力>:<エントリ名>` で表示し、`--analysis-json` / `--analysis-bundle` の `filename` も同じ名前になります (読み込めなかった入力は分析が無いので載りません)。署名 cp が無いときは `Anchoring: unavailable` になります。

`PoSW:` の行の回数は、その proof の仕様が定める 1 イベントあたりの反復回数で、proof に書かれた値ではありません。結果は次のどれかです。

| 表示 | 意味 |
|---|---|
| `VERIFIED` | 全イベントの PoSW を再計算して一致した |
| `FAILED` | 再計算した PoSW が一致しなかった |
| `SKIPPED (fast mode)` | `--mode fast` なので再計算していない |
| `NOT CHECKED (an earlier check failed)` | それより前の検査で止まり、再計算を終えていない |

PoSW の無い仕様 (`typing-proof@2`) の proof と、検査を実施していない proof では、行を出しません。

`Pure Typing` は参考情報で、合否に影響しません。`NO` のときは理由を書き分けます。

- `NO` だけのときは、外部からの貼り付け・ドロップの記録か、記録の無い一括挿入があります
- `NO (internal paste recorded, origin cannot be verified from this proof alone)` は、エディタ内のコピーを貼ったという記録はあるが、貼った文字列がこの proof の中に見つからないという意味です。proof は 1 つのタブの記録なので、別のタブで自分が書いたコードを貼るとこうなります。別のタブに外部から貼ってあったコードを、もう一度貼ったときも同じです。記録は書き出した側の申告でもあるので、自分のコードだと確かめたことにはなりません
- 両方あれば `NO (external input present, internal paste recorded, …)` と出します
- `Internal pastes whose source text is in this proof: N` は、貼った文字列がこの proof の中にあった内部貼り付けの回数です

`Anchoring` 行の下には**アンカー密度** (ADR-0016) の `Density: max gap … events / …s, first anchor @ event …` が出ます。署名 cp が主張セッションに対して疎な場合 (例: 末尾 1 個だけで長いチェーンをアンカー) は `! Anchoring is sparse …` の警告が付きます。既定は警告のみですが、`--require-anchor-density` を付けると疎な proof を **exit 1** にできます (採点向け opt-in)。

### 署名チェックポイントの受領

`typing-proof@2` の proof には、サーバの署名チェックポイントを受け取ったことが記録されます。受け取ったという記録は、その署名の発行より後にしか書けないので、イベントを「どの発行より後で、どの発行より前か」の区間に分けられます。`Anchoring` の行の続きに、検証 Web の「時刻アンカー」カードと同じ値を出します (`--result-json` では `checkpointReceipts`)。判定にも終了コードにも影響しません。

```
Checkpoint receipts: 3
  Event #0: recorded before signed checkpoint #0 was issued (2026-12-20T00:00:00.900Z)
  Events #1-#9: recorded before signed checkpoint #1 was issued (2026-12-20T00:00:03.000Z)
  Events #10-#22: recorded after signed checkpoint #0 was issued (2026-12-20T00:00:00.900Z) and before signed checkpoint #1 was issued (2026-12-20T00:00:03.000Z)
  Events #23-#43: recorded after signed checkpoint #1 was issued (2026-12-20T00:00:03.000Z) and before signed checkpoint #2 was issued (2026-12-20T00:00:26.700Z)
  Events #44-#47: recorded after signed checkpoint #2 was issued (2026-12-20T00:00:26.700Z) and before signed checkpoint #3 was issued (2026-12-20T00:00:46.700Z)
```

- 言えるのは発行の前後だけです。その間に何をしていたか、なぜ間が空いたかは、この記録からは分かりません
- 区間が多いときは、2 つの発行の間が長い 5 件だけを並べ、全件数を書きます。`--result-json` には全件が入ります
- 対応する署名チェックポイントが proof に無い受領と、信頼しない環境の鍵の受領は、`not counted as a lower bound` として件数を出します。不正を意味しません
- legacy 1.2.0 の proof では `not recorded by this proof version` (0 件という意味ではありません)、記録する版で受領が無ければ `no record`、ハッシュチェーンか署名チェックポイントの検査を通らなければ `not shown` と出します

### staging の鍵 (`--allow-staging-keys`)

同梱の鍵 registry には、本番 (production) の Worker の鍵と、staging や beta の Worker の鍵が並んでいます (#321)。staging は main への push ごとに自動デプロイされ、鍵の管理水準も本番より低いので、既定では **production の鍵 (と手元の開発用の鍵) だけ**を時刻証拠に数えます。

- staging の鍵で署名された proof は、改ざんではないので合否 (exit code) と整合性 (`Integrity`) は変わりません。時刻の証拠が無い proof と同じ扱いになり、`Root anchor: unanchored (session start token is signed by a staging key (<keyId>) — …)` と `Anchoring:   unavailable (signed checkpoints are signed by a staging key (<keyId>) — …)` が出て、`Timeline` は `ANCHORED` になりません
- `--require-root-anchor` / `--require-signed-checkpoints` などの受理ポリシーは、staging の証拠を「無い」ものとして評価します
- `--allow-staging-keys` を付けると staging の鍵も数えます。開発版 (https://dev.typedcode.pages.dev や PR プレビュー) で作った proof を確かめるときだけ使ってください
- 署名そのものは staging の鍵でも検証します。署名が壊れていれば、フラグの有無によらず失敗します

### beta の鍵 (`--allow-beta-keys`)

beta 版のエディタ (https://beta.typedcode.dev) の署名鍵も、staging の鍵と同じ扱いです (#845)。既定では時刻証拠に数えず、合否と整合性は変わりません。出力には `… signed by a beta key (<keyId>) … pass --allow-beta-keys to count beta keys` と出ます。

- beta 版で作った proof を確かめるときは `--allow-beta-keys` を付けるか、beta の検証アプリ (https://verify-beta.typedcode.dev) で検証してください
- `--allow-staging-keys` と `--allow-beta-keys` は独立しています。片方を付けても、もう片方の環境の鍵は数えません (両方を付けることはできます)

### 受理ポリシー (`--require-*`)

`--require-root-anchor` / `--require-anchor-density` / `--require-signed-checkpoints` / `--require-final-anchor` は、改ざんの検出 (整合性) とは別に、採点者が「この proof を受理するか」の条件を足す受理ポリシーです (ADR-0043)。どれも既定は off で、立てなければ結論も出力も変わりません。

- 1 つでも立てると、出力に `--- Acceptance policy ---` 節が出ます。立てた要件 (`Applied:`)、結果 (`Result: all requirements met` / `N requirement(s) not met`)、違反ごとに `FAIL <code>: <理由>` の行が並びます。code は `root-anchor-missing` / `anchor-density-sparse` / `signed-checkpoints-missing` / `terminal-anchor-missing` (未署名の末尾の件数つき) です
- 違反があれば exit 1 ですが、`Metadata` / `Hash Chain` は `PASS` のままで、改ざんとは区別できます。逆に、改ざんなどで検証そのものが失敗した proof ではポリシーを評価せず、`Result: not evaluated (verification failed)` と出します
- `--analysis-json` の各要素に `policy` (`applied` / `evaluated` / `violations`) が入ります。`--analysis-bundle` / `--aggregate-bundle` には入りません
- 違反した proof があっても、残りの入力の検証と `--analysis-*` の書き出しは続きます
- `--require-anchor-density` は署名 cp が 0 件の proof を対象にしません (署名 cp の存在を求めるのは `--require-signed-checkpoints`)。密度が疎な proof は `Anchoring: VERIFIED` と `! Anchoring is sparse` の警告のまま、受理ポリシーの違反として exit 1 になります
- 提出期間 (time-box) と LMS の受領時刻はポリシーに含みません (ADR-0013)

> **注意: `--require-anchor-density` は、遅い端末で記録した正直な提出も不受理にすることがあります。** 判定の 1 つ (署名 cp の無いイベントが、直前の署名 cp から 50 秒 (`MAX_UNANCHORED_EVENT_SPAN_MS`) 以内であること) は、PoSW のある形式では記録側の PoSW の処理待ちを含みます (新しいタブの既定 typing-proof@2 は PoSW を計算しません)。editor は PoSW を済ませたイベントにしか署名 cp を作らないので、端末が遅く、速く打つほど、この時間が伸びます。legacy 1.2.0 (10,000 反復) の proof や極端に遅い端末では、改ざんしていない提出でも 50 秒を超えて不受理 (exit 1) になりえます (10,000 反復を 8 倍遅い条件で 60 字まとめて打つと 81 秒)。この違反 (`anchor-density-sparse`) だけで不正と判断せず、`Density:` 行の `unanchored event time` と、proof が記録した仕様 (`Spec:` 行。行が無ければ legacy 1.2.0) を見てください。

> **注意: `--require-final-anchor` は、短時間の試験以外で常用しないでください。** editor は署名 token の期限切れ (`TOKEN_EXPIRED`) を受けると token を取り直して署名を続けます (#682) が、取り直しが失敗している間 (画面に出さない人間確認なので、対話チャレンジを求められると通らない)・オフラインの間・サーバとの時計ずれで取り直した token もすぐ拒否される間は、最終イベントへの署名を取れないことがあります。長い課題のセッションでは、改ざんしていない正直な提出が不受理 (exit 1) になりえます。

### 監視証拠の要件 (`--require-screenshots` / `--require-screen-share`)

画面共有と撮影の記録を受理の条件にする opt-in の要件です (#722 / ADR-0061)。既定は off で、立てなければ不足は今までどおり warning (`Screenshots: PARTIAL`・`screenshots may have been stripped` など) だけで、exit code も出力も変わりません。違反は上の受理ポリシーと同じく `--- Acceptance policy ---` に `FAIL <code>` で並び、exit 1 になります。`Metadata` / `Hash Chain` / `Integrity` は落ちません (改ざんとは区別できます)。

- `--require-screenshots`: その proof のチェーン (`screenshotCapture`) が記録した画像が、ZIP にそろってハッシュが合うこと。code は `screenshots-not-inspectable` (proof JSON 単体。画像が無いので検査できない) / `screenshots-not-recorded` (チェーンに撮影が 0 件) / `screenshots-missing` (欠けた件数と、`screenshots/manifest.json` 自体が無いかを添える) / `screenshots-tampered` (ハッシュが合わない件数を添える)
- `--require-screen-share`: その proof のチェーンに画面共有の開始 (`screenShareStart`) があること。code は `screen-share-not-recorded` / `screen-share-opted-out` (共有なしを選んだ)
- 画像は **proof ごとに帰属**させます。ZIP の画像はセッション単位で全タブ共通ですが、その proof のチェーンが記録した画像だけをその proof の証拠に数えます。画像が 1 枚あるだけでは、試験全体を監視済みとはみなしません
- 要件を立てると、整合性が通った proof に `--- Monitoring ---` 節が出ます。画像のそろい方と、画面共有の時間・**空白** (共有していない区間。始める前・停止・共有なしの選択と、その長さ) を並べます。**空白は報告だけで、今は合否に効きません** (許容値は #724 の実測の後に決めます)。`--result-json` の要素にも `monitoring` が入ります
- 画面共有の記録があれば、共有中の**離脱** (ウィンドウのフォーカスを失った区間) と撮影の間隔も並びます (#724)。これも報告だけで、合否に効きません。`--result-json` では `monitoring.observation` に入ります

  | 項目 | 意味 |
  |---|---|
  | `absences` | 共有中に始まった離脱の回数 |
  | `shortAbsences` / `shortAbsenceTotalMs` | そのうち 5 秒未満で戻ったもの (`SHORT_ABSENCE_MS`。ちょうど 5 秒は含まない) の回数と、離れていた時間の合計 (ミリ秒) |
  | `absencesWithoutCapture` | 離脱から、戻って 5 秒 (`ABSENCE_CAPTURE_GRACE_MS`) までに撮影の記録が 1 件も無い離脱の数。次の離脱・共有の終わりが先ならそこまで |
  | `longestCaptureIntervalMs` | 共有中に撮影の記録が無かった最長の区間 (ミリ秒)。共有の始まり・終わりとの間も数える。共有の記録が無ければ `null` (出力にも並びません) |

  共有していない時間は、どの値にも入りません。撮影できるのは共有した画面だけなので、別の端末や共有の範囲の外は写りません。離脱の画像に離脱先の画面が写っているとも限りません。`absencesWithoutCapture` は、正直な提出でも増えます (短い時間に往復を繰り返すと editor の上限で 1 枚に畳まれ、旧い版の editor は 5 秒未満の離脱を撮りません)
- **要件未達は不正の認定ではありません。** 撮影や通信の障害でも起きます。提出物は保存・救出・検証されているので、採点者が学生と確かめてください (出力にも 1 行添えます)。配慮が要る受験者 (画面共有ができない事情がある等) には、この 2 つの要件を使わないでください
- Web の検証画面は同じ要約を「監視の記録」の行に表示するだけで、受理の判定はしません

### SEB の要件 (`--require-seb`)

SEB (Safe Exam Browser) の中で受けた記録が、問題パッケージ (`--exam-package`) の指定した SEB の設定 (Config Key) に合うことを、受理の条件にする opt-in の要件です (#1053 / ADR-0064)。既定は off で、立てなければ結論も出力も exit code も変わりません。違反は受理ポリシーと同じく `--- Acceptance policy ---` に `FAIL <code>` で並び、exit 1 になります。`Metadata` / `Hash Chain` / `Integrity` は落ちません (改ざんとは区別できます)。

```bash
typedcode-verify submission.zip --exam-package exam.tcexam --require-seb
```

**一致 (`seb-match`) 以外は、どれも受理しません。** code は、記録を照合した結果と、照合できなかった理由に分かれます。

| code | 意味 |
|---|---|
| `seb-match` | SEB の記録がすべて、問題パッケージの Config Key のどれかに合う (受理) |
| `seb-opened-outside` | SEB の外で開いた記録がある |
| `seb-config-key-mismatch` | Config Key と合わない記録がある |
| `seb-not-recorded` | 数えられる記録が 1 件も無い |
| `seb-unsupported-spec` | 照合できない: proof の仕様が SEB を記録しない (`typing-proof@2` でない) |
| `seb-package-not-provided` | 照合できない: `--exam-package` を渡していない |
| `seb-binding-not-verified` | 照合できない: proof が問題パッケージに束縛されていない |
| `seb-not-specified` | 照合できない: 問題パッケージが SEB を指定していない |

- 要件を立てると、整合性が通った proof に `--- SEB ---` 節が出ます。code と、合った・合わない・外で開いた記録の件数を並べます。`--result-json` の要素にも `seb` が入ります。記録の URL とハッシュは受験者が書ける値なので出しません
- 別の問題パッケージを渡したときは、試験束縛の失敗で exit 1 になります (`failedCheck: "other"`)。受理ポリシーは評価しないので `policyViolations` は空で、`seb.code` に `seb-binding-not-verified` が残ります
- staging / beta の鍵で署名された記録は、既定では数えません (件数だけ出します)。数えるには `--allow-staging-keys` / `--allow-beta-keys` を付けます
- **一致は、SEB で受けたことの証明ではありません。** Config Key は .seb ファイルから計算できるので、.seb ファイルを持つ人は SEB の外でも合う記録を作れます。監督や席の確認と合わせて使ってください
- **違反は不正の認定ではありません。** SEB を終えずに別の .seb ファイルを開いた、通信が切れていた、でも起きます。採点者が学生と確かめてください (出力にも 1 行添えます)
- SEB の中で受けた記録は、エディタが試験を開くたびに、サーバの署名を受け取って残します (#1052)。サーバに届かなかった受験と、この機能より前のエディタの提出物には記録が無く、`seb-not-recorded` になります
- Web の検証画面は、同じ code の結果を試験束縛のカードに表示するだけで、受理の判定はしません

### 入力条件の要件 (`--require-input-conditions`)

問題パッケージ (`--exam-package`) が指定した入力の条件に、証明の記録が合うことを、受理の条件にする opt-in の要件です (#1324 / ADR-1017)。条件は、外からの貼り付けとドロップの許可・禁止と、補完・括弧の自動閉じ・自動インデントを使えるかどうかです。

```bash
# 参考: 照合の結果を見る (結論も exit code も変わらない)
typedcode-verify submission.zip --exam-package exam.tcexam

# 要件: 条件に合うと確かめられない proof を exit 1 にする
typedcode-verify submission.zip --exam-package exam.tcexam --require-input-conditions
```

`--exam-package` を渡すと、要件を立てなくても `--- Input conditions (advisory) ---` 節と `--result-json` の `inputConditions` に結果が出ます。要件を立てると、次の code が `--- Acceptance policy ---` に `FAIL <code>` で並び、exit 1 になります。`Metadata` / `Hash Chain` / `Integrity` は落ちません。

| 違反の code | 意味 |
|---|---|
| `external-input-recorded` | 禁止した試験で、外からの貼り付けかドロップの記録がある |
| `assist-differs` | 切る指定の補助が、使える状態だったという記録がある |
| `assist-declaration-missing` | 切る指定の補助の状態を、記録から確かめられない |
| `input-unsupported-spec` | 照合できない: proof の仕様が照合に要る記録を持たない (`typing-proof@2` でない) |
| `input-package-not-provided` | 照合できない: `--exam-package` を渡していない |
| `input-binding-not-verified` | 照合できない: proof が問題パッケージに束縛されていない |

- 出題者が指定していない条件と、許可した条件は、違反になりません。`--require-seb` とはここが違います
- 音声入力や単語予測による入力は、外からの貼り付けに数えません。編集画面の中でコピーしたという記録があるのに、元のコピーがその証明に無い貼り付け (別の問題のタブからコピーしたときなど) も違反にせず、件数だけを別に出します
- 別の問題パッケージを渡したときは、試験束縛の失敗で exit 1 になります。受理ポリシーは評価しないので `policyViolations` は空です。理由 (`input-binding-not-verified`) は、要件を立てたときに `inputConditions.code` に残ります
- **違反は不正の認定ではありません。** 問題パッケージの保存に失敗したまま再開すると、条件が外れた状態で試験が続きます (受験者の画面には、確かめられないと出続けます)。採点者が受験者と確かめてください
- **合っていても、条件が守られた証明にはなりません。** 補助の状態は編集画面の自己申告で、改造した編集画面には条件が効きません
- Web の検証画面は、同じ結果を試験束縛のカードに表示するだけで、受理の判定はしません

## 終了コード

| Code | 説明 |
|------|-------------|
| 0 | 検証成功 |
| 1 | 検証失敗 / エラー (ZIP の同梱ソースが `proof.content` と一致しない場合を含む) |

既定は 1 (fail-closed) です。0 になるのは全 proof の検証を最後まで終えて合格したときと `--help` だけで、外部 Analyzer が解決しないまま止まる等で途中で終わった場合も 1 になります (#315)。

### 複数の提出物を並列に検証する

CLI は渡された入力を 1 件ずつ順に検証します (並列実行のオプションはありません)。PoSW を再計算する `full` は 1 イベントあたり約 9 ms かかるので、提出物が多いときは `xargs -P` でプロセスを並べてください。入力ごとにログと exit code を分けておくと、どの提出物が落ちたかを後から拾えます (まとめて 1 プロセスに渡すと exit code は全体で 1 つになります)。

```bash
# submissions/ の ZIP を 4 並列で検証し、入力ごとに logs/<名前>.log と logs/<名前>.exit を残す
mkdir -p logs
find submissions -name '*.zip' -print0 |
  xargs -0 -P 4 -I {} sh -c '
    name=$(basename "$1" .zip)
    typedcode-verify "$1" > "logs/$name.log" 2>&1
    echo $? > "logs/$name.exit"
  ' _ {}

# exit code が 0 でなかった (= 検証失敗かエラー) 入力
grep -L '^0$' logs/*.exit
```

exit code の意味は上の表と同じです (0 = その入力の全 proof が合格、1 = 失敗かエラー)。並列数はコア数とメモリ (ZIP 1 件ぶんを展開して持つ) に合わせて決めてください。

## 提出物の照合 (ZIP の同梱ソース)

ZIP 入力では、proof ごとに、同梱されたソースが `proof.content` (検証済みの本文) と**バイト単位で一致するか**を照合し、結果を `--- Submission ---` 節に出します。proof を検証しても、同梱ソースが同じ内容である保証にはならないためです (採点するソースが、検証したものとずれます)。

```
--- Submission ---
Source:      valid.js  MISMATCH (differs from proof.content)
  source 32 bytes, proof.content 1 bytes, first difference at byte 0
```

| 表示 | 意味 | exit code |
|---|---|---|
| `MATCH` | 期待名のソースが `proof.content` とバイト単位で一致 | 影響なし |
| `MISMATCH` | 期待名のソースが `proof.content` と違う | **1** |
| `AMBIGUOUS` | 対応するソースを一意に決められない (読めない proof や欠番が先にある、以前の editor が書いた ZIP でソースどうしが上書きされている) | **1** |
| `UNCHECKABLE` | proof に `filename` / `content` が無く、比較できない。ZIP にソースがあるときだけ失敗 | ソースがあれば **1** |
| `MISSING` | 期待名のソースが ZIP に無い (警告) | 影響なし |
| `! Source file not matched to any proof` | どの proof の期待名にも当たらないソース (警告。`--- Submission (ZIP) ---` 節) | 影響なし |

- **対応規則**: 期待名は proof の `filename` と `language` から、editor の export と同じ手順で作ります (同名のタブは `_proof` / `_proof_1`… の順に `main.c` / `main_1.c`…。別のタブが `main_1.c` という名前なら、その番号を飛ばして `main_2.c`。タブ名の `/` と `\` は `_` に置き換わり、`../main` は `__main.c`)。名前の推測や、内容が一致する別名のソースの探索はしません。詳細は [system-spec §5.2.1](../../docs/system-spec.md)
- **比較は厳密一致**: 改行 (CRLF / LF)・BOM・末尾の空白・Unicode 正規化は**正規化しません**
- `Integrity: PROVEN` は変わりません。proof 自体は改ざんされていないので、提出物の不整合は整合性の判定ではなく、総合の合否 (exit 1) と `Submission failed:` の行に出ます
- JSON 単体の入力は同梱ソースが無いので `Submission: not checked` と出ます
- **採点に使うのは、`MATCH` したソースか、`proof.content` です**。`MISMATCH` したソースは採点に使わないでください。同梱ソースは ZIP を展開すればそのまま読めるので、不一致のときも元のソースは失われません

## ソースの書き出し (`--extract-sources`)

`--extract-sources <dir>` を付けると、ZIP 入力の proof ごとに `<dir>/<proof のベース名>/` を作って 3 つを書きます (`<proof のベース名>` は proof の ZIP 内ファイル名から `.json` とフォルダを除いたもの。`main_proof.json` なら `main_proof`)。

```
graded/
└── main_proof/
    ├── submitted.c    # ZIP に同梱されていたソースの原文バイト (期待名で対になったもの)
    ├── verified.c     # proof.content (検証済みの本文)
    └── report.json    # 照合の状態と検証結果の要約
```

| ファイル | 内容 | 書かれる条件 |
|---|---|---|
| `submitted.<ext>` | 同梱ソースの原文バイト (BOM・改行もそのまま) | 照合が `match` または `mismatch` のとき。`MISSING` / `AMBIGUOUS` / `UNCHECKABLE` のときは書かない (他の proof のソースをこの proof の提出物として見せないため) |
| `verified.<ext>` | `proof.content` | チェーン (Hash Chain / Metadata) が検証に通ったとき。改ざんされた proof の本文は「検証済み」の名では出さない |
| `report.json` | `submission` (`status` は `match` / `mismatch` / `missing-source` / `ambiguous` / `uncheckable`)、`files`、`verification` (`valid` / `chainValid` / `metadataValid` / `integrity` / `errorMessage`) | 常に |

- **不一致でも検証失敗でも `submitted` は書きます**。コードの回収を、検証の結論に妨げさせないためです。`MISMATCH` のときは `submitted.<ext>` (提出されたもの) と `verified.<ext>` (proof が記録していたもの) が別のファイルとして並びます。採点に使うのは `match` した `submitted` か `verified` です
- **元のソースを上書きしません**: 入力の ZIP は読むだけです。書き出し先のファイルは排他的に作成し、`<dir>/<名前>/` が既にあるときはその proof を**書かずにエラー** (exit 1) にします (再実行しても黙って別名を作りません)。シンボリックリンクも辿りません
- **`<dir>` の外には書きません**: ディレクトリ名は ZIP エントリ名から、`<ext>` は期待されるソース名 (proof の `filename` / `language` から作った名前) から作りますが、どちらも改ざんされうる値なので、最後のパス区切りより後ろだけを取り、文字・数字・`._-` 以外は `_` に置き換え、先頭の `.` を除きます。`../x` や絶対パスは書き出し先を動かせません。拡張子が英数字でなければ `txt` になります
- 複数の入力が同じ名前のエントリ (`main_proof.json` など) を持つときは、同じ実行の 2 つ目以降に `_2`, `_3`… を付けます。元のエントリは `report.json` の `input` / `proofEntry` に残ります
- 書き出しの失敗 (既存のディレクトリ・書き込み権限など) は exit 1 です。それ以外で exit code は変わりません (検証・照合の規約のとおり)
- JSON 単体の入力には同梱ソースが無いので、警告を出して何も書きません。孤立ソース (どの proof にも対にならなかったファイル) は書き出しません。ZIP を展開して読んでください

## 対応形式

| 形式 | 拡張子 | 説明 |
|--------|-----------|-------------|
| 単一ファイル | `.json` | 1 タブの証明 |
| ZIP | `.zip` | スクリーンショット付き。exam/class はタブ毎に独立した `*_proof.json` を N 個含み、**全件**検証する (1 件でも fail なら exit 1) |

## 検証ステップ

1. **ファイル解析**: JSON / ZIP を読み込み (ZIP は構造判定 `isProofFile` で全 proof を抽出)
2. **チェーン検証**: シーケンス連続性 / タイムスタンプ単調性 / previousHash 整合 / ハッシュ再計算
3. **PoSW 検証**: legacy 1.2.0 の proof だけ。仕様が定める反復回数 (10,000 回) で再計算して検証 (`--mode fast` ではスキップ。iterations の整合性は確認)
4. **メタデータ再計算**: paste/drop/bulk insert を再カウントし `isPureTyping` を再判定
5. **content replay**: `contentChange` 等を再生して最終コードと照合
6. **署名済みチェックポイント検証**: 任意。サーバ署名・連結ハッシュ・時刻整合を検証
7. **試験束縛検証** (ADR-0006): `proof.exam` があれば root 束縛 (自己完結) を検証し、`--exam-package` 指定時は署名・packageHash・問題内容ハッシュ・time-box まで検証する。**`--exam-package` を渡したのに `exam` ブロックが無い proof は invalid (exit 1)** — 採点ゲートを黙って無効化させない (#218)

**新仕様 `typing-proof@2` の proof** (#933 / #1141): `kind: "typing-proof"` と `specVersion: 2` を持つ proof (`version` は持たない) も、legacy 1.2.0 の proof と同じ出力 (三層保証・`--result-json`・exit code) で検証します。proof ごとに仕様を見分けるので、2 つの形式の proof を同じ ZIP・同じ実行で混ぜて検証できます。

- **出力**: `--- Details ---` に `Spec:` と、チェーンに記録された言語の切り替えの履歴 (`Language history:` の下に `event #N: <言語>`) を出します。`--result-json` には `spec` と `languageHistory` が付きます
- **新仕様の検査**: 申告の `language` はチェーンの言語の履歴の最後と一致が要り、書き換えると落ちます (`failedCheck: "metadata"`)。署名 cp の鍵・token の鍵・出題者鍵は、同梱の registry にある鍵だけを信頼します (任意の鍵を信頼させる口はありません)。staging の鍵は `--allow-staging-keys`、beta の鍵は `--allow-beta-keys` を付けたときだけ数えます (付けなければ、legacy と同じく時刻の証拠に数えないだけで、失敗にはしません)
- **試験**: `--exam-package` に `exam-package@2` を渡すと、署名・packageHash・識別子・問題の hash・starter・許可言語までの束縛を 1 つの検査として検証します (`--- Exam binding ---` に `Binding: PASS / FAIL`)。別のパッケージや改ざんしたパッケージ、legacy の `.tcexam` では失敗します
- **時刻アンカー**: 新仕様の署名 cp も、事後の一括署名 (post-hoc) を legacy と同じ規則で照合します (#939)。正直な proof の Timeline は legacy と同じ条件で `ANCHORED` になり、疑いがあれば `PARTIAL` に下がって `Post-hoc batch signing suspected` の行が出ます (整合性と exit code は変わりません)。照合の結果が無い場合だけは、照合していないものを「事後ではない」と読ませないよう `PARTIAL` で止め、出力に理由を 1 行出します (試験の `EXAM-T0` は影響しません)

- **PoSW がありません**: 仕様に PoSW が無いので、`--mode fast` にしても省く検査が無く、`Integrity` は `PROVEN` になりえます (「PoSW を再計算していない」の注意も出ません)
- **最初の署名より前も時刻の幅を見ます**: 長い履歴を作り置いて最後だけに署名した proof は、`Density:` が疎 (sparse) になり、Timeline は `PARTIAL` に下がります。開始から 50 秒を超えて署名を取れなかった正直な proof でも同じになります (整合性と exit code は変わりません。`--require-anchor-density` を付けたときは不受理になります)

編集の原因・検索と置換などの記録の表示は[操作の記録](#操作の記録)、SEB の記録の照合は [SEB の要件](#seb-の要件---require-seb)、試験の入力条件との照合は[入力条件の要件](#入力条件の要件---require-input-conditions)を見てください。

### 対応する版

検証できるのは、検証規則を持つ legacy の `1.2.0` と新仕様 `typing-proof@2` だけです (#995)。それ以外の版 (`1.0.0`・`1.1.0`・beta 版にだけ出た `typing-proof@1`・この検証器が知らない新しい版) と、版が無い・読めない proof は、検査を 1 つも実施せずに **exit 1** にします。

- `Error:` に対応していない版である旨を出し、`Integrity` と各検査の行は `NOT EVALUATED` になります。**改ざんが見つかったという意味ではありません**。検査していないので、正しいとも正しくないとも言えない状態です
- `--result-json` は `failedCheck: "version"` になり、`support` が付きます (例: `{"status": "unsupported", "declared": {"version": "2.0.0"}, "code": "version-not-registered"}`)。対応している proof には `support` は付きません
- 新しい版の proof なら、最新の verify-cli で検証してください。`1.0.0`・`1.1.0` の proof には、当時の規則で検証したと言える検証器がありません
- 版は `1.2.0` なのに構造が合わない proof は、`failedCheck: "metadata"` と `support.status: "malformed"` になります

`--exam-package` の `.tcexam` が未知の `formatVersion` のときは、形式不正とは別の文言 (新しい形式なら最新の verify-cli を使う旨) を stderr に出して exit 1 です。

> 注: export 前アテステーション (`preExportAttestation`) の `signature` は **CLI でも verify(web) でも検証しません**。新しい proof では `'unsigned'` で、旧い proof に残る HMAC 値は legacy として読むだけです (署名は [#415](https://github.com/shinyaoguri/typedcode/issues/415) でやめました。どちらの proof も検証結果は同じです)。人間ゲートの暗号的な証拠は **セッション開始トークン** (ADR-0017) が担い、公開鍵レジストリだけで**オフライン検証**されます (`--require-root-anchor` 参照)。analysis レポート (ADR-0009) は advisory で判定には使いません。

検証はすべてオフラインで完結します (ネットワークアクセスなし)。

## ビルド

```bash
npm run build      # 型検査 (tsc --noEmit) + esbuild で dist/cli.js に bundle
npm run dev        # watch モード (esbuild)
npm run test:dist  # build 済みの dist/cli.js を素の node で叩く smoke test
```

ビルドは `scripts/build.mjs` (esbuild) が `src/cli.ts` を起点に shared・jszip などの依存をすべて取り込んだ単一の `dist/cli.js` を出力します。`--analyzer` で渡す外部モジュールは実行時に読み込まれるので bundle には含まれません。

## アーキテクチャ

```
src/
├── cli.ts         # CLI エントリポイント
├── verifyInput.ts # 入力 1 つの読み込み・検証・表示
├── args.ts        # 引数・フラグの解析と検証 (純関数)
├── verify.ts      # 検証ロジック (@typedcode/verifier を呼ぶ薄いラッパ)
├── analyzers.ts   # 外部 Analyzer の読み込みと契約バリデーション
├── output.ts      # 結果の整形
└── progress.ts    # 進捗表示
```

## 動作要件

- Node.js >= 24.0.0

## 依存関係

版は各パッケージの `package.json` を参照してください (README には書き写しません)。

| パッケージ | 用途 |
|---------|---------|
| @typedcode/shared | コア型と検証ロジック (ZIP 処理を含む) |
| @typedcode/verifier | 検証の入口 (shared の仕様別の入口を包み、公式の信頼を明示的な値で渡す) |
