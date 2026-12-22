# ADR-1027: 試験中の逸脱には、編集を止めずに、案内・再確認・監督者への相談の 3 段階で応じる

- **Status**: Accepted (実装は [#1326](https://github.com/shinyaoguri/typedcode/issues/1326))
- **Date**: 2026-12-23
- **Deciders**: @shinyaoguri
- **PR / Commit**: (#1027 を閉じる PR)

## Context

試験の途中にも、条件と合わない状態は起きる。禁止した貼り付けを試みる、SEB の外で受け続ける、自動操作の兆候が後から現れる、などである。同じ見え方は、誤検知・支援技術・通信の障害でも起きる。

2026-12-21 に、メンテナは、試験中に編集を保留する手段を持たないと決めた (#1027 のコメント)。[ADR-0008](0008-exam-fullscreen-request-not-enforce.md) は改めない。範囲は、参考の所見と条件の違反の表示・記録・監督者への案内である。残っているのは、監督者に連絡できないときの手順と、試験時間の扱いである。

## Considered Options

- **Option A: 記録だけして、受験者には出さない**。受験者は、直せる誤りにも気付けない
- **Option B: 段階を分けて、受験者に案内する**。直せるものは本人が直し、残るものは監督者へつなぐ
- **Option C: 監督者の端末へ自動で知らせる**。通信と監督用の画面が要る。スコープの外で、通信が切れた端末には効かない

## Decision

**Option B を採る。**

### 1. 3 つの段階

| 段階 | いつ | 画面 | 記録 |
|---|---|---|---|
| **参考** | 自動操作の兆候、確かめられない項目 | 試験中は何も出さない。開始画面でだけ知らせる ([ADR-1024](1024-check-exam-environment-before-unlock.md)) | `environmentProbe` (既存) |
| **案内** | 禁止した貼り付け・ドロップをした。フルスクリーンから出た | その場の短い通知か、既存の警告。数秒で消えるか、直ると消える | 拒んだ操作は残さない ([ADR-1017](1017-signed-exam-input-conditions.md) の決定 3)。フルスクリーンは既存の記録 |
| **相談** | 条件に合わない状態が続く: SEB の外で受けている、禁止なのに外部の文字列が本文に入った、1 分に 3 回以上拒まれた | 画面の端に常時の警告。「もう一度確かめる」と「監督者に見せる内容」を置く | `sebAbsent`・`externalInput`・`edit.kind` (既存) |

- 例外として、再開したときに保存した問題パッケージを読めず、入力条件そのものを確かめられない場合は、試験中も常時示す (ADR-1017 の決定 4)
- どの段階でも、編集・実行・保存・提出・救出は使える。重なって入力をふさぐ画面は出さない
- 「相談」の警告は、状態が直れば消える。直せないもの (本文に入った後の外部の文字列) は、受験者が閉じられるようにし、同じ理由では出し直さない
- 1 分に 3 回は、うっかりの繰り返しと、使えないと気付いていない状態を分けるための目安で、不正の基準ではない。回数は端末の中だけで数え、記録も送信もしない

### 2. 画面の文言

| 場面 | 日本語 | 英語 |
|---|---|---|
| 1 分に 3 回以上拒まれた | この試験では、外からの貼り付けとドロップはできません。音声入力などの補助ソフトを使っていて困っているときは、監督者に知らせてください。編集はこのまま続けられます。 | Pasting or dropping text from outside is turned off for this exam. If an assistive tool is not working, tell the proctor. You can keep editing. |
| 禁止なのに外部の文字列が入った | 外からの文字列が答案に入りました。元に戻す場合は、取り消し (Ctrl / Cmd + Z) を使ってください。編集はこのまま続けられます。 | Text from outside was added to your answer. Use undo (Ctrl / Cmd + Z) to remove it. You can keep editing. |
| SEB の外で受けている | 既存の警告 (`SebOutsideNotice`) に「答案はこの端末に保存されています」を足す | Your answer is saved on this device. |
| 「監督者に見せる内容」 | 起きたこと・時刻・最後に保存できた時刻・試験の名前 | What happened, when, the last time your answer was saved, and the exam name |

「監督者に見せる内容」に、答案の中身・拒んだ文字列・個人を示す情報は入れない。文言で不正とは言わない。

### 3. 途中で起きることと、答案の守り

| 起きたこと | 答案 | 画面 | 提出と救出 |
|---|---|---|---|
| 日本語入力の確定の途中に警告が出る | 確定を妨げない。フォーカスを動かさない | 確定が終わってから出す | 変わらない |
| 保存に失敗した | メモリの上に残る。保存は再試行する | 保存の失敗を、条件の警告より優先して出す | 救出を案内する (ADR-0042。保存にも通信にも頼らない) |
| 通信が切れた | 端末に保存し続ける | 条件の警告とは別に、既存の表示のまま | 提出のファイルは通信なしでも作れる (ADR-0011) |
| 再起動した | 保存済みのところから再開する | 答案を出してから、状態を確かめ直す。回数は 0 に戻る | 変わらない |
| 確認や相談の間に締切が来た | そのまま残る | 締切で画面を閉じない | 提出のボタンは確認の状態に関係なく押せる |

### 4. 試験時間

- TypedCode は、時計を止めず、延長もしない。試験の開始と締切の正は LMS (Moodle) に置いたままにする ([ADR-0013](0013-exam-schedule-advisory-keep-manifest-format.md))
- 確認や相談に使った時間を補うかは、監督者が決め、LMS の側で延ばす。TypedCode の記録は、その根拠を探す材料にはなるが、使った時間を計算して示すことはしない (相談していた時間と、考えていた時間を区別できない)

### 5. 監督者に連絡できないとき

1. 受験者は、そのまま受け続ける。待たせない
2. 締切までに提出する。提出できなければ、救出のファイルを保存する
3. 起きたことと時刻を、教育機関が決めた窓口へ後から知らせる。「監督者に見せる内容」はコピーできる
4. 採点者は、証明の記録と受験者の申し出を合わせて見る。連絡できなかったことだけで不利にしない

監督者がいる教室では、画面を見せるだけでよく、TypedCode の中に承認や解除の操作は無い。

### 6. 誤検知と支援技術

- 音声入力や単語予測は、禁止の対象にしない (ADR-1017 の決定 2・5)。クリップボードを使う補助ソフトだけが拒まれるので、案内の文に相談先を入れる
- 支援技術を使っているかを、尋ねず、検出せず、記録しない ([配慮のポリシー](../accessibility-accommodation-policy.md))
- 検証の画面では、「参考」と条件の違反を同じ欄に並べない

## Consequences

### Positive

- 誤検知や障害のときに、答案と試験時間を失わない
- 受験者が、何が起きたかと、次に何をすればよいかを知れる

### Negative / Trade-offs

- 違反を続ける受験者も止まらない。対応は監督者と採点者に任せる
- 監督者には自動で伝わらない。受験者が知らせなければ、気付くのは採点のときになる
- 拒んだ回数は証明に残らないので、採点者は続けて試みたことを知れない

### Follow-ups / 残課題

実装は [#1326](https://github.com/shinyaoguri/typedcode/issues/1326) で行う (受け入れ条件の正本はそちら)。E2E の計画は次のとおり。どの場面でも、**前後のコードが一致することと、書き出した証明が検証を通ること**を確かめる。

| 確かめること | 方法 |
|---|---|
| 3 回拒まれても、編集・実行・提出ができ、本文が変わらない | E2E |
| 警告が出ている間に再読み込みし、コードと履歴が続きから残る | E2E (前後のコードとイベント数を比べる) |
| 日本語入力の途中では警告が出ず、確定の後に出る | E2E (合成した composition) |
| 保存が失敗している間に警告が重なっても、救出のファイルにコードがある | E2E (IndexedDB を失敗させる) |
| 通信なしで警告が出たまま提出でき、verify-cli を通る | E2E |

## References

- [#1027](https://github.com/shinyaoguri/typedcode/issues/1027)、[#1017](https://github.com/shinyaoguri/typedcode/issues/1017)、[#1024](https://github.com/shinyaoguri/typedcode/issues/1024)、[#1021](https://github.com/shinyaoguri/typedcode/issues/1021)
- [ADR-0008](0008-exam-fullscreen-request-not-enforce.md)、[ADR-0011](0011-course-modes-and-path-routing.md)、[ADR-0013](0013-exam-schedule-advisory-keep-manifest-format.md)、[ADR-0042](0042-rescue-code-before-proof.md)、[ADR-0043](0043-acceptance-policy-separated-from-integrity.md)、[ADR-1017](1017-signed-exam-input-conditions.md)、[ADR-1024](1024-check-exam-environment-before-unlock.md)
- `packages/editor/src/ui/components/SebOutsideNotice.ts`、`packages/editor/src/export/RescueExporter.ts`、`packages/editor/src/ui/dialogs/SessionRecoveryDialog.ts`
