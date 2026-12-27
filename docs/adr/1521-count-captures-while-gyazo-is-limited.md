# ADR-1521: Gyazo の上限で載せられなかった画面も、撮影で変化を確かめていれば証跡として数える

- **Status**: Accepted (ADR-1390 の決定 3 のうち「画像を上げられなければ落とす」を、上限のときだけ改める)
- **Date**: 2026-12-27
- **Deciders**: @shinyaoguri
- **PR / Commit**: (#1521 を閉じる PR)

## Context

[ADR-1390](1390-count-ci-captures-named-in-the-body.md) は、本文で名指しした画面の before/after がコメントにそろったときだけ、証跡として数えると決めた。画像を上げられなかった画面は落とす。

2026-12-27 に Gyazo が HTTP 429 を返し始め、2 時間半たっても戻らなかった。その間、見た目を変える PR (#1515・#1516・#1517) は、ほかの必須チェックが通っていても、この検査だけでマージできなかった。上限が戻る時刻は公開されておらず、応答にも書かれていない。上げる枚数は #1518 で減らしたが、同じアカウントのほかの使い道もあるので、上限に達することは無くならない。

検査が必要とすることのうち、「名指しした画面に変化が写っている」は、撮影の比較で CI が確かめられる。Gyazo が要るのは、画像を PR に並べて見せるところだけである。画像は撮影の成果物 (`visual-evidence`、7 日保存) にもある。

## Considered Options

### Option A: 上限が戻るまで待つ
- Pros: マージした PR のコメントに、必ず画像が残る
- Cons: 外部サービスの都合で、いつ終わるか分からない間、見た目を変える PR が全部止まる

### Option B: 上限のときだけ、撮影の比較で変化が確かめられた画面を数える
- Pros: 上限で開発が止まらない。変化の無い画面と撮れなかった画面を落とす働きは残る
- Cons: 後からやり直さない限り、その PR のコメントに画像が残らない

### Option C: 画像を上げられない理由を問わず、撮影の比較だけで数える
- Pros: Gyazo のどの障害でも止まらない
- Cons: トークンの失効や設定の間違いで画像が載らなくなっても、検査が緑のままで気付けない

### Option D: 画像の置き場を Gyazo から移す
- Pros: 上限そのものが無くなる
- Cons: Gyazo を使い続けるという方針に反する。成果物は期限で消え、PR に並べられない

## Decision

**Option B** を採る。

1. 撮影のコメントの画面ごとの結果に `limited` を足す。before と after が撮れていて違う (または base に無い) が、HTTP 429 で画像を載せられなかった画面を表す
2. `require-visual-evidence` は `limited` を `changed`・`new` と同じく証跡として数え、通った理由に画像の載っていない画面の名前を出す
3. 429 のほかの理由 (5xx、上げた URL が引けない、大きすぎる) は `incomplete` のままで落とす
4. コメントの先頭に、画像が載っていないこと、成果物から見られること、後で載せる手順 (`publish` のやり直し) を書く

## Consequences

### Positive
- Gyazo の上限の間も、見た目を変える PR をマージできる

### Negative / Trade-offs
- 上限の間にマージした PR には、`publish` をやり直さない限り画像が残らない。成果物が消える 7 日を過ぎると、撮り直しが要る
- 撮るたびに揺れる画面 (#1520) を名指ししても通る。これは画像が載るときと同じで、上限の間は見て気付くこともできない

### Follow-ups / 残課題
- なし

## References

- `.github/workflows/visual-evidence.yml` (`publish`) / `scripts/require-visual-evidence.mjs` (`shotProblems`)
- [ADR-1390](1390-count-ci-captures-named-in-the-body.md) / [ADR-0036](0036-visual-evidence-on-prs.md)
- #1521 / #1518 / #1520
