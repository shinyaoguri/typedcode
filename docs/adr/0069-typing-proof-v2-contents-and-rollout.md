# ADR-0069: typing-proof@2 に編集の原因と SEB の記録を入れ、exam-package@2 と同時に切り替える

- **Status**: Accepted (実装は Follow-ups の sub-issue。2026-12-20 に決定 2・3 の `edit.kind`・`group`・置換の件数を、#1139 の観察に合わせて改めた。決定 9 で残した中断・再開・分岐の扱いは [ADR-1151](1151-receipt-transitions-without-server-state.md))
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

ただし、**公開の型 (`monaco.d.ts`) には `detailedReasons` が無い**。版を上げると黙って変わりうる。上の表は実装を読んだ結果で、書いた時点では実ブラウザで観察していなかった。

**追補 (2026-12-20)**: [#1139](https://github.com/shinyaoguri/typedcode/issues/1139#issuecomment-7870986825) で観察すると、次の点が上の表と違った。値は `packages/e2e/tests/monaco-edit-reasons.spec.ts` が固定する。

- クイックフィックスは `codeAction` ではなく、名前の変更と同じ `unknown` で届く
- IME の変換の 1 文字目は、打鍵と同じ `type` で届く
- Backspace・Delete・Tab・エディタの中のドラッグは `cursor` の `executeCommand(s)` で、`detailedSource` の名前で見分ける。行の削除や整形など一部のコマンドは、名前の付いた `unknown` になる
- undo / redo の値は `applyEdits` で、イベントの `isUndoing` / `isRedoing` でしか分からない
- 「すべて置換」は、隣り合う一致をまとめる。1,000 か所以上では、全体が 1 件の編集になる

## Considered Options

### 編集と原因の結び方

- **Option A: `contentChange` に原因の項目を足す。** Pros: 1 つの編集を見れば原因が分かり、対応先の欠けや食い違いが起こらない。置換と #1016 が同じ仕組みで済む。Cons: ハッシュ対象の項目が 1 つ増え、イベントの hash の式が変わる (版を上げるなら同じ)。
- **Option B: 操作のイベントを別に記録し、編集から番号で参照する。** Pros: 編集の形が変わらない。Cons: 参照先の無い番号・重複・順序の逆転を、検証器が扱うことになる。イベントも増える。
- **Option C: 記録は変えず、順番と時刻から推定し続ける。** Pros: 版が要らない。Cons: 置換と上書き、補完と自動閉じを今と同じく区別できない。

### 検索語と置換の文字列

- **記録しない**: Pros: 証明に余計な文字列が入らない。置換で入った文字列は、編集の `data` にすでにある。Cons: 何を何に置き換えたか、何を探したかが、記録だけでは読めない。
- **置換を実行したときだけ残す**: Pros: 置換の内容が読める。Cons: 検索だけの操作は残らない。
- **検索だけでも残す**: Pros: コードを探した過程まで追える。Cons: コードに関係ない文字列も証明に入る。記録の量が増える。

### SEB の記録の載せ方 (#1052)

- **Option D: チェーンの外に、署名付きの記録を並べる** (#1052 の案 C)。Pros: `contentChange` などのイベントに触らない。Cons: 記録を取り除いても検証が落ちない。最上位のキー集合は固定なので、どのみち版が要る。
- **Option E: 署名付きの記録を、イベントとしてチェーンに入れる** (#1052 の案 D)。Pros: 取り除けばチェーンが壊れる。いつ記録したかが、ほかの操作との順番で分かる。Cons: 新しいイベントの種類が要る。版を上げるなら欠点にならない。

### 公開の時期

- **Option F: `v2027.2.0` に間に合わせ、`typing-proof@1` は正式版に出さない。** Pros: `typing-proof@1` は beta にしか出ておらず (`v2027.2.0-beta.8` から)、本番の `v1.5.1` は legacy を書く。出さなければ、維持する古い仕様は legacy 1.2.0 だけのままになる。SEB の試験を 2027 年の前期から使える。Cons: 2 月までの作業が多い。
- **Option G: `v2027.2.0` は `@1` で出し、`@2` は 8 月に出す。** Pros: 2 月に無理をしない。Cons: 維持する仕様が 3 つに増える。SEB の指定 (#1051) が前期に間に合わない。
- **Option H: `v2027.2.0` は `@1` で出し、2 月の間に `@2` を出す。** Cons: 数週間だけ使った `@1` を、ずっと読み続けることになる。

## Decision

**A・E・F を採り、検索語と置換の文字列は、検索だけのときも残す** (2026-12-19 のメンテナの決定)。

### 1. 同時に作る仕様

| 仕様 | `@1` からの違い |
|---|---|
| `typing-proof@2` | PoSW を外す。`contentChange` に `edit` を足す。新しいイベントを足す (決定 3・5・6・9)。root は `exam-package@2` だけを受ける |
| `session-token@2`・`signed-checkpoint@2` | `poswIterations` を外す。`proofSpec` は `typing-proof@2` |
| `exam-package@2` | 署名の対象に `seb` を足す |
| `seb-attestation@1` (新しい) | SEB の記録の署名付き envelope |

組めるのは上の組だけで、`@1` と `@2` を混ぜたものは拒否する。タグは仕様ごとに分ける。`.tcclass` は署名が無く、この組に入らない。SEB の指定は、`ClassPolicy` の項目として足す。

### 2. 編集の原因 `edit` (#964・#1016)

`typing-proof@2` のハッシュ対象に `edit` を加える。`contentChange` では必須、それ以外では null で、キー集合は完全一致とする。

```ts
edit: {
  kind: 'type' | 'composition' | 'paste' | 'cut' | 'delete' | 'drag' | 'drop'
      | 'replace' | 'replaceAll' | 'suggest' | 'snippet' | 'inlineCompletion' | 'codeAction'
      | 'command' | 'undo' | 'redo' | 'program' | 'unknown';
  group: number;   // 1 回の変更イベントの編集に同じ番号を振る (複数カーソル・すべて置換)
  replacementSource: 'typed' | 'pasted' | 'internal' | 'mixed' | 'unknown' | null;
}
```

- `replacementSource` は、置換の文字列の出どころ。`replace` と `replaceAll` では null にせず、それ以外では null にする
- **決められないときは `unknown`** にし、形から推定した値を入れない。`detailedReasons` が無い・知らない値のときも `unknown` にする
- `kind` の一覧は、実装の最初に実ブラウザで観察してから固定する。Monaco の版を上げる PR で一覧が変わったら落ちるテストを置く
- **2026-12-20 のメンテナの決定** (#1140): 観察に合わせて `delete`・`drag`・`drop` を足す。分けないと、`command` の大半が Backspace になり、外から落とした文字列が `unknown` に混ざって、貼り付けと同じに扱えない。`codeAction` は、今の Monaco では見分けられないので editor は記録しないが、見分けられるようになったとき版を上げずに使えるように残す
- `group` は 1 回の変更イベントに 1 つ。IME の変換の途中のように、1 回の操作が複数の変更イベントに分かれるときは、別の番号になる
- これは editor の申告で、改造した editor は偽れる (ADR-0068 の 9 行目)

### 3. 検索と置換の記録と判定 (#964)

イベントを 2 種類足す。どちらも、コードへの編集としては扱わない。

| イベント | いつ | `data` |
|---|---|---|
| `searchPerformed` | 検索語を使ったとき (次・前の一致へ移る、置換を実行する、欄を離れる、ウィジェットを閉じる)。1 文字打つたびには記録しない。直前の記録と同じ条件なら記録しない。空の検索語も記録しない | 検索語・その出どころ・`regex`・`matchCase`・`wholeWord` |
| `replacePerformed` | 置換がコードを変えたとき。その編集より前に記録する | 検索語・置換の文字列・それぞれの出どころ・`regex`・`matchCase`・`wholeWord`・`preserveCase`・`group`・`matchCount` |

- `replacePerformed` と編集は、同じ `group` で結ぶ。件数は `matchCount` (一致の数。1 以上の整数で、数えられなければ null) に残す。編集の数は、隣り合う一致がまとまるので件数にならない (2026-12-20 に改めた)。一致が 0 件の置換はコードを変えないので、検索としてだけ残る
- 出どころの値は `replacementSource` と同じ 5 つ。検索語は、選んだ文字列から Monaco が自動で入れることがあるので、そのときは `internal` にする
- 文字列は先頭の 1,000 文字までとし、元の長さを添える。大きな文字列を検索欄に貼っても、証明が膨らまないようにするため
- ウィジェットを開いただけでは記録しない。実行しなかった置換の文字列も記録しない
- これらの文字列は、全イベントを持つ証明 (Tier F) にだけ入る。分析用の派生物 (Tier A・S) には入れない ([ADR-0024](0024-data-minimization-tiers.md))

判定は次のとおりにする。

- **貼った検索語は、外部入力に数えない**。記録には残るが、コードを変えないので Pure Typing も崩さない
- **置換の文字列の出どころが `pasted` か `mixed` で、それがコードを変えたら、外部からの貼り付けと同じに扱う**。Pure Typing は false、外部入力の文字数に足す。`regex` で `$1` などを使った置換は、既存のコードが混じるので、文字数は上限として示す
- 置換欄へ貼っただけでは、外部入力として記録しない。いまは貼った時点で `externalInput` が残り、実行しなくても Pure Typing が崩れている
- `internal` は、貼った文字列がそのセッションのコピーと一致するときで、内部の貼り付けと同じに扱う。`unknown` は不明として示し、いまの形による判定を続ける
- 判定は編集の `edit` だけで決める。対応する `replacePerformed` が無いときは、その欠けを表示し、整合性の失敗にはしない
- 検索欄・置換欄の文字列を、「セッションの中で書いた文字列」の根拠には使わない。使うと、外部の文字列を検索欄に通すだけで内部の貼り付けに見せられる (#969 で塞いだ経路)
- `isSuspiciousBulkInsert` と、`bulkInsertEvents` の照合は変えない

editor の「取得する情報」の案内は、いま「エディタに入力したコードの内容」までしか書いていない。検索語と置換の文字列も記録すると、書き手を切り替える前に書き足す。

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

### 9. 時刻受領証の最小の形 (#726 の流れ 2)

できれば同じ版に入れる。次の形に絞り、決定 8 の期限に間に合わなければ次の版へ回す。SEB と切り替えの時期は待たせない。

- **`checkpointReceived`**: 署名 cp を受け取ったことを、`checkpointIndex` と、envelope (payload・署名・`keyId`・`algorithm`) の hash で記録する。署名は Workers の秘密鍵が無いと作れないので、このイベントから後の記録は、その署名の発行より前には作れない。payload だけの hash では時刻を推し量って先に計算できるので、署名まで含める
- 下界が付くのは、このイベントから後だけ。受け取る前に記録したイベントには付けない
- 検証器は、hash が証明に入っている署名 cp と一致することと、その cp が指すイベントより後にあることを確かめる。食い違えば整合性の失敗にする。対応する署名 cp が証明に無いときは、失敗にせず、下界に数えないことを示す
- 応答が届かなければ記録しない。再送で同じ envelope を受け取っても 1 回だけ記録する。届く順序が逆になっても、それぞれを別に扱う
- **export のときに取る最後の署名 cp では、記録しない**。記録すると、その後ろに署名の無い末尾ができて、`anchored` にならない。受領の記録だけをきっかけに、次の cp も作らない
- 例: 受領証 A の後に 15 分オフラインになり、復旧して B を受け取って提出したとき。オフラインの区間は「A の発行より後、B の発行より前に作られた」とだけ示し、15 分の連続した作業とは書かない

試行や分岐の管理、途中の中断の承認は入れない。実時間の自動入力 (ADR-0068 の S1) には、どの形でも効かない。

## Consequences

### Positive

- 置換欄を通した持ち込みが塞がり、検索しただけの利用者は巻き込まない
- 補完・自動閉じ・置換・貼り付けを、文字列の形ではなく操作で区別できる
- 形式の切り替えが 1 回で済む。期限に間に合えば、維持する古い仕様も増えない

### Negative / Trade-offs

- 編集の原因は、Monaco の公開されていない項目に頼る。無くなれば `unknown` が増え、判定は今と同じ水準に戻る
- `contentChange` が 1 件ごとに数十バイト大きくなる
- 期限に間に合わなかった入力条件と受領の記録は、もう 1 回の版上げになる
- 検索語と置換の文字列には、コードに関係ない文字列が入りうる。証明を受け取る人には、それも見える
- beta で作った `typing-proof@1` の記録と `exam-package@1` の配布物は、Option F では読めなくなる

### Follow-ups / 残課題

承認の後に、次の sub-issue を切る (受け入れ条件は素案)。9 と 10 を除いて、上から順に依存する。

| sub-issue | 受け入れ条件の素案 |
|---|---|
| 1. Monaco が返す編集の原因を、実ブラウザで観察する | 打鍵・IME・括弧・補完 (キーとマウス)・置換・すべて置換・undo・複数カーソルの値の表がある。確かめていない環境を書いてある (手動)。Monaco の版で値が変わると落ちるテストがある (自動) |
| 2. 仕様: `@2` の式・payload・固定ベクタ | 新しい固定ベクタがあり、`@1` のベクタは変わらない。`@1` と `@2` を混ぜた組・`posw` の付いたイベント・`edit` の欠けや余分なキーを、それぞれ拒否する (自動) |
| 3. 検証器と凍結 proof | `verifyProofBySpec` が `typing-proof@2` を読む。正常と改変の凍結 proof がある。`posw` が `not-applicable` になり、`fast` でも `proven` になる (自動) |
| 4. Workers: `@2` の token・署名 cp の発行 | `@1` の token で `@2` の cp を求めると 400 になる (2026-12-20 に 409 から改めた。今の Workers は、要求と token の食い違いを版によらず 400 で断る)。発行したものが検証器を通る (自動) |
| 5. editor: 記録 | 置換欄へ貼って「すべて置換」すると、Pure Typing が false になり、検索語と置換の文字列が残る。検索だけでも検索語が残り、Pure Typing は変わらない。1,000 文字を超える検索語は切り詰めて、元の長さが残る。「取得する情報」の案内に検索語と置換の文字列がある。撮影の失敗と、再開したときの環境の確認が残る (自動: E2E) |
| 6. `exam-package@2`: 形式・/author・editor (#1051) | SEB の指定を解錠の前に読める。`seb` を書き換えると署名の検証が落ちる。`@1` を開くと「対応していない版」と出る (自動) |
| 7. SEB の記録 (#1052・#1054) | 両 Issue の受け入れ条件に加えて、別の proof から移した `sebAttestation` を拒否する (自動) |
| 8. verify・verify-cli の表示 | 編集の原因の内訳・検索と置換の内容と、「その版では記録しない」「不明」を分けて出す。Web と CLI の値が一致する (自動) |
| 9. 残った文字の由来の集計 (#1016) | 決定 4 の表の 6 例がテストにある (自動)。`@2` の公開は待たせない |
| 10. 署名 cp の受領の記録 (決定 9) | 受け取った cp の記録が残り、hash か順序を書き換えると落ちる。応答の消失・再送・順序の逆転・再読み込みで、正直な記録が落ちない。export の後も `anchored` のままになる (自動)。期限に間に合わなければ次の版へ回す |
| 11. 既定の切り替えと `typing-proof@1` の扱い | 新しいタブが `@2` になる。決定 8 の 2 か 3 のどちらにしたかを、Issue に残す。round-trip の E2E が通る (自動) |

#1016・#1025・#1052 の受け入れ条件は、この ADR では差し替えない。変える必要が出たら、その Issue にコメントして判断を待つ。

## References

- [#964](https://github.com/shinyaoguri/typedcode/issues/964)、[#965](https://github.com/shinyaoguri/typedcode/issues/965)、[#726](https://github.com/shinyaoguri/typedcode/issues/726)
- [ADR-0068](0068-threat-model-and-drop-posw.md) (脅威モデルと PoSW)、[ADR-0053](0053-versioned-verification-contracts.md) (版の規則)、[ADR-0064](0064-seb-mode-with-config-key-attestation.md) (SEB)、[ADR-0065](0065-maintenance-month-releases.md) (メンテナンス期間)、[ADR-0005](0005-input-type-policy.md) (InputType の方針)、[ADR-0024](0024-data-minimization-tiers.md) (データ最小化)
- [system-spec §4.11](../system-spec.md)、`packages/shared/src/specs/`、`packages/shared/src/typingProof/structuralEdit.ts`、`packages/editor/src/tracking/OperationDetector.ts`
