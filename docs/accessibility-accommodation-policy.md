# 支援技術・IME 配慮ポリシー (★6b)

TypedCode の捕捉・分析・コホート基準が、**IME (各言語の入力方式) や支援技術 (assistive technology) の利用者を不当に不利にしない**ための運用方針。これは UX の細部ではなく**公平性・アクセシビリティの一次要件**であり、誤フラグは差別になりうる。

> **前提となる決定**: 分析・コホートは常に advisory で**判定しない** (ADR-0009/0023)。外れ値は triage であって違反ではない (ADR-0025)。本ポリシーはそれを支援技術・IME の文脈で具体化し、**捕捉層の実挙動を正直に開示**して採点者が正しく解釈できるようにする。

---

## 0. 原則 (決定)

1. **支援技術・IME の利用を不利にしない。** 分析・コホート基準は、これらの利用者を「異常」「自動化」「非ピュアタイピング」として**自動的に不利に扱ってはならない**。最終判断は常に人間 (採点者) にあり、配慮事項を踏まえて行う。
2. **障害情報を収集しない・AT を自動検出して疑わない。** TypedCode は障害の有無や支援技術の種類を**データとして集めない**。配慮は教員・教育機関が**TypedCode の外で**手配する (標準的なアクセシビリティ実務)。ツールは中立に留まる。
3. **捕捉層の実挙動を正直に開示する。** 後述の「既知の偽陽性モード」を採点者・運用者に明示し、`isPureTyping=false` や分析 signal を**機械的にクロと読ませない**。
4. **記述的であって規範ではない** (ADR-0025 再掲)。IME・支援技術・タイピング速度の多様性は正当な分布の幅であり、コホート基準の外れ値はそれ自体では何も意味しない。

---

## 1. 捕捉層の実挙動 (正直な開示)

`isPureTyping` は `InputTypeValidator` の許可/禁止リストが唯一の真実 (ADR-0005)。アクセシビリティ観点での実態:

### IME (日本語/中国語/韓国語などの変換入力) — 不利にならない
- `insertCompositionText` / `deleteCompositionText` / `insertFromComposition` は**許可リスト**にある。→ **IME は `isPureTyping` を false にしない。** 捕捉層では通常タイピングと同等。
- editor がこれらのラベルを付けるのは、Monaco が知らせる composition (開始から終了まで) に範囲で対応付いた編集だけ (#720)。文字種では付けないので、composition を経ずに入った複数文字の 1 行は、日本語などを含んでいても `insertReplacementText` になる。IME の確定は長さによらず composition 系のまま。この対応付けは CDP の合成 composition で確かめたもので、各言語の実 IME での確認は済んでいない。
- リスクは**分析層のみ**: 変換確定でまとまった文字が一度に入る・1 文字あたりの離散打鍵が少ない・打鍵動態が Latin と異なる。これらが focus-burst (バースト挿入) や将来の打鍵動態系アナライザを誤って踏みうる。→ §2 の偽陽性モードで扱う。

### ディクテーション / 音声入力 / 自動修正 / 単語予測 — 不利になりうる (要注意)
- editor は編集の inputType をブラウザ (`beforeinput`) から受け取らない。Monaco の content change (挿入・置換・削除の形と長さ) から `OperationDetector` が推定し、composition 系だけは Monaco が知らせる composition との対応付けで決める (#720)。したがって音声入力・支援技術の入力がどの inputType になるかは、**Monaco にどういう編集として届くか**で決まる。各環境で実際にどう届くかの確認は #720 に残っている。
- これらは環境により `insertReplacementText` と記録されることがある (composition として届く場合は、上の IME と同じく composition 系になる)。`insertReplacementText` は**禁止リスト**にある。→ **`isPureTyping` が false になりうる。**
- つまり **`isPureTyping=false` は「ペースト等の不正」とは限らず、「支援技術による入力」でもありうる。** 両者を捕捉層は区別できない (inputType は Monaco に届いた編集の形から推定するので、同じ形で届いた編集は出自によらず同じ inputType になる)。これは検出で塞げる穴ではなく**原理的な曖昧性**。
- 帰結: `isPureTyping=false` / 「外部入力」signal を**単独でクロと解釈してはならない**。過程リプレイ (ProcessSummary の見どころ) と本人の振り返り (reflectionNote)、そして事前の配慮申請を併せて人間が判断する。

### スイッチ/スキャン入力・視線入力・オンスクリーンキーボード — 分析層で要注意
- 入力が非常に遅い・長い停止が入る → `pauseCount` / `longestPauseMs` が大きくなる。2 秒以上の間隔が 1 分に 15 回を超えると、打鍵動態の「休止が多すぎる」(info) が出る (#1163)。まとまって入力されると focus-burst を踏みうる。いずれも **advisory** で valid 不反映。

---

## 2. 既知の偽陽性モード (採点者向け早見表)

| 配慮 | 捕捉/分析での見え方 | 正しい解釈 |
|---|---|---|
| IME 変換 | バースト挿入 (focus-burst)・離散打鍵が少ない | 正当な入力方式。`isPureTyping` は true のまま |
| ディクテーション/音声入力 | `isPureTyping=false` (`insertReplacementText`)・「外部入力」signal | 不正とは限らない。配慮申請+過程で判断 |
| 自動修正/単語予測 | `isPureTyping=false`・まとまった置換 | 同上 |
| スイッチ/視線/低速入力 | 長い停止 (`pauseCount`)・「休止が多すぎる」signal・バースト | 正当。速度の多様性であって異常ではない |
| スクリーンリーダー併用 | focus/blur の増加 (`focusLossCount`) | 支援ソフト操作由来。離脱=不正ではない |

**コホート基準 (ADR-0025) との関係**: 上記はいずれもコホート分布の正当な外れ値になりうる。AT/IME 利用者を「外れているから精査対象」と扱うのは差別。基準は記述的に用い、配慮事項と併読する。

---

## 3. 試験モードとの緊張 (運用指針)

- 試験モード (ADR-0006/0008) は最も厳格で、ペースト系入力を warning/制約とする。ディクテーション・単語予測が `insertReplacementText` を使うと、これらに依存する受験者が**構造的に不利**になりうる。
- **解決はツールではなく運用**: 教員・教育機関が事前に配慮を手配する — 代替評価、AT の事前承認、または試験モードを使わない選択。TypedCode は配慮の可否を**裁定しない**。
- 事前申請があった受験者については、採点者が `isPureTyping=false` や外部入力 signal を**その文脈で**解釈する (機械的減点をしない)。

---

## 4. やらないこと (非目標)

- 障害・支援技術の有無を**データ収集しない** (proof にもメタにも焼かない)。
- 支援技術を**自動検出して「疑わしい」に分類しない**。
- `insertReplacementText` 等を「支援技術だから許可」と緩めることも**しない** — ペースト回避の抜け穴になるため。曖昧性は**検出ではなく人間の解釈**で吸収する。

---

## 5. 将来課題

- 捕捉層がプラットフォームから支援入力と敵対的ペーストを区別できる信号を得られるなら、偽陽性の一部を減らせる可能性 (ただし現状 editor が記録する inputType (Monaco の編集の形から推定) では区別不能 — 期待しない)。
- ★5 コホート基準の実装時、AT/IME 利用者を基準母集団でどう扱うか (除外/別基準) の具体化。
- 配慮申請の受け渡し (ツール外) を採点ワークフローにどう接続するかの運用テンプレート。

---

## 6. ダイアログの実装規約 (editor)

捕捉・分析の公平性とは別に、editor 自体をキーボード・スクリーンリーダーで使えることも一次要件とする (#305)。**ダイアログを足す・直すときは `packages/app-ui/src/dialogA11y.ts` (`@typedcode/app-ui/dialog-a11y`) の `attachDialogA11y` を使う**。

- 付与するもの: `role="dialog"` / `aria-modal="true"` / タイトルを指す `aria-labelledby` / 本文を指す `aria-describedby`、開いた直後の初期フォーカス、Tab / Shift+Tab の閉じ込め、Escape、閉じたあとの起点へのフォーカス復帰
- 本文の説明は、段落と注意書きだけを自動で拾う (#1665)。初期フォーカスは本文より後ろのボタンに入るので、つながないと「何が起きるのか」が読まれない。一覧・折りたたみ・入力欄・隠れている文・自分で読み上げる欄 (`role="alert"`・`aria-live` など) は入れない。**大事な文は一覧ではなく段落に書く**。開いた後に本文を組み立てるなら、終わりに `describeDialog(dialog)` を呼ぶ
- document に付けるリスナーはヘルパが持ち、`close()` で解放する (冪等)。**閉じる経路 (ボタン・overlay・Escape・プログラムからの close) を 1 つの close 関数に集約し、その中で `close()` を呼ぶ**。経路ごとに解放を書くと取りこぼす
- 閉じさせないダイアログ (`closeOnOverlayClick: false`) は Escape でも閉じない。閉じる手段はダイアログ内のボタンで必ず用意する
- ネイティブ `<dialog>` + `showModal()` は使わない。top layer に出るため `ExamStartGate` (`z-index: 40000`) など既存の重なり規則が変わる
- 破壊的な選択肢があるダイアログは、初期フォーカスを破壊的でない側 (取り消し・再開) に置く。選択が必須のダイアログ (復旧)・書きかけの入力を持つダイアログ (セルフレビューのノート)・進行表示 (書き出し・テンプレート取込の進捗) は Escape で閉じない (`closeOnEscape: false`)
- `index.html` に置いた静的な overlay (`.modal-overlay.hidden` > `.modal-dialog`) は `showStaticDialog(overlay, opts)` で開く。`.hidden` を外して `attachDialogA11y` を付け (名前は `.modal-header h3`)、返す `close()` で解放と `.hidden` の付け直しを 1 回だけ行う
- 閉じさせない画面 (起動を止める `duplicate-instance` / `unsupported-browser` / `boot-failure`、同意が必須の規約、`storage-low` / `processing`、アイドルの警告 (`CountdownDialog`)、lock overlay) も意味付けとフォーカスの置き場は同じにする。閉鎖規則は変えず、Escape は無視する (`closeOnEscape: false`)
- 移行状況: editor のダイアログは移行済み (DOM 生成型・`index.html` の静的 overlay・タブ閉じ確認・`CountdownDialog`・lock overlay・`ExamStartGate` と `ClassProblemLoader` (全画面のゲート / ローダ。Escape では閉じない。#743))。`#clang-loading-overlay` は、取得に失敗したときに「再試行」「編集に戻る」を選ばせるので dialog にしている (#1069。開くと再試行にフォーカスし、Escape は失敗の選択でだけ「編集に戻る」。読み上げは段階が変わったときだけ。それまでは操作を持たない進捗表示で `role="status"` だった = #743)。ゲート / ローダのドロップゾーンは見た目を保つため div のまま `role="button"` + `tabindex="0"` にし、Enter / Space でファイル選択を開く (`ui/components/dropzoneKeyboard.ts`)。メニューボタン (`#settings-btn` / `#explorer-more-btn`) は `aria-haspopup` と、開閉に追従する `aria-expanded` を持つ (更新は `DropdownMenu` の open / close / toggle に集約し、メニューの外から `.visible` を直に外さない)
- role は `dialog` で統一している (確認・警告も含む)。`alertdialog` にするかは未決 (#305)
- メニュー項目から始まる操作は、起点がメニューの中にあれば、閉じたあとの復帰先を**メニューを開いたボタン**にする。ヘルパはメニューボタンの `aria-controls` から辿るので、**メニューボタンには開く popup の id を `aria-controls` で付ける** (`#settings-btn` / `#explorer-more-btn`。メニューを開かないボタン `#download-btn` には付けない)。描き直しで起点が入れ替わるもの (タブの ×) は `fallbackFocus` に関数を渡し、閉じた時点で引き直す
- 自動検査は単体テスト (`ui/components/__tests__/`) と E2E (`packages/e2e/tests/modal-a11y.spec.ts`)。主な画面とダイアログには axe もかけ、既知違反の基準から増えたら落とす (`packages/e2e/tests/a11y-axe.spec.ts`。#728)。axe が見るのは機械で検出できる違反だけで、読み上げの質や操作の通しは見ない。**スクリーンリーダー (VoiceOver + Chrome など) での読み上げは自動化できないので、ダイアログの構造を変えたときは人が確認する**

---

## 7. 関連

- ADR-0005 (InputType 許可/禁止ポリシー = `isPureTyping` の真実)
- ADR-0009 (分析の直交性・advisory・判定しない)
- ADR-0023 (非判定・我々は norms を配らない・データ収集しない)
- ADR-0025 (コホート基準: 外れ値≠違反・記述的であって規範でない)
- ADR-0006/0008 (試験モード)
- `packages/shared/src/typingProof/InputTypeValidator.ts` (許可/禁止リスト)
- `packages/shared/src/processSummary.ts` (`pauseCount` / `focusLossCount` 等のメトリクス)
