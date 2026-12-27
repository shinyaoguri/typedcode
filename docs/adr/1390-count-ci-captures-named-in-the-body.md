# ADR-1390: CI が撮った before/after も、PR 本文で名指しした画面だけ証跡として数える

- **Status**: Accepted (ADR-0036 の決定 6 のうち「数えられるのは本文の画像だけ」を改める。ほかの決定は変えない。決定 3 の「画像を上げられなければ落とす」は、Gyazo の上限のときだけ [ADR-1521](1521-count-captures-while-gyazo-is-limited.md) で改めた)
- **Date**: 2026-12-25
- **Deciders**: @shinyaoguri
- **PR / Commit**: (#1390 を閉じる PR)

## Context

[ADR-0036](0036-visual-evidence-on-prs.md) は、見た目を変える PR の本文に before/after の画像を求め、`require-visual-evidence` は本文の画像だけを数えると決めた。CI (`visual-evidence.yml`) が PR にコメントする before/after は、作者が本文へ写す素材とした。

クラウドで動くエージェントが本文を書くと、画像記法の先頭の `!` が落ちてリンクになる。作成でも更新でも起き、エージェントの側では避けられない。#1384 と #1388 では、CI が before/after をコメントしていて、ほかの必須チェックも通っていたのに、この検査だけが落ち、手元の `gh` で本文を直すまでマージできなかった。CI の bot が書くコメントの画像は、画像のまま残る。

コメントを数えるときの制約は次のとおり。

- **CI は変更と関係なく、撮影 spec の全画面 (63 画面) を撮る**。変えた画面が撮影の対象に無くても、コメントには画像が並ぶ
- **画像の差からは、変えた画面が分からない**。before と after が違う画像になった画面は、`no-visual-change` を付けた PR でも毎回 19 以上あった (撮影自体に失敗した回を除く) (撮影のコメントが残る直近の PR 約 80 本を集計)。打鍵の動きやグラフなど、撮るたびに揺れる画面が多い
- **撮影は検査より後に終わる**。検査は PR を開いて 1 分ほどで終わり、コメントが付くのは十数分後。`GITHUB_TOKEN` で書いたコメントは、別のワークフローを起動しない

## Considered Options

### Option A: 本文の画像だけを数え続ける
- Pros: 仕組みが変わらない。証跡が本文だけで完結する
- Cons: エージェントが書いた PR は、毎回人が本文を直すまで止まる。直すのは証跡の中身ではなく記法だけ

### Option B: CI のコメントに画像があれば通す
- Pros: 作者は何もしなくてよい
- Cons: 全画面を撮るので、見た目に効くパスを変えた PR は必ず緑になる。変えた画面が撮影の対象に無いことに、誰も気付かない

### Option C: CI のコメントのうち、画像が変わった画面があれば通す
- Pros: 作者は何もしなくてよく、B より意味がある
- Cons: 揺れる画面が毎回あるので、結果は B と同じになる。揺れを消すには画素比較の運用 (ADR-0034 で不採用) が要る

### Option D: 本文で証跡になる画面を名指しし、その画面がコメントにそろっていれば通す
- Pros: 名指しは文字だけなので、エージェントが書いても壊れない。どの画面が証跡かを作者が答えるので、撮影の対象に無い変更は、撮影 spec に足すか画像を載せるかを迫られる
- Cons: 名指しが正しいかは機械では分からない。画像の置き場が本文からコメントに移る

### Option E: Actions で、本文のリンクを画像に書き戻す
- Pros: 検査の条件を変えなくてよい
- Cons: 本文の書き手が外した画像の埋め込みを、別の経路で戻すことになる。外された理由を確かめずに迂回しない

## Decision

**Option D** を採る。

1. PR 本文に `自動撮影: <ファイル名>, <ファイル名>` と書くと、`require-visual-evidence` は CI のコメントのその画面を証跡として数える。名前は撮影 spec の `file`。番号は使わない (画面が足されるとずれる)。本文の画像で通す経路と、ラベル `no-visual-change` は残す
2. 数えるコメントは、`github-actions[bot]` が書き、PR の**今の head** を撮ったものだけにする。push すると前のコメントは数えなくなり、新しい撮影を待つ
3. 名指しした画面のどれかが次に当たれば落とし、画面と理由を出す
   - 撮れなかった、または画像を上げられなかった (before だけが欠けたときも。base に無い新しい画面は after だけでよい)
   - コメントに無い
   - before と after が同じ画像。「この画面に変化は写っていない」ことだけを言い、画像が違うことを変化の証拠にはしない。見た目の正しさの合否を出すものでもないので、画素比較をしない決定 (ADR-0034 / ADR-0036) は変えない
4. コメントを書いた後、`visual-evidence.yml` の `recheck` が、同じ head で落ちた `require-visual-evidence` の job をやり直す。Actions の書き込み権限はこの job だけに持たせ、PR のコードもシークレットも渡さない
5. 検査が読む情報 (head と画面ごとの結果) は、コメントの先頭の HTML コメントに JSON で書く。表の Markdown は読まない。書き手と読み手の形がそろっていることは `scripts/visual-evidence-workflow.test.mjs` が見る
6. コメントの「本文へ写す用の Markdown」は外す。写す必要が無くなるうえ、同じ表が 2 回載って約 59,500 字になり、GitHub の上限 (65,536 字) に近づいていた。超えるとコメントを書けず、証跡としても数えられない

## Consequences

### Positive
- エージェントが書いた PR も、人が本文を直さずに検査を通る
- 証跡の画像は CI が同じ条件で撮ったものになり、push のたびに撮り直される
- 変えた画面を撮影 spec に足せば、その PR から証跡になる

### Negative / Trade-offs
- 見た目を変える PR は、撮影が終わるまでの十数分、`require-visual-evidence` が赤くなる
- 名指しした画面に本当に変化が写っているかは、コメントを見る人が判断する
- 画像は本文ではなくコメントに残る。本文には画面の名前だけが残る
- bot のコメントは、書き込み権限を持つ人なら編集できる。同じ人は `no-visual-change` も付けられるので、防がない
- fork の PR とトークンの無いリポジトリでは撮影が走らないので、本文の画像かラベルで通す

### Follow-ups / 残課題
- なし

## References

- `scripts/require-visual-evidence.mjs` (`findNamedShots` / `readCapture`) / `scripts/visual-evidence-workflow.test.mjs`
- `.github/workflows/visual-evidence.yml` (`publish` / `recheck`) / `.github/workflows/pr-checks.yml`
- [ADR-0036](0036-visual-evidence-on-prs.md) / [ADR-0034](0034-replace-manual-verification-with-automated-tests.md)
- #1390 / #1384 / #1388 / #1115
