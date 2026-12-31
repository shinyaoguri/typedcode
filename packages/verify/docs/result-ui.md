# packages/verify — 結果画面 (分析カード・三層保証バッジ・プロセス要約・操作の記録・レイアウト)

結果画面の枠 (コード・下のパネル・左右のサイドバー)、カード・バッジ・シークバー・チャートを触るときに読む。[AGENTS.md](../AGENTS.md) から移した節。

## 画面の枠 (#1442)

拡張機能を入れた VS Code for the Web の並びにする。枠の色と寸法は [workbench-look.md](../../app-ui/docs/workbench-look.md)。

| 場所 | 要素 | 中身 |
|---|---|---|
| 中央 | `#result-main` | パンくず (提出物・ファイル名・「読み取り専用」) と、コード (`#code-preview`) だけ |
| 下のパネル | `#result-panel` (`ui/WorkbenchLayout.ts`) | 4 つのタブ。**書いた過程** (`process`): 再生の操作・帯の図・既存のグラフ / **操作の記録** (`operations`) / **確かめた根拠** (`evidence`): チェーン・PoSW・時刻アンカー・試験束縛・授業の教材・仕様と言語 / **画面の記録** (`screens`): 画像の一覧と、画像・監視・離脱の行 |
| 右のサイドバー | `#result-side` | **確かめたこと**: 最上部の 2 つの文・`#assurance-strip`・気づいたことの一覧・「根拠を見る」 / **書き方（参考）**: タイピング・プロセス要約・分析のカードと統計 |
| 左のサイドバーの下 | `#timeline` (`ui/TimelineSection.ts`) | プロセス要約の節目 |

- **開閉**: タブの列の右端のボタンと、VS Code と同じ鍵 (Ctrl/Cmd+J = パネル、Ctrl/Cmd+Alt+B = 右のサイドバー)。開閉は localStorage に覚え、壊れた値は既定に戻す (`services/LayoutPreferencesService.ts`)。右は、自分で開閉するまでは画面の幅で決める (1100px 未満は閉じておく)。700px 未満では並べる幅が無いので、開くとコードと下のパネルの上に重ね、「根拠を見る」で閉じる。大きさは覚えない
- **閉じるときにフォーカスが中にあれば、開閉のボタンへ戻す**。鍵は結果を出している間だけ効かせ、開いているダイアログの後ろの枠は動かさない。AltGr (Ctrl+Alt として届く)・変換中・押しっぱなしでは動かさない
- **検証中・プレーンテキスト・画像の表示では、枠も節目も出さない**。出し入れは `ResultPanel` だけが行い、タブを切り替えたときは帯の図・節目・画像の一覧を一緒に捨てる (`ResultPanel.clearAnswerViews`)。前の答案のものを次の答案のものに見せない
- **カードは箱にしない**: 区切りは 1px の線と 22px の見出し。見出しは `button` で、開閉は `ui/resultCards.ts` だけが変える (`.expanded` と `aria-expanded` をそろえるため)
- **「書き方（参考）」には成功・警告・危険の色を使わず、良し悪しの判定ではないと添える**。「確かめたこと」と隣り合うので、色を付けると検証の結果に見える
- **「気づいたこと」と根拠を離しすぎない**: 根拠のカードは下のパネルにあるので、「根拠を見る」がパネルを開いてタブへフォーカスを移す

### 書いた過程の帯の図

- 値を作るのは純関数 `charts/processLanes.ts`、描くのは `charts/ProcessLanesView.ts`。字の数え方は、プロセス要約の挿入・削除・実行の数と同じ (shared の `insertedCharCount`)
- **時刻は検証前の proof の値**なので、数でないもの・負のものが混ざっても崩れないようにする。印の数は区切りの数 (`LANE_BINS`) で抑え、イベントの件数だけ要素を作らない
- 棒の高さは文字数の平方根に比例する。一度に入った長い挿入 1 つのために、打った字の棒が見えなくなるのを防ぐ。図にもそう書いてある (`lanes.scaleNote`)
- 図を押すと、その時刻へ再生が移る。キーボードでは、すぐ上の再生のスライダーが同じ操作になる
- 画面の外にいた間は、記録がある所だけを帯にする。何をしていたかは書かない
- 高さは枠に合わせて縮む: 再生の状態の知らせが出てグラフの枠が低くなったら、字の行を縮めて目盛りまで収める
- 「マウス軌跡」は、位置の記録が無い答案では図の代わりに「マウスの記録はありません」と出す (`#mouse-none`)。空白のままだと、描けていないのか記録が無いのか分からない

### 画面の記録の一覧

- `ui/ScreenRecords.ts`。画像を選ぶと、再生の位置がその時刻へ移り、拡大表示が開く
- **確かめられなかった画像を、確かめた画像と同じに見せない**: 状態 (検証済み・画像欠損・記録と合わない・確かめていない) を必ず言葉で添える。画像が無いときは「画像はありません」とだけ書き、検査したかどうかは検査の行が言う

### 検査していない答案

対応していない版と構造不正の答案 (`ResultData.evaluated` が false) も、読めた分のコード・図・節目・画像を出す。確かめたものに見せないために:

- 「書いた過程」は再生の状態の知らせ (`#seekbar-replay-state` の `unsupported`)、タイムラインと「書き方（参考）」は `.unchecked-note` で、確かめていない記録の値だと添える
- 画像は、照合の相手の記録を確かめていないので、一覧・拡大表示・統合グラフの説明のどれでも「検証済み」「記録と合わない」と言わない (提出物に無いことだけは言う)。画像の行も「未評価」とだけ出す
- 時刻アンカーのチップは、「未アンカー」ではなく「未評価」と書く (`data-temporal` は shared の値のまま)

## 提出物の一覧 (#1443)

提出物が 2 件以上あるとき、タブの列の先頭に「提出物の一覧」を足す。提出物 1 件を 1 行にして、どれを開くかを選ぶ所で、判定は作らない。

| 役割 | 場所 |
|---|---|
| 行の単位 | `services/submissionGroups.ts` (純関数)。ZIP 1 つ・開いたフォルダの中の学生ごとのフォルダ・単体の proof で 1 件。proof の無いもの・ソース・README・画像は数えない |
| 行の値・件数・並べ替え・名前の絞り込み | `services/submissionRows.ts` (純関数) |
| 表・キーボードの操作 | `ui/SubmissionListView.ts` (`#submission-list`) |
| いつ出すか・いつ描くか | `ui/controllers/SubmissionListController.ts` |

- **一括の投入で 2 件以上になり、何も開いていなければ一覧を出す**。何か開いていればタブを足すだけで、切り替えない。閉じた一覧は、サイドバーの見出しのボタン (`#submission-list-btn`) で開き直す。1 件以下に戻ったらタブを消す。開いている答案をすべて閉じたら、一覧へ戻る
- **一覧を出している間は、どのファイルもアクティブにしない**: サイドバー・`VerifyTabManager`・結果パネルの 3 か所を外し (`TabController.showSubmissionList`)、下のパネル・右のサイドバー・タイムラインも結果パネルごと隠す
- **値は 1 件の画面と同じ定義**: 記録は `verdictHeadline`、時刻は三層保証の `temporal` と `tabTrust` の issue、時間は shared の `typingDurationMs`、長さは最後の本文の文字数、帯は `charts/processLanes.ts`。一覧のための別の数え方を作らない
- **検査していないものを「改変は見つかりません」に数えない**: 対応していない版・読めないファイル・取り消し・検証中は別の種類 (`RecordKind`) にし、印の形と文を分ける。検査していない記録の時間・長さ・帯は薄くして、確かめていないと添える
- **複数の proof を持つ提出物**: 合わない → 未確認 → 問題なし の順で重いものを出し、全部がそうでなければ件数を添える。その proof を「ファイル」の先頭に置き、行を開くとそれが開く。時間はいちばん長いもの、長さは合計。帯は、それぞれの記録の始まりをそろえて重ねる (イベントの時刻はファイルごとの経過時間なので)
- **点数・順位・疑いの度合いを付けない**。並べ替えは名前・時間・長さだけ (記録・時刻の重さで並べると、順位に見える)
- **横軸は全行で同じ経過時間** (いちばん長い記録に合わせる)。見出しにその幅を書く
- **描くのは一括の終わりに 1 回、検証が 1 件終わったらその行だけ**。行の要素は作り直さない。proof から取り出した小さい値 (`ProofFacts`) だけを持ち、イベント列は持たない
- 照合の単位 (`services/folderSubmission.ts`。開いたフォルダ全体で 1 つの提出物) とは別: 一覧の行は見渡すための単位で、照合の範囲は変えない

`services/__tests__/submissionGroups.test.ts`・`submissionRows.test.ts`・`ui/__tests__/submissionList.test.ts` と e2e `verify-web-submission-list.spec.ts` が固定する。

## 分析カード (ADR-0009)

- worker が検証後に shared の `runAnalysis` を実行し `VerificationResultData.analysis` で返す。**advisory であって判定ではない** — `valid` / TrustCalculator / タブ status には一切反映しない (ここを破ると ADR-0009 の直交性が壊れる)
- 表示は `AnalysisReportCard` (`#card-analysis`)。severity (`info`/`notice`/`review`)・score/confidence・summary に加え **evidence (event index) をボタンで出す**
- evidence クリックは `document` に `verify:seek-to-event` CustomEvent を dispatch し、`ChartController` が `SeekbarController.seekTo(eventIndex + 1)` で当該イベント適用後の状態へジャンプする (「シグナルを見る → 現場を検分」の 1 クリック化)
- 分析ロジックは shared に置く。verify 側に分析器を書かない (テストの厚みが shared 側にあるため。verify のユニットテストは #135 で導入済みだが純関数中心)
- **分析できなかった分析器を「シグナルなし」と見せない** (#301): `runAnalysis` は分析器ごとに期限 (shared の `ANALYZER_TIMEOUT_MS` = 10 秒) を付け、throw・期限切れ・不正な出力を `AnalysisReport.analyzerStatus` に残して resolve する。解決しない分析器があっても検証結果は期限後に返る。カードは `analysisAvailability` で `complete` / `partial` / `unavailable` を決め、カードの `data-analysis-availability` (状態契約) に出す。`unavailable` (ok の分析器が 0) はバッジを「分析不能」(warning)、`partial` は注記を出し、分析器の一覧に status (`data-analyzer-status`) と message を出す。「分析シグナルなし」は `complete` のときだけ。message と id は外部分析器が決められる未信頼の文字列なので `escapeHtml` を通す。`runProofVerification` の `analyzers` / `analysisTimeoutMs` はテストの継ぎ目 (本番は渡さない)。全滅のとき `summarizeAnalysisForAssurance` が undefined を返し、著述性の signal 数も null になる
- **検査していない証明では「未評価」と出し、「分析シグナルなし」と言わない** (#1320): 対応していない版・仕様と構造不正の証明 (`ResultData.evaluated` が false) は、記録を読めていないので、signal が 0 件でも「手掛かりが無かった」ことにならない。`analysisAvailability` が `not-evaluated` を返し、バッジはほかのカードと同じ「未評価」、著述性のチップには件数を出さない。signal があれば中身には残す。CLI も同じ区別をする
- **分析の材料の節** (#721): `AnalysisReport.coverage` があるとき、signal の後に `.analysis-coverage` を出す (打鍵の試料と状態、挿入した文字数の根拠ごとの内訳)。「シグナルなし」と「見る材料が足りない」を読み分けるための中立の表示で、バッジ・`data-analysis-availability`・警告色には反映しない。`coverage` の無いレポートでは節を出さない (不明であって「十分」ではない)。「対応が取れない」にはマウスでの補完の確定・音声入力・支援技術も入るので、不正を示唆する文言にしない。状態契約は [state-contract.md](state-contract.md)

## 「確かめたこと」の見出しと時刻の文 (#1441)

- `#result-status-title` (見出し) に整合性の文、その下の `#result-status-time` に時刻の文を、別の要素で出す。**1 つの結論 (「検証成功」「警告あり (N 件)」) に畳まない**: 署名の無い練習の記録では、「後からの改変は見つからない」と「時刻の裏付けは無い」がどちらも成り立ち、畳むと正直に書いた記録が疑わしく見える
- 文は三層保証の `integrity` / `temporal` から `services/verdictHeadline.ts` の純関数が選ぶ。整合性が落ちた記録では、落ちた検査を選ぶ。連結が切れていれば、その位置 (イベントの番号) を必ず言う
- 連結が切れた位置は `VerificationResultData.chainBrokenAt`。shared が位置 (`errorAt`) を返すのは legacy だけなので、`services/proofVerification.ts` の `verifyToResultData` が、検査を通ったイベントの進捗を数えて出す (proof 1 件の経路と Worker の提出物の経路が同じこれを通る)
- 整合性の外の error (同梱ソースの不一致・署名の失敗・token の不一致) があっても、整合性の文は「見つかりません」のまま、アイコンと issue の一覧を error にする。試験の束縛の失敗は、shared の `deriveAssurance` が整合性の失敗に数えるので、見出しで「問題パッケージと合いません」と言う
- 検査していない記録では時刻の文を出さない
- **書いた人を疑う言葉 (捏造・偽造・疑い・不正など) を画面の文に使わない**。言ってよいのは「合わない」「入っていない」「確かめられない」まで。打ち消しの文 (「不正の認定ではありません」) だけは使える。ja / en の全文言を `i18n/__tests__/neutralWording.test.ts` が走査する
- **警告の色は、証拠があるのに合わない・足りないものだけに使う**。カードも同じ: PoSW の省略・未アンカー・外部入力・問題パッケージ未読込・「画面共有なし」の選択は中立色にする。画像の行は、欠損を警告、不一致をエラーの色にする (issue の重さと同じ)

## 三層保証バッジ (ADR-0020)

- 右のサイドバーの「確かめたこと」にある `#assurance-strip` に **整合性 / 時刻アンカー / 著述性** の 3 チップ (+ 自己申告 mode の参考チップ) を出す。導出は shared の `deriveAssurance` (**verify 側で再実装しない** — CLI と食い違うため)
- 導出は `TabController.renderResult` で行う (スクショ改竄数を持つのがこの層だけのため)。入力は実証拠のみで **自己申告 `proof.mode` は使わない**。`AssuranceInput` への写像は `proofVerification.buildAssuranceInput` に切り出してあり、verify-cli の同じ写像との一致をパリティテストが固定する (#216)
- **著述性チップは常に advisory**: 判定色 (緑/赤) を使わず破線・中立色。pureTyping + シグナル数の事実併記のみ。ここを判定に見せる変更は ADR-0009/0020 違反
- **外部の入力の記録・出所を確認できない内部ペースト・この証明の中で裏付けた内部ペーストを、別の言葉で出す**: 内部ペーストの記録は editor の申告で、証明は 1 つのタブの記録なので、別のタブから貼った自分のコードと偽の申告は、その証明だけでは見分けられない。Pure Typing を崩したのがその挿入だけなら「外部入力あり」と書かず、記録があるだけで「確認済み」とも書かない。内訳は shared の `inputOriginOf` だけが決め、著述性チップと「タイピング」カード (バッジ・「外部入力」の行) が同じ値を使う。色は Pure Typing かどうかだけで決まり (違えば中立色。検査の失敗ではない。#1441)、内訳では変えない
- 整合性の `partial` (fast で PoSW を省いた) と時刻の `unanchored` は中立色。確かめていない・証拠が無いだけで、合わないのではない (#1441)。時刻の `partial` は warning のまま
- TrustCalculator (issue リスト) とタブ status は詳細表示として併存。三層バッジは語彙、issue は根拠の列挙という役割分担

## PoSW カード (#1185)

- 色・バッジ・反復回数は、`proofVerification` が shared の `summarizePoswCheck` で作った `VerificationResultData.poswCheck` だけで決める。**実行モードや、proof に `posw` があるかどうかから推し量らない**: full でも前段の検査で止まれば再計算は終わっていない。成功の色は `pass` だけ、失敗は `fail` だけで、fast の省略 (`skipped`)・前段で止まったもの (`not-reached`) と PoSW の無い仕様 (`not-applicable`) は中立色にする
- 反復回数は仕様が定める値で、イベントが申告した値は出さない (申告が仕様と違う proof で「その回数を検証した」と読まれる)。説明の文にも回数を書かない (仕様ごとに違う。`translationKeys.test.ts` が見る)
- `poswMode` (fast で省いたか) は、`TrustCalculator`・タブの status・三層保証の `partial` を決める材料で、カードの表示には使わない
- ハッシュチェーンのカードの「検証方式」は、その結果を検証したモード (`verificationMode`)

## プロセス要約カード (Phase 8 W3)

- shared の `summarizeProcess` (純関数) を `buildResultData` で実行し、右のサイドバーの「書き方（参考）」にある `#card-process-summary` に表示。**中立な記述であって疑い表示ではない** (疑いは AnalysisReportCard)
- 節目 (初回実行 / 最長停止 / 最大書き直し / 復帰直後バースト / 外部入力) は、カードではなく左のサイドバーの「タイムライン」に時刻の順で並べる (#1442。二重に出さない)。選ぶと `verify:seek-to-event` で当該イベントへジャンプする (分析カードと同じ経路)。名前と値の文は `ui/processMoments.ts`
- **再生して見る場所の候補** (#1019): このカードの最後に `.coverage-intervals` を出す (`ui/coverageIntervals.ts`)。値は `proofVerification` が shared の `summarizeCoverageIntervals` で作った `VerificationResultData.coverageIntervals` だけで、候補を選んで並べるのも shared の `replayCandidates` (**表示側で数え直さない**。verify-cli と同じ値になることは `specWebCliParity.test.ts` が固定)。先頭の 5 件と残りの件数を出し、ボタンで対応が取れない最初の挿入へ飛ぶ。候補なし・入力なし・試料不足・集計の失敗を別の言葉にし、不正を示す言葉を使わない (`coverageIntervals.test.ts` が ja / en で固定)。カードのバッジ・`valid`・`TrustCalculator` に効かせない。検査を実施していない proof では節を出さない
- 出所を確認できない内部ペースト (`unverifiedInternalPasteCount`) は `externalInputCount` の内数なので、外部入力の件数から引いて別の欄に出す。節目も別の名前で出す (`unverifiedInternalPaste`)
- 抽出ロジックは shared に置く (テストは shared 側)。閾値も shared の `PROCESS_*` 定数が単一ソース
- **再生 (W3-C)**: `SeekbarController` は再生モード `steps` (50ms/イベント・従来) と `x1/x10/x60` (イベント timestamp に比例 — 停止やバーストの緩急が見える) を持つ。`#seekbar-speed` で巡回。**見どころマーカー** は `setKeyMoments(moments)` で `#seekbar-markers` に描画 (kind 別の色・クリックでシーク)。moments は TabController が `summarizeProcess(events)` から渡す
- **再生の描き直しを省く判定は、描いてあるものと比べる (#1081)**: 実時間再生は次のイベントを待つ間も `PLAY_TICK_MS` ごとに tick する (仮想時刻を進め、`onSeek` も毎 tick 呼ぶ)。コードプレビューは「描いた本文と、そのとき作った先頭・末尾の子ノード」と比べて同じなら `innerHTML` を置き換えず、統合グラフのマーカーは `IntegratedChart.updateMarker` が「いま描いている位置」と比べて同じなら Chart.js を update しない。**前に描いた添字だけを覚えて省かない**: 結果パネル (`ResultPanel.render` / `reset`) が同じ `#code-preview code` に書く、ライトボックスの画像送りが `ChartController` 経由でマーカーを画像の時刻へ動かす、同じ件数の別答案に切り替える、のどれでも古い表示が残る。`initialize` は再生 (`ProofReplay`) を答案ごとのものに差し替え、前の答案のマーカーを外す (`draw` は前の答案のマーカーを引き継いで注釈を組むため)。テストは `charts/__tests__/SeekbarPlayback.test.ts` と E2E の `verify-web-seekbar.spec.ts`

## 操作の記録カード (#1145・#1146)

- typing-proof@2 で増えた記録 (編集の原因・検索と置換・撮影の失敗・実行環境の確認・入力の補助の状態) を、下のパネルの「操作の記録」のタブの `#card-recorded-operations` に出す (`RecordedOperationsCard`)。値は `proofVerification` が shared の `summarizeRecordedOperations` で作った `VerificationResultData.recordedOperations` だけで、**表示側で数え直さない** (verify-cli と同じ値になる。`specWebCliParity.test.ts` が固定)
- **中立な記述で、判定ではない**: `valid`・`TrustCalculator`・タブの status に効かせない。バッジの件数は中立色 (検査に通った緑にしない)。不正を示す言葉を使わず、`edit.kind` などの内部の名前も画面に出さない (`RecordedOperationsCard.test.ts` が ja / en の全部の値で固定)
- **記録の有無を 4 つに分ける** (ADR-0068 の決定 3): この版では記録しない (legacy。件数を出さない) / 記録なし / 不明 (`unknown`) / 検査を通らなかった (チェーンが不合格の proof。中身を出さず、通らなかったことだけ)。検査を実施していない proof ではカードごと隠す
- 先頭は答案の文字の由来 (`characterOrigins`。#1146): 合計と、区分ごとの累計と残り。内部コピーの枠に「うち元が外部」を必ず添え、「うち元が不明」は 1 文字以上のときだけ添える。**数えられなかったとき (null) は理由を出し、0 と出さない**
- 何を何に置き換えたかの記録が無い置換 (`detail.replacements.unrecorded`) は、一覧とバッジに記録の欠けとして出す
- 検索語と置換の文字列は利用者が入れた値: `escapeHtml` を通し、属性に入れない。改行と空白はそのまま見せ、文字の向きの指定 (RTL) は `unicode-bidi: isolate` で周りへ広げない。先頭しか記録していない文字列は、元の長さを添える
- 一覧の番号は `verify:seek-to-event` で当該イベントへジャンプ (プロセス要約と同じ経路)

## 署名チェックポイントの受領の節 (#1147)

- typing-proof@2 が残す「署名 cp を受け取った」記録から読める時刻の範囲を、「時刻アンカー」カードの中の `#checkpoint-receipts` に出す (`CheckpointReceiptsSection`)。値は `proofVerification` が shared の `summarizeCheckpointReceipts` で作った `VerificationResultData.checkpointReceipts` だけで、**表示側で数え直さない**。並べる区間も shared の `displayedIssueIntervals` が選ぶ (verify-cli と同じ値になる。`specWebCliParity.test.ts` が固定)
- **書くのは「A の発行より後、B の発行より前」だけ**。その間に何をしていたか・なぜ空いたかを推測する言葉 (オフライン・無操作など) と、不正を示す言葉を使わない (`CheckpointReceiptsSection.test.ts` が ja / en の全部の状態で固定)
- 区間は、2 つの発行の間が長い数件だけを並べ、絞ったときは全件数を添える。下界に数えない受領 (署名 cp が証明に無い・鍵の環境を信頼しない) は、落とさずに件数と理由を出す
- **記録の有無を分ける** (ADR-0068 の決定 3): この版では記録しない (legacy。件数を出さない) / 記録なし / 検査を通らなかった (チェーンか署名 cp が不合格の proof。中身を出さない)。検査を実施していない proof では節ごと隠す
- カードのバッジ・`valid`・`TrustCalculator`・タブの status に効かせない

## 授業の配布物との照合のカード (#1258 / ADR-0715)

- 試験束縛のカードの次の `#card-class-materials` (`ClassMaterialsCard`)。採点者が「配布物 (.tcclass) を読み込む」で原本を渡すと、提出物の一覧 (`attachments.json`) と照合した結果を出す。値は shared の `checkClassAttachments` だけで、**表示側でコードを決めない** (verify-cli の `--class-package` と同じ値になる。`services/__tests__/classMaterialsParity.test.ts` が固定)
- **入力の補助の指定** (#1315 / ADR-1315) も同じカードに出す (`#class-materials-assist`)。値は `checkClassAttachments` が返す `assist` だけ。教材の結果とは別の行で、どちらかが食い違えばバッジは食い違いになる
- **SEB の記録** (#1639) も同じカードに出す (`#class-materials-seb`。`classSebRows.ts`)。検証を通った記録が要るので、原本を渡した時ではなく、表示を組む `classMaterialsView` が shared の `withClassSebEvidence` で添える (原本を渡すのと検証の完了は、どちらが先でもよい)。合わない・外で開いた・記録が無い・対象外を別の言葉で出し、対象外は警告の色にしない。一致でも緑にしない (試験の行と同じ)。SEB を指定していない配布物では行を出さない。バッジに出すのは、教材と補助に知らせることが無いときだけ。CLI との一致は `services/__tests__/classSebParity.test.ts` が固定する
- **表示だけ**: 再検証せず、`valid`・`TrustCalculator`・タブの status に効かせない。食い違いは警告の色までで、エラーの色にしない (一覧は学生のエディタの自己申告)
- **1 回渡せば、同じ提出物の proof すべてに付ける** (`FileController.loadClassPackageForTab`)。同じ提出物かは、タブの `classSubmission.attachments` が同じ配列かで見る。取り込み直したタブでは結果を捨てる
- **出すのは、`mode` が `class` / `assignment` の proof と、一覧のある提出物の proof だけ** (`services/classMaterials.ts` の `classMaterialsView`)。`mode` は自己申告なので、出すかどうかだけに使い、照合には渡さない
- **フォルダに読めていないファイルがある間は照合できない**: 一覧が揃っているか分からないので、「一覧に無い」と見せず、`unavailable` として読めていない旨を出し、読み込むボタンも出さない。読めたら、フォルダに直接ある proof も ZIP と同じく照合できる (#1281)
- 問題の ID と、教材・生成物の名前は未信頼。`escapeHtml` を通して文字として出し、属性に入れない。名前は先頭 10 件までを並べる

## 監視の記録の行 (#722 / ADR-0061)

- 下のパネルの「画面の記録」のタブで、画像の検査の行の下にある行 (`#monitoring-evidence-row`)。値は shared の `summarizeMonitoringEvidence` (verify-cli の `--- Monitoring ---` と同じ要約) を `services/screenshotSummary.ts` の `summarizeTabMonitoring` で作る。CLI との一致は `services/__tests__/monitoringParity.test.ts` が固定する
- **表示だけ**: タブの status・`TrustCalculator`・`valid` には効かせない (受理の判定は verify-cli の `--require-screenshots` / `--require-screen-share`。ADR-0043 決定 6)。行の中にも「表示のみ・不正の認定ではない」旨を出す
- 整合性 (metadata と chain) が通っていない proof と、監視の記録 (撮影・共有の開始・共有なしの選択) が 1 件も無い proof では行を隠す
- **離脱と撮影の行 (`#monitoring-observation-row`、#724)**: 同じ要約の `observation` (共有中の離脱の回数・`SHORT_ABSENCE_MS` 未満の離脱の回数と合計・撮影の記録が付いていない離脱の数・撮影の間隔の最大) を、成功・警告の色を付けずに出す。数え方の定義は shared の `MonitoringObservation`。画面共有の記録が無い proof (`longestCaptureIntervalMs` が null) では行を隠す — 共有していないのを「撮れなかった」と見せない。表示だけで、判定・信頼の issue・分析の優先度には効かせない
- **撮影の契機の名前は `charts/screenshotDatasets.ts` だけで決める (#724)**: 統合チャートの点・ツールチップ・プレビュー・拡大表示が同じ `captureTypeLabel` を使う。`focusRegained` は「編集画面に戻ったときの画面」で、離脱中の画面の証拠に見せない。`captureType` は manifest (未署名) の値なので、知らない値は「その他の撮影」に入れて点を落とさない。契機を足すときはここの表と i18n に足す
- **画像の持ち主はタブの `screenshots` だけ (#1284)**: 重ね表示 (`ScreenshotOverlay`) とライトボックス (`ScreenshotLightbox`) は、渡された `VerifyScreenshot` の画像を出す。画像の ID (`ss-<manifest の index>`) は提出物をまたいで重なるので、画面全体の表を ID で引かない (前に開いた提出物のタブに、最後に開いた提出物の画像が出る)。表示用の URL は `services/screenshotImageUrl.ts` が画像ごとに 1 つ作り、`VerifyTabManager` が、その画像を参照するタブが無くなったとき (タブを外した・フォルダの読み直しで一覧が差し替わった) に解放する。表示中のタブか画像の一覧が替わったら、`TabController` が重ね表示とライトボックスを閉じる。`ui/__tests__/screenshotsPerTab.test.ts` と E2E `verify-web-screenshots.spec.ts` が固定する
- **拡大表示と About は `attachDialogA11y` を通す (#1340)**: role・名前・フォーカスの移動と閉じ込めと復帰・Escape は app-ui の部品が担う。拡大表示は統合グラフの点から開くので、戻り先の canvas に `tabindex="-1"` を付けてある (外すとフォーカスが body に落ちる)。拡大表示の CSS は、開くときの `visibility` を transition に入れない (見えないままの要素にはフォーカスを移せない)

## 監督コードなしの試験の行 (#1624 / ADR-1624)

- 試験束縛カードの `#exam-proctor-code-row`。仕様の結果の limitation `exam-start-not-bound` だけで決め、`startToken` を画面で読み直さない (三層保証の時刻アンカーを `exam-t0` にしないのも同じ値)。CLI との一致は `services/__tests__/specWebCliParity.test.ts` が固定する
- **表示だけ**: 束縛の合否・タブの status・`TrustCalculator`・`valid` には効かせない。監督コードのある試験では行を隠す
- 文は「いつ始めたかは、この記録からは分からない」と、配った側の記録で確かめることまでにとどめる。不審な点としては扱わない (出題者が選んだ形)

## SEB の記録の行 (#1053 / ADR-0064)

- 試験束縛カードの `#exam-seb-row`。値は shared の `summarizeSebEvidence` (verify-cli の `--require-seb` と同じ照合) を `services/proofVerification.ts` が `sebEvidence` に載せたもの。CLI との一致は `services/__tests__/specWebCliParity.test.ts` が固定する
- **表示だけ**: 束縛の合否・タブの status・`TrustCalculator`・`valid` には効かせない (受理の判定は verify-cli の `--require-seb`)
- **照合したときだけ出す**。対象外 (`status: 'not-applicable'`) では行を隠す。理由を出さないのは、SEB を使わない試験の採点者に関係の無い行を見せないため
- **一致でも緑にしない**: Config Key は .seb ファイルから計算できるので、一致は SEB で受けた証明ではない。一致以外は警告の色で、どの文にも「不正の認定ではない」を添える
- 記録の URL とハッシュは受験者が書ける値で、shared が結果に入れない。画面に足さない

## 入力条件の照合の行 (#1324 / ADR-1017)

- 試験束縛カードの `#exam-input-conditions`。値は shared の `summarizeInputConditions` (verify-cli と同じ照合) を `services/proofVerification.ts` が `inputConditions` に載せたもの。CLI との一致は `services/__tests__/inputConditionsParity.test.ts` が固定する
- **表示だけ**: 束縛の合否・タブの status・`TrustCalculator`・`valid` には効かせない (受理の判定は verify-cli の `--require-input-conditions`)
- 出すのは、照合したときと、渡されたパッケージへの束縛を確かめられないときだけ。ほかの照合できない理由では隠す
- 文は「記録がある」「指定と違う」「確かめられない」までにとどめ、不正や違反と書かない (`ui/__tests__/inputConditionsRows.test.ts` が、日英のすべての文を見る)
- 補助の行は `ui/inputConditionsRows.ts` の `assistRows` を、授業の配布物との照合のカードと共有する

## チャートの描画 (#1073 / #1077)

- **グラフ (帯の図 / 統合グラフ / タイムライン / マウス軌跡) は、見えているパネルだけを描く**。下のパネルを閉じているか、別のタブを開いている間は、どれも描かない (#1442)。非選択の `.chart-panel` は `display: none` で寸法が 0×0 なので、そこで canvas を初期化すると描画バッファが 0×0 のまま残り、タブを選んでも何も出なかった (#1073)。見ていないパネルの集計と描画は、長い答案で結果の表示を遅らせていた (#1077)
- 描く・描かないを決めるのは `charts/DeferredChartPanels.ts` の 1 か所。`TabController.renderCharts` が表示中の答案のデータを渡し (`setData`。前の答案で描いた印を捨て、選択中のパネルだけを描く)、`ResultPanel` がタブを切り替えてパネルを表示した**後で** `onChartTabShown` を呼び、まだ描いていないパネルをその時点の答案で描く (`AppController` が `TabController.handleChartTabShown` へつなぐ)。同じ答案で同じパネルを二度描かない。読めるイベントの無い答案では `setData(null)` で材料を捨て、後から前の答案で描かない
- **読めるイベントの無い答案ではチャートの区画 (`#chart-section`) ごと隠す (#1098)**。片付けは `TabController.hideCharts` の 1 か所で、後から描く材料 (`setData(null)`)・シークバー (`SeekbarController.clear`: 再生を止め、events・見どころ・範囲と位置を捨てる。止めないと前の答案の再生が表示中の答案のコードプレビューを書き換え続ける)・共通統計の件数 (`ResultPanel.hideChartSection`) を捨てる。区画に要素を足しても区画ごと隠れるが、その要素が前の答案の状態を持つならここで捨てる。空のグラフや 0 件の統計にしないのは、読めない答案を「イベントが 0 件の答案」と読み違えるため。区画を出すのは `renderCharts` の先頭で、**描く前に出す** (隠したまま描くと描画バッファが 0×0 のまま残る。#1073)
- シークバー・見どころ・共通統計 (`#chart-stats`) の値はパネルに属さないので、どのパネルを選んでいても結果の表示と同時に決まる。ただし統計とイベントの絞り込みを見せるのは、それが効くグラフを選んでいるときだけ (`#chart-section[data-chart]` を CSS が見る。#1442)。統合グラフの表示設定 (イベントの絞り込み) とマーカーの時刻は `IntegratedChart` が描く前から持ち、後から描くときに使う
- **タイムラインとマウス軌跡は、描いたときの寸法のまま伸び縮みする**ので、枠の幅が変わったら描き直す (`DeferredChartPanels.resized`。見えていなければ次に見えたとき。#1442)。帯の図は割合で置いてあるので描き直さない
- 描いたかどうかは `.chart-panel[data-drawn-events]` (状態契約。[state-contract.md](state-contract.md)) に出す。happy-dom にはレイアウトが無いので、描画バッファの寸法は E2E (`verify-web-charts.spec.ts`) が見る
- 速度の系列 (5 秒窓の文字/秒) は統合グラフとタイムラインで `charts/typingSpeedSeries.ts` を共有する (統合グラフは x を ms、タイムラインは time を秒で持つ)。入力 1 件ごとに数えられる時点の範囲を求めて足し合わせる O(N + S) で、旧実装 (毎秒すべてのイベントを走査) と全点が一致することを `charts/__tests__/typingSpeedSeries.test.ts` が旧計算を基準に固定する。打鍵と軌跡の点の `eventIndex` は `charts/eventIndexLookup.ts` の表で引く (`findIndex` と同じく重複は先頭、無ければ -1)

## UI レイアウトの不変条件 (UI レビュー 2026-06-12 / #1442)

- **再生の操作と過程の図は、コードと同じ画面に見せる**: 1280×800 で、開いた直後にコード 8 行以上・再生の操作・帯の図・「確かめたこと」が、スクロールせずに入る。採点の主要な道具なので、カードの下に埋めない。E2E の `verify-web-workbench.spec.ts` が固定する
- **途中の本文は再生 API (`@typedcode/verifier/replay`) がそのまま返す (#812)**: `TabController.renderCharts` が答案ごとに `openReplay(proofData, { allowPartial: true })` で開き、`SeekbarController` は位置ごとに `replay.at(index)` を出すだけで、適用の規則も途中の本文の控えも持たない (Node から使う外部の利用者と、同じ位置の本文が食い違わない)。`allowPartial` なのは、改ざんされた答案や対応していない版の答案も、読めるイベントがあれば再生を見せるため。**再現できていない位置は `#seekbar-replay-state` に必ず出す** (適用できないイベントより後・対応していない版・最後の位置の本文が再生の結果と違うとき)。この表示は再生の状態だけを言い、検証の結論は言わない (検証していない再生を「検証済み」に見せない)。テストは `charts/__tests__/SeekbarController.test.ts` と E2E の `verify-web-replay.spec.ts`
- **シークバー初期化は content をガードにしない**: `TabController.renderCharts` は `proofData.content` の有無に関わらず `seekbarController.initialize` を呼ぶ。本文の無い答案では、最後の位置に再生の結果を出す。content ガードを戻すと本文の無い答案で再生/マーカーが死ぬ
- **読込直後の自動オープン**: `VerificationController.handleComplete` が「アクティブタブが null なら最初に完了した proof を `openTabForFile`」する (提出物が 1 件のとき。2 件以上なら[提出物の一覧](#提出物の一覧-1443)を出す)。ウェルカム画面のまま放置しない
- **三層保証は縦に並べる**: 右のサイドバーは約 300px なので、`#assurance-strip` のチップを 1 行ずつにする。横に並べると、チップの文が縦書きのように折れる
- **分析シグナルの文言は `summaryKey` 優先**: `AnalysisSignal.summaryKey` があれば verify 側で `t()` ローカライズ (shared は i18n を持たないため)。`summary` は英語フォールバック。analyzer に生英語を直書きしない
- **打鍵動態は AnalysisReportCard に統合済み (ADR-0009)**: 旧 `TypingPatternCard` (human/uncertain/suspicious の判定スコアゲージ) は ADR-0023 の非判定方針と緊張するため廃止し、shared の `typingPatternAnalyzer` が `TypingPatternAnalyzer` の所見を `keystroke-content-consistency` 次元の **advisory signal** として `runAnalysis` に折り込む。判定ゲージは持ち込まず issue ベースの手掛かりのみ。**W5 ゲートで `review` には上げない** (critical も notice 止まり)。打鍵動態サンプルが乏しい proof では黙る (★6b 配慮)。verify 側に分析器を書かない原則どおりロジックは shared。
