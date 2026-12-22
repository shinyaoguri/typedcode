# ADR-1040: 手元で必ず回す検査を check:fast と変更に応じた E2E に絞り、E2E の全件は CI に任せる

- **Status**: Accepted (ADR-0034 の追補。ADR-0034 の決定 1〜5 はそのまま)
- **Date**: 2026-12-22
- **Deciders**: @shinyaoguri
- **PR / Commit**: (#1040 を閉じる PR)

## Context

[ADR-0034](0034-replace-manual-verification-with-automated-tests.md) は、手動の動作確認を自動テストで置き換えると決めた。その完了の定義 (CONTRIBUTING.md) は、手元で `npm run check` を回すとしていて、エージェントの定義も、UI に触れた変更では `check` を全部回すよう求めていた。

- `check` の最後の 2 段 (dev の E2E の全件と `test:build`) は重い。#858 の PR #1039 では dev の E2E が 325 件あり、手元の 2 workers で数十分かかった
- CI の e2e job も同じ全件を回し、main の必須チェックになっている。こちらは 16 shard に分けて並べている (#1038)
- #1039 では、サブエージェントが関係する検査を通した後に、メインループが `check` を丸ごと回し直していた

手元で同じ全件を回しても、マージの安全は増えない。手元で回す意味は、CI で赤になって往復するのを減らすことにある。

## Considered Options

### Option A: 今のまま、UI に触れたら `check` を全部回す
- Pros: 選んだ spec の外で起きた退行も、push の前に分かる
- Cons: 1 件の PR に数十分かかる。CI が同じものを必ず回すので、得られるのは早く知ることだけ

### Option B: 毎回 `check:fast` だけにし、E2E はすべて CI に任せる
- Pros: いちばん速い
- Cons: 足した E2E を壊して赤くなるのを見る手順 ([ADR-0037](0037-see-red-before-trusting-new-tests.md)) が、手元で行われなくなる。変えた機能の E2E が落ちるたびに CI と往復する

### Option C: 毎回 `check:fast`、変更に応じて関係する E2E の spec と `test:build` を足す
- Pros: 落ちる見込みの高い検査だけを手元で回せる。足した E2E の赤と緑も手元で見られる
- Cons: 関係する spec の選び方は、書き手の判断になる

## Decision

**Option C を採る** (2026-12-21 のメンテナの決定)。範囲の正本は CONTRIBUTING.md「完了の定義」の「手元で必ず回す範囲」に置く。

1. 毎回 `check:fast` を回す。UI・振る舞いに触れたら、関係する E2E の spec を足す。配信・ビルドの設定に触れたら `test:build` を足す (dev の E2E では拾えない退行があるため。#255)
2. dev の E2E の全件は CI に任せる。手元で全件を回すのは任意
3. 一度通した検査を、メインループとサブエージェントで二度回さない。サブエージェントは通した検査と対象のコミットを報告し、メインループはそれを使う

緩めないもの: CI の必須チェック、テストの中身、カバレッジの床、足したテストを壊して赤を見ること。`check` と `check:fast` のスクリプトも変えない。

ADR-0034 を置き換えずに追補とするのは、オラクル・状態契約・ゲート・既知バグの再現の決定が変わらず、変わるのが手元でどこまで回すかだけだからである。

## Consequences

### Positive
- PR を出すまでの時間が短くなる。マージの条件は変わらない

### Negative / Trade-offs
- 選んだ spec の外で起きた E2E の退行は、CI で初めて赤になる
- CI の E2E が止まると (#1068)、待ち時間がそのまま延びる

### Follow-ups / 残課題
- なし

## References

- [#1040](https://github.com/shinyaoguri/typedcode/issues/1040)、#858 (PR #1039)、#772・#1038 (CI の E2E の分割)、#1068
- CONTRIBUTING.md「完了の定義」、`.claude/agents/implementer.md`、`.claude/agents/mechanic.md`、CLAUDE.md
