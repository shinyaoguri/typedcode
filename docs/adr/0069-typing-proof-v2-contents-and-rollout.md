# ADR-0069: typing-proof@2 に編集の原因と SEB の記録を入れ、exam-package@2 と同時に切り替える

- **Status**: Proposed
- **Date**: 2026-12-19
- **Deciders**: @shinyaoguri
- **PR / Commit**: (#964 を閉じる PR)

## Context

`typing-proof@1` は、許すイベントの種類もハッシュの式も固定している ([ADR-0053](0053-versioned-verification-contracts.md))。新しい種類の記録を足すには次の版が要る。版を上げるたびに、書き手・検証器・固定ベクタ・Workers の発行を作り、古い版を読み続けることになるので、要るものは 1 回にまとめたい。

版が要る理由は、すでに 3 つある。

- [#964](https://github.com/shinyaoguri/typedcode/issues/964): 置換欄に外部の文字列を貼って「すべて置換」すると、コードに入った編集は `replaceContent` としてしか残らない。1 行 120 文字以内なら補完と同じ扱い (`isBenignEditorInsert`) になる
- [#1051](https://github.com/shinyaoguri/typedcode/issues/1051): 試験の配布物に SEB の指定を持たせるため、`exam-package@2` を作る (2026-12-19 に案 A に決定)。`typing-proof@1` の root は `exam-package@1` しか受けないので、`typing-proof@2` も要る
- [ADR-0068](0068-threat-model-and-drop-posw.md): PoSW を外す。token と署名 cp の版も上がる

ほかの候補は、[#1016](https://github.com/shinyaoguri/typedcode/issues/1016) (編集の由来)、[#1025](https://github.com/shinyaoguri/typedcode/issues/1025) (環境の変化)、[#1052](https://github.com/shinyaoguri/typedcode/issues/1052)・[#1054](https://github.com/shinyaoguri/typedcode/issues/1054) (SEB の記録)、[#1017](https://github.com/shinyaoguri/typedcode/issues/1017) (入力条件)、撮影の失敗の理由 (#724 から) である。

### 編集の原因は Monaco から受け取れる

editor はいま、編集の種別を範囲と文字列の形から推定している (`OperationDetector`)。2 文字以上の挿入は、補完でも括弧の自動閉じでも `insertReplacementText` になり、選択範囲の上書きも置換も `replaceContent` になる。

一方、editor が使う Monaco 0.57.0 は、変更のイベントに `detailedReasons` を載せている。`monaco-editor` の実装を読むと、次の値が入る。

| 操作 | 値 |
|---|---|
| 打鍵・IME・貼り付け・切り取り | `cursor` の `type` / `compositionType`・`compositionEnd` / `paste` / `cut` |
| 置換・すべて置換 | `cursor` の `executeCommand` で、`detailedSource` が `replace` / `replaceAll` |
| 補完・スニペット・インライン補完・クイックフィックス | `suggest` / `snippet` / `inlineCompletionAccept` / `codeAction` |
| プログラムからの編集 | `setValue` / `applyEdits` / `unknown` |

ただし、**公開の型 (`monaco.d.ts`) には `detailedReasons` が無い**。版を上げると黙って変わりうる。上の表は実装を読んだ結果で、実ブラウザでの観察はまだしていない。

## Considered Options

### 編集と原因の結び方

- **Option A: `contentChange` に原因の項目を足す。** Pros: 1 つの編集を見れば原因が分かり、対応先の欠けや食い違いが起こらない。置換と #1016 が同じ仕組みで済む。Cons: ハッシュ対象の項目が 1 つ増え、イベントの hash の式が変わる (版を上げるなら同じ)。
- **Option B: 操作のイベントを別に記録し、編集から番号で参照する。** Pros: 編集の形が変わらない。Cons: 参照先の無い番号・重複・順序の逆転を、検証器が扱うことになる。イベントも増える。
- **Option C: 記録は変えず、順番と時刻から推定し続ける。** Pros: 版が要らない。Cons: 置換と上書き、補完と自動閉じを今と同じく区別できない。

### SEB の記録の載せ方 (#1052)

- **Option D: チェーンの外に、署名付きの記録を並べる** (#1052 の案 C)。Pros: `contentChange` などのイベントに触らない。Cons: 記録を取り除いても検証が落ちない。最上位のキー集合は固定なので、どのみち版が要る。
- **Option E: 署名付きの記録を、イベントとしてチェーンに入れる** (#1052 の案 D)。Pros: 取り除けばチェーンが壊れる。いつ記録したかが、ほかの操作との順番で分かる。Cons: 新しいイベントの種類が要る。版を上げるなら欠点にならない。

### 公開の時期

- **Option F: `v2027.2.0` に間に合わせ、`typing-proof@1` は正式版に出さない。** Pros: `typing-proof@1` は beta にしか出ておらず (`v2027.2.0-beta.8` から)、本番の `v1.5.1` は legacy を書く。出さなければ、維持する古い仕様は legacy 1.2.0 だけのままになる。SEB の試験を 2027 年の前期から使える。Cons: 2 月までの作業が多い。
- **Option G: `v2027.2.0` は `@1` で出し、`@2` は 8 月に出す。** Pros: 2 月に無理をしない。Cons: 維持する仕様が 3 つに増える。SEB の指定 (#1051) が前期に間に合わない。
- **Option H: `v2027.2.0` は `@1` で出し、2 月の間に `@2` を出す。** Cons: 数週間だけ使った `@1` を、ずっと読み続けることになる。

## Decision

**A・E・F を採る。**

### 1. 同時に作る仕様

| 仕様 | `@1` からの違い |
|---|---|
| `typing-proof@2` | PoSW を外す。`contentChange` に `edit` を足す。新しいイベントを 3 種類足す。root は `exam-package@2` だけを受ける |
| `session-token@2`・`signed-checkpoint@2` | `poswIterations` を外す。`proofSpec` は `typing-proof@2` |
| `exam-package@2` | 署名の対象に `seb` を足す |
| `seb-attestation@1` (新しい) | SEB の記録の署名付き envelope |

組めるのは上の組だけで、`@1` と `@2` を混ぜたものは拒否する。タグは仕様ごとに分ける。`.tcclass` は署名が無く、この組に入らない。SEB の指定は、`ClassPolicy` の項目として足す。

### 2. 編集の原因 `edit` (#964・#1016)

`typing-proof@2` のハッシュ対象に `edit` を加える。`contentChange` では必須、それ以外では null で、キー集合は完全一致とする。

```ts
edit: {
  kind: 'type' | 'composition' | 'paste' | 'cut' | 'replace' | 'replaceAll'
      | 'suggest' | 'snippet' | 'inlineCompletion' | 'codeAction'
      | 'command' | 'undo' | 'redo' | 'program' | 'unknown';
  group: number;   // 1 回の操作で起きた編集に同じ番号を振る (複数カーソル・すべて置換)
  replacement: { source: 'typed' | 'pasted' | 'internal' | 'mixed' | 'unknown'; regex: boolean } | null;
}
```

- `replacement` は `replace` と `replaceAll` のときだけ持つ
- **決められないときは `unknown`** にし、形から推定した値を入れない。`detailedReasons` が無い・知らない値のときも `unknown` にする
- `kind` の一覧は、実装の最初に実ブラウザで観察してから固定する。Monaco の版を上げる PR で一覧が変わったら落ちるテストを置く
- これは editor の申告で、改造した editor は偽れる (ADR-0068 の 9 行目)

### 3. 検索と置換で記録するもの・しないもの (#964)

| 項目 | 決定 | 理由 |
|---|---|---|
| ウィジェットの開閉・検索語 | 記録しない | コードを変えない。検索語を貼っただけの利用者を巻き込まない (#969 と同じ) |
| 置換の実行 | 置換が起こした `contentChange` の `edit` で表す。専用のイベントは作らない | 件数は同じ `group` の数で分かる。0 件の置換はコードを変えないので残らない |
| 置換の文字列 | 文字列もハッシュも足さない | 入った文字列は `contentChange` の `data` にすでにある。短い文字列のハッシュは総当たりで戻せるので、隠す効果も無い |
| 置換の文字列の出どころ | `replacement.source` | 判定に要る |
| オプション | `regex` だけ | `$1` などで既存のコードが混じるかどうかが、数え方に効く。大文字小文字と単語単位は効かない |

判定は次のとおりにする。

- **`pasted` と `mixed` の置換がコードを変えたら、外部からの貼り付けと同じに扱う**。Pure Typing は false、外部入力の文字数に足す
- 置換欄へ貼っただけでは、外部入力として記録しない。いまは貼った時点で `externalInput` が残り、実行しなくても Pure Typing が崩れている
- `internal` は、貼った文字列がそのセッションのコピーと一致するときで、内部の貼り付けと同じに扱う。`unknown` は不明として示し、いまの形による判定を続ける
- `isSuspiciousBulkInsert` と、`bulkInsertEvents` の照合は変えない

### 4. 残った文字の由来は、検証側で導く (#1016)

形式に入れるのは決定 2 の `edit` までとする。「答案に残った文字の由来」は、検証器が `edit` と内容の再生から計算する。新しい記録は要らないので、集計と表示は `@2` の公開を待たせずに後から足せる。数え方は次の例で固定する。

| 操作 | 累計 | 残った文字 |
|---|---|---|
| 外部から `abc` を貼り、`b` を消す | 外部 3 | 外部 2 |
| 続けて undo で `b` を戻す | 外部 3 (増やさない) | 外部 3 |
| 貼った `xy` で、`a` 2 か所をすべて置換 | 外部 4 | 外部 4 |
| 3 つのカーソルで `x` を打つ | 打鍵 3 | 打鍵 3 |
| 外部から貼った `abc` を、内部でコピーして貼る | 外部 3・内部コピー 3 | 外部 3・内部コピー 3 (うち元が外部 3) |
| 由来をたどれない編集 | 不明に数える | 不明に数える |

### 5. SEB の記録 (#1052・#1054)

- **`sebAttestation`**: Workers が署名した `seb-attestation@1` を、丸ごとイベントの `data` に入れる。payload は `kind`・`specVersion`・`proofSpec`・`sessionId`・`chainHash`・`url`・`nonce`・`configKeyHash`・`browserExamKeyHash` (無ければ null)・`serverTimestamp`・`environment` とする
- `chainHash` は、nonce を求めた時点のチェーンの先頭の hash にする。検証器は、それがこの proof の、記録より前のイベントの hash (または root) であることを確かめる。署名 cp が 1 つも無い proof でも、ほかの proof の記録を流用できない
- **`sebAbsent`**: 配布物が SEB を指定しているのに、SEB の外で開いた
- 署名や構造が壊れた記録は、整合性の失敗にする。記録が無いことは失敗にせず、SEB を求める受理要件 ([#1053](https://github.com/shinyaoguri/typedcode/issues/1053)) だけが見る
- Workers に届かなければ記録しないだけで、解錠も受験も待たせない
- nonce の発行に認証を求めるかは、形式に影響しない。実機での Turnstile の結果 ([#1055](https://github.com/shinyaoguri/typedcode/issues/1055)) を見て #1052 で決める

### 6. 撮影の失敗と、環境の確認

- **`screenshotFailed`**: 共有中に撮影できなかったことを、撮影の種類と、閉じた一覧の理由 (フレームが取れない・画像にできない・撮影中に共有が終わった・その他) で残す。例外の文面は入れない。撮影の重なりは次の 1 回にまとめられるので、失敗に数えない
- **`environmentProbe` は、`typing-proof@2` では複数回あってよい**。`data` に `trigger` (`start` / `resume` / `visible` / `periodic`) と `status` (`ok` / `failed`) を必須で足す。最初の版の editor は、開始・再開・タブへの復帰で記録する。定期的に確かめるか、その間隔は [#1025](https://github.com/shinyaoguri/typedcode/issues/1025) で決める。値を足さないので、版は要らない
- 確認と確認の間は「変わらなかった」と書かず、最後に確かめた時刻を示す

### 7. `exam-package@2` の署名の対象

`@1` のキーに `seb` を足す。値は null か `{ configKeys: string[] }` (1〜8 個) で、null でなければ SEB を求める。解錠の前に読める平文の側に置き、出題者の署名で守る。Config Key は `.seb` から誰でも計算できる値なので、平文でよい。

入力条件 ([#1017](https://github.com/shinyaoguri/typedcode/issues/1017)) は、決定 8 の期限までに設計が決まれば同じ版に入れる。決まらなければ次の版に回し、SEB を待たせない。

### 8. 公開の順序と `typing-proof@1`

1. `@2` の式と固定ベクタ → 検証器 → Workers の発行 → editor と /author の書き手、の順に main へ入れる。新しいタブの既定を `@2` に変えるのは最後にする
2. **2027-01-31 までに 1 がすべて main にあれば、`v2027.2.0` は `@2` で出す**。このとき `typing-proof@1` の組は、書き手・検証器・Workers の発行を正式版の前に外し、読むと `unsupported` にする。外す前に、`@1` で残したい記録が無いことをメンテナが確かめる。`@1` の固定ベクタと凍結 proof は作り直さず、`unsupported` になることのテストに使う
3. 間に合わなければ Option G にする。`v2027.2.0` は `@1` で出し、`@1` は以後ずっと読めるようにする
4. どちらの場合も、legacy 1.2.0 の検証は変えない。`@2` を書く版を出した後は、`@2` を読めない版へ戻さない
5. editor は `exam-package@1` を「対応していない版」として断り、壊れたファイルとは別の案内を出す。いまの editor は、新しい `exam-package` も「壊れたファイル」と案内するので、あわせて直す

### 9. この版に入れないもの

時刻受領証 (#726 の流れ 2) は入れない。応答の消失・再送・分岐の扱いが決まっておらず、実時間の自動入力 (ADR-0068 の S1) には効かない。入れるときは次の版になる。`sebAttestation` の記録は、その時点より後のイベントに限って同じ下界を与える。

## Consequences

### Positive

- 置換欄を通した持ち込みが塞がり、検索しただけの利用者は巻き込まない
- 補完・自動閉じ・置換・貼り付けを、文字列の形ではなく操作で区別できる
- 形式の切り替えが 1 回で済む。期限に間に合えば、維持する古い仕様も増えない

### Negative / Trade-offs

- 編集の原因は、Monaco の公開されていない項目に頼る。無くなれば `unknown` が増え、判定は今と同じ水準に戻る
- `contentChange` が 1 件ごとに数十バイト大きくなる
- 受領証と、間に合わなかった入力条件は、もう 1 回の版上げになる
- beta で作った `typing-proof@1` の記録と `exam-package@1` の配布物は、Option F では読めなくなる

### Follow-ups / 残課題

承認の後に、次の sub-issue を切る (受け入れ条件は素案)。上から順に依存する。

| sub-issue | 受け入れ条件の素案 |
|---|---|
| 1. Monaco が返す編集の原因を、実ブラウザで観察する | 打鍵・IME・括弧・補完 (キーとマウス)・置換・すべて置換・undo・複数カーソルの値の表がある。確かめていない環境を書いてある (手動)。Monaco の版で値が変わると落ちるテストがある (自動) |
| 2. 仕様: `@2` の式・payload・固定ベクタ | 新しい固定ベクタがあり、`@1` のベクタは変わらない。`@1` と `@2` を混ぜた組・`posw` の付いたイベント・`edit` の欠けや余分なキーを、それぞれ拒否する (自動) |
| 3. 検証器と凍結 proof | `verifyProofBySpec` が `typing-proof@2` を読む。正常と改変の凍結 proof がある。`posw` が `not-applicable` になり、`fast` でも `proven` になる (自動) |
| 4. Workers: `@2` の token・署名 cp の発行 | `@1` の token で `@2` の cp を求めると 409 になる。発行したものが検証器を通る (自動) |
| 5. editor: 記録 | 置換欄へ貼って「すべて置換」すると、Pure Typing が false になる。貼っただけ・検索欄へ貼っただけでは変わらない。撮影の失敗と、再開したときの環境の確認が残る (自動: E2E) |
| 6. `exam-package@2`: 形式・/author・editor (#1051) | SEB の指定を解錠の前に読める。`seb` を書き換えると署名の検証が落ちる。`@1` を開くと「対応していない版」と出る (自動) |
| 7. SEB の記録 (#1052・#1054) | 両 Issue の受け入れ条件に加えて、別の proof から移した `sebAttestation` を拒否する (自動) |
| 8. verify・verify-cli の表示 | 編集の原因の内訳と、「その版では記録しない」「不明」を分けて出す。Web と CLI の値が一致する (自動) |
| 9. 残った文字の由来の集計 (#1016) | 決定 4 の表の 6 例がテストにある (自動)。`@2` の公開は待たせない |
| 10. 既定の切り替えと `typing-proof@1` の扱い | 新しいタブが `@2` になる。決定 8 の 2 か 3 のどちらにしたかを、Issue に残す。round-trip の E2E が通る (自動) |

#1016・#1025・#1052 の受け入れ条件は、この ADR では差し替えない。変える必要が出たら、その Issue にコメントして判断を待つ。

## References

- [#964](https://github.com/shinyaoguri/typedcode/issues/964)、[#965](https://github.com/shinyaoguri/typedcode/issues/965)、[#726](https://github.com/shinyaoguri/typedcode/issues/726)
- [ADR-0068](0068-threat-model-and-drop-posw.md) (脅威モデルと PoSW)、[ADR-0053](0053-versioned-verification-contracts.md) (版の規則)、[ADR-0064](0064-seb-mode-with-config-key-attestation.md) (SEB)、[ADR-0065](0065-maintenance-month-releases.md) (メンテナンス期間)、[ADR-0005](0005-input-type-policy.md) (InputType の方針)
- [system-spec §4.11](../system-spec.md)、`packages/shared/src/specs/`、`packages/shared/src/typingProof/structuralEdit.ts`、`packages/editor/src/tracking/OperationDetector.ts`
