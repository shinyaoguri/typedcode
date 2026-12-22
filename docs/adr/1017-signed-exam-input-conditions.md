# ADR-1017: 外部からの貼り付け・ドロップと入力の補助の指定を、`exam-package@2` の署名の対象に入れる

- **Status**: Accepted (実装は Follow-ups の sub-issue)
- **Date**: 2026-12-23
- **Deciders**: @shinyaoguri
- **PR / Commit**: (#1017 を閉じる PR)

## Context

外部からの貼り付けは、いまも `externalInput` として証明に残る。ただし、出題者がそれを許したのか禁じたのかは、証明にも配布物にも無い。受験者は貼ってよいかを知れず、採点者は口頭や紙の指示を思い出して判断するしかない。補完や括弧の自動閉じも、効いていた設定は証明に残る ([ADR-0019](0019-editor-assist-declaration.md)) が、出題者が切ることはできない。

[ADR-0069](0069-typing-proof-v2-contents-and-rollout.md) の決定 7 は、2027-01-31 までに設計が決まれば、入力条件を SEB の指定と同じ `exam-package@2` に入れるとした。この版はまだ凍結していない。メンテナは次のことを決めている (#1017 のコメント)。

- 指定できるのは、外部からの貼り付けとドロップの許可・禁止と、補完・括弧の自動閉じ・自動インデントを切ること (前者は 2026-12-19。後者は、記録だけにするとした同じ日の決定を 2026-12-22 に改めた)
- 補助の指定は弱めることだけにする。今より強い補助を有効にする値は作らない (2026-12-22)
- 指定が無ければ今と同じ動作にする (2026-12-19)
- 禁止した試験では、editor はその操作を受け付けず、理由を画面に出す。拒んだことは証明に残さない (2026-12-21)
- 拒めずに入った外部入力は、記録と配布物の条件を照合して採点側が示す (2026-12-21)
- 解錠・編集・保存・提出は止めない (2026-12-21。#1024・#1027 と共通)

残っているのは、キーの形、受験者への案内、支援技術への配慮、SEB を指定した試験での扱い、判定の表である。

## Considered Options

### Option A: 真偽値 1 つ (`allowExternalInput: boolean`)

- Pros: いちばん短い
- Cons: 「指定していない」を表せない。古い配布物や指定し忘れと、許可したことを区別できない

### Option B: null か、項目ごとの指定を持つ組 (`input: null | { externalText, assist }`)

- Pros: 指定なし・許可・禁止を分けられる。`seb` と同じ形なので、検査も画面も同じ作りにできる。貼り付けと補助を別々に指定できる
- Cons: 入れ子が 1 段増える

### Option C: 貼り付けとドロップを別々に指定する

- Pros: 細かく決められる
- Cons: 片方だけを禁じる場面が無い。貼り付けを禁じてドロップを許すと、同じ文字列が入る

### Option D: 方針の名前だけを入れる (`inputPolicy: 'closed-book'`)

- Pros: 作問画面の選択肢が少ない
- Cons: 名前の意味を editor と検証器が別に持つので、版によって意味がずれうる

### 補助の指定の細かさ

- **3 項目の on / off (採用)**: 補完・括弧の自動閉じ・自動インデント。出題者が意味を説明でき、editor でも独立に切れることを実測した ([#1315](https://github.com/shinyaoguri/typedcode/issues/1315))
- **Monaco の設定をそのまま並べる (不採用)**: 細かく決められるが、項目の名前と意味が Monaco の版で変わり、署名の対象に入れると古い配布物の意味がずれる
- **補完を段階に分ける (不採用)**: 「単語だけ」のような段階は言語ごとに中身が違い、出題者が結果を予想できない

## Decision

**Option B を採り、補助は 3 項目の on / off にする。**

### 1. 署名の対象に足すキー

`exam-package@2` の core に `input` を足す。

```ts
input: null | {
  externalText: null | 'allow' | 'deny';
  assist: null | { completion: boolean; brackets: boolean; indent: boolean };
}
```

ほかの値・欠けたキー・余分なキーは拒む (`seb` と同じく完全一致で検査する)。`externalText` と `assist` がどちらも null の組も拒む。「何も指定しない」の書き方を `input: null` の 1 つにするため。

| `externalText` | 意味 | editor の動作 |
|---|---|---|
| `null` | 指定なし | 今と同じ。受け付けて、外部入力として記録する |
| `"allow"` | 許可 | `null` と同じ。採点側は「出題者が許可した」と示す |
| `"deny"` | 禁止 | 受け付けず、理由を画面に出す |

`assist` の 3 つは、`true` が「今と同じ」、`false` が「切る」。`assist: null` は指定なしで、今と同じ。

| `false` にした項目 | editor の動作 |
|---|---|
| `completion` | 候補も引数のヒントも出さない。自動だけでなく、Ctrl+Space とコマンドパレットから呼んでも出さない。スニペットとインライン補完を含む |
| `brackets` | 括弧・引用符・コメントを自動で閉じない。選択範囲を囲まない |
| `indent` | 改行したときに字下げしない |

- `seb` と同じく、暗号化しない側に置く。解錠の前に、受験者に条件を示せる。書き換えは出題者の署名が防ぐ
- editor は、条件を**起動時に 1 回**、署名を確かめた問題パッケージから決める。起動の後には変えない (SEB の指定と同じ。#1054)
- 切った補助は、受験者が試験の途中で戻せない。実際に効いている設定は、今までどおり証明の宣言 (`editorAssist`) に残す。いまの宣言には自動インデントと単語の補完の値が無いので、宣言の版を `editor-assist/2` に上げて足す。`typing-proof@2` は宣言の中身を検査しないので、凍結した固定ベクタは変わらない
- /author は、貼り付けも補助も「指定しない」を既定にする。`exam-package@1` には足さない。`.tcclass` には、補助だけを同じ 3 項目で足す ([#1315](https://github.com/shinyaoguri/typedcode/issues/1315))

### 2. 何を「外部」とするか

いまの記録の区別をそのまま使い、新しい線を引かない。

| 操作 | 扱い |
|---|---|
| ほかのアプリやページからの貼り付け (キー・メニュー・コマンドパレット) | 外部 |
| 問題文・入出力例・ターミナルの出力からコピーした文字列の貼り付け | 外部 (コードの欄からのコピーではないため。いまも外部として記録する) |
| 文字列やファイルのドロップ | 外部 (中身によらない。いまと同じ) |
| 置換欄への外部からの貼り付け・ドロップ | 外部。欄に入れる時点で受け付けない (「すべて置換」でコードに入るため) |
| 検索欄への貼り付け | 対象外 (コードに入らない) |
| 答案のタブどうしのコピー・切り取りと貼り付け | 対象外 |
| 日本語入力の確定・補完・自動インデント・音声入力 | 対象外 (外部入力に数えない。補完と自動インデントを切るかは `assist` で決める) |

切り取った自分のコードは、本文にはもう無い。いまは再起動するとコピーの控えも消えるので、貼り戻すと外部に見える。禁止の試験でこれを拒むと答案が失われるため、**再開のときに、証明に残っている `copyOperation` の文字列から控えを作り直す**。これは禁止を入れる前に直す。

### 3. 例: 貼り付けを禁止した試験

受験者が、外部からの貼り付け・答案の中の複製・日本語入力の確定を順に行う。

| 順 | 操作 | 本文 | 証明に残るもの | 画面 |
|---|---|---|---|---|
| 1 | ブラウザで調べたコードを貼る | 変わらない | 何も残らない | 「この試験では、外からの貼り付けとドロップはできません。答案の中のコピーと貼り付けは使えます。」 |
| 2 | 自分が書いた関数をコピーして、別の場所へ貼る | 入る | `copyOperation` と `insertFromInternalPaste` | 今と同じ通知 |
| 3 | コメントに日本語を打って確定する | 入る | composition 系の `contentChange` | 何も出ない |

- 英語の文言は "Pasting or dropping text from outside is turned off for this exam. You can still copy and paste within your answer."
- 案内は既存の通知の領域に出し、支援技術にも読み上げさせる。ダイアログは出さず、フォーカスも動かさない。同じ操作を続けても、案内は 1 つにまとめる
- 試験の開始画面には、監督コードを入れる前から、貼り付けの条件と切ってある補助を 1 行ずつ出す。例:「この試験では、次の補助を切ってあります: 補完、括弧の自動閉じ」 ("These typing aids are turned off for this exam: completion, auto-closing brackets")。指定なしのときは何も出さない
- 補助を切った試験では、候補が出ないだけで、操作のたびの案内は出さない。試験中も、切ってある補助を見返せるようにする
- 拒んだ文字列は、本文・証明・ログのどこにも残さない

### 4. 判断できないとき

答案・保存・救出・提出は、どの行でも止めない。

| 起きたこと | editor | 検証 |
|---|---|---|
| 配布の後に条件を書き換えた | 出題者の署名が合わないので、開始画面で断る (今と同じ) | 問題パッケージとの束縛が落ちる |
| 出題者が条件を変えて配り直した | 別の `packageHash` の試験として扱う。途中の答案の条件は変わらない | 受けたときのパッケージでだけ束縛が通る |
| 知らないキー・知らない値がある | 「対応していない形式」として断る。既に始めた答案には影響しない | パッケージを読めないと示す。整合性は別に検証する |
| `exam-package@1`・legacy の `.tcexam` | 条件が無い。今までの扱いのまま | 照合の対象外 |
| 再開したが、保存したパッケージを読めない | 条件を「指定なし」として続け、「入力条件を確かめられない」と常時出す。補助も今と同じに戻る。外部入力と、補助の実際の状態は記録に残る | 渡されたパッケージの条件で照合する |
| 貼り付けの検出が働かない (Monaco の変更など) | 拒めずに本文へ入る。編集の原因が `paste`・`drop` として残る | 記録から違反を示す |
| 補助を切れない・状態を読めない (Monaco の変更など) | そのまま続ける。読めた値だけを宣言に残し、読めない値は null にする | 指定と違う、または確かめられないと示す |

### 5. 採点側の照合 (Web と CLI で共通)

shared に、記録と条件を照合する純関数を 1 つ置き、検証 Web と verify-cli が同じ結果を使う (`sebEvidence.ts` と同じ形)。材料は、整合性を通った証明と、束縛の検査をすべて通った問題パッケージの値だけにする。

結果は、貼り付けと補助で 1 つずつ出す。照合できない理由は両方に共通で、1 回だけ示す。

**貼り付けとドロップ**

| 状況 | 結果の code | Web の表示 | CLI で要件を立てたとき |
|---|---|---|---|
| 禁止で、外部入力の記録が無い | `external-input-none` | 「禁止。外部入力の記録は無い」 | 受理 |
| 禁止で、外部入力の記録がある | `external-input-recorded` | 「禁止。外部入力の記録が N 件」と、その位置 | 違反 |
| 許可 | `external-input-allowed` | 「出題者が許可」 | 受理 |
| 指定なし | `external-input-not-specified` | 「指定なし」 | 受理 |

**入力の補助**

| 状況 | 結果の code | Web の表示 | CLI で要件を立てたとき |
|---|---|---|---|
| 切る指定があり、すべての宣言がそのとおり | `assist-as-specified` | 「指定どおり切ってあった」と、その項目 | 受理 |
| 切る指定があり、切れていない宣言がある | `assist-differs` | 「記録が指定と違う」と、その項目と位置 | 違反 |
| 切る指定があり、宣言が無い・その値を読めない | `assist-declaration-missing` | 「確かめられない」 | 違反 |
| 3 つとも `true` | `assist-allowed` | 「出題者が許可」 | 受理 |
| 指定なし | `assist-not-specified` | 「指定なし」 | 受理 |

**照合できない (共通)**

| 状況 | 結果の code | Web の表示 | CLI で要件を立てたとき |
|---|---|---|---|
| パッケージを渡していない | `input-package-not-provided` | 出さない | 違反 |
| 束縛を確かめられない | `input-binding-not-verified` | 「照合していない」と理由 | 違反 |
| `typing-proof@2` でない | `input-unsupported-spec` | 出さない | 違反 |
| 整合性が落ちた | (照合しない) | 出さない | 整合性の失敗だけを出す |

- 要件は採点者が明示して立てる (`--require-input-conditions`)。立てなければ、受理の結論も `valid` も終了コードも変えない (ADR-0043・0061)
- 「指定なし」は、SEB の要件と違って違反にしない。SEB は「受けた証拠」を求めるが、こちらは破る条件が無いため
- 数えるのは、`externalInput`、内部の貼り付けの記録と結び付かない `edit.kind` の `paste`・`drop`、`replacementSource` が `pasted`・`mixed` の置換だけにする。プロセス要約の `externalInputCount` は使わない。音声入力や単語予測が記録される `insertReplacementText` まで含み、支援技術の利用者を違反にしてしまう
- 同じ貼り付けが `externalInput` と編集の 2 件に残るときは、1 件に数える
- 内部の貼り付けの記録 (`insertFromInternalPaste`) があるのに、その証明だけでは元のコピーを確かめられないものは、違反に数えず、件数を別に示す。別のタブ (別の問題) からコピーすると、正直な記録でもこの形になる
- 補助で比べるのは `false` の項目だけにする。`environmentProbe` は 1 つの証明に複数残る (開始・再開・タブへの復帰) ので、すべての宣言を見る。`assist-differs` と `assist-declaration-missing` の両方に当たれば `assist-differs` を出す
- 補助の宣言は editor の自己申告で、入力の速さや形から補助の有無を推測しない
- 結果の文は「記録がある」「記録が指定と違う」までにとどめ、不正とは書かない

### 6. 支援技術を使う受験者

- 音声入力・単語予測・読み上げソフトのうち、文字列をクリップボード経由で入れるものは、禁止の試験では使えない。editor はこれを見分けられず、見分けようともしない ([配慮のポリシー](../accessibility-accommodation-policy.md) の原則 2)
- 補助を切ると、打鍵の負担が大きい受験者には妨げになりうる
- 配慮は出題者が配布物で行う。同じ `examId` で `variant` を分け、`externalText` を `allow` にした、または `assist` で補助を残した配布物を渡す。`variant` は URL と証明に載るので、**`A`・`B` のような意味の無い名前にし、配慮や障害を示す語を使わない**。ほかの受験者にも同じ名前の付け方をする
- 証明にもパッケージにも、許可した理由は入れない。誰にどの配布物を渡したかは、教育機関が TypedCode の外で管理する
- /author は、貼り付けの禁止か補助を切ることを選んだときに、この手順への案内を出す

### 7. SEB を指定した試験

`seb` と `input` は独立に指定できる。片方からもう片方を決めない。

- SEB は外部からの貼り付けを、SEB の設定で封じる。その設定が何かは `configKeys` からは読めないので、「SEB だから禁止」とは示さない
- SEB の外で開いた (`sebAbsent`) ときも `input` は効く。SEB を指定した試験で貼り付けを禁じたいなら、両方を指定する。補助は SEB の設定では切れないので、`assist` で指定する。/author は、SEB だけを指定したときにそう案内する

## Consequences

### Positive

- 受験者は、貼ってよいかを始める前に知れる。採点者は、出題者の署名した条件と記録を同じ画面で見比べられる
- `typing-proof@2` の凍結したベクタを変えない
- 支援技術の利用者を、記録の形だけで違反にしない

### Negative / Trade-offs

- 改造した editor には効かない。記録も残さない改造や、宣言を偽る改造なら、照合でも分からない
- 問題文の例をコピーして貼ることも拒む。文字列の写し間違いが起きうる
- 拒んだ操作は証明に残らないので、採点者は試みたことを知れない (2026-12-21 の決定)
- 配慮のための配布物を分ける手間が、出題者にかかる
- 補助を切った試験と切らない試験では、打鍵の記録を同じ条件で比べられない

### Follow-ups / 残課題

実装は次の 4 つに分け、#1138 の sub-issue にした。受け入れ条件の正本は各 Issue。1〜3 は 2027-01-31 までに main へ入れる。間に合わなければ、ADR-0069 の決定 7 のとおり次の版へ回す。4 は後でもよい (署名の対象も証明の形も変えない)。3 の切り替える部分は、授業・課題の #1315 と同じものを使い、先に着手した方が作る。

| sub-issue | 受け入れ条件の要点 |
|---|---|
| 1. 形式と作問画面 ([#1321](https://github.com/shinyaoguri/typedcode/issues/1321)) | `input` の null・片方だけ・両方の指定を署名・検証できる。両方 null の組・知らない値・欠けたキー・余分なキー・書き換えを拒む。/author で選べて、既定は「指定しない」 (自動) |
| 2. editor が貼り付けを受け付けない ([#1322](https://github.com/shinyaoguri/typedcode/issues/1322)) | 決定 3 の 3 つの操作が、表のとおりになる。メニュー・コマンドパレット・ドロップ・置換欄でも本文が変わらない。切り取った後に再起動しても、自分のコードを貼り戻せる。拒んだ文字列が証明に無い (自動: E2E)。開始画面と案内の before / after を載せる |
| 3. editor が補助を切る ([#1323](https://github.com/shinyaoguri/typedcode/issues/1323)) | 3 項目をそれぞれ切れる。C・Python・TypeScript で、Ctrl+Space とコマンドパレットからも候補が出ない。再開とタブの追加の後も切れていて、宣言に残る。指定が無ければ今と変わらない (自動: E2E)。開始画面の before / after を載せる |
| 4. 採点側の照合 ([#1324](https://github.com/shinyaoguri/typedcode/issues/1324)) | 決定 5 の 3 つの表のすべての行がテストにあり、Web と CLI の結果が一致する。`insertReplacementText` だけの証明を違反にしない (自動) |

## References

- [#1017](https://github.com/shinyaoguri/typedcode/issues/1017)、[#1024](https://github.com/shinyaoguri/typedcode/issues/1024)、[#1027](https://github.com/shinyaoguri/typedcode/issues/1027)、[#964](https://github.com/shinyaoguri/typedcode/issues/964)、[#1138](https://github.com/shinyaoguri/typedcode/issues/1138) (凍結の時期)、[#1315](https://github.com/shinyaoguri/typedcode/issues/1315) (授業・課題の補助の指定と、editor での実測)
- [ADR-0069](0069-typing-proof-v2-contents-and-rollout.md) 決定 7・8、[ADR-0064](0064-seb-mode-with-config-key-attestation.md)、[ADR-0063](0063-exam-workspace-unlocks-in-its-own-gate.md)、[ADR-0061](0061-monitoring-evidence-as-opt-in-acceptance-requirements.md)、[ADR-0043](0043-acceptance-policy-separated-from-integrity.md)、[ADR-0019](0019-editor-assist-declaration.md)
- `packages/shared/src/specs/typingProofV2/examPackage.ts`、`packages/shared/src/sebEvidence.ts`、`packages/editor/src/app/StaticEventListeners.ts`、`packages/editor/src/core/SessionContentRegistry.ts`、`packages/editor/src/tracking/editorAssist.ts`
