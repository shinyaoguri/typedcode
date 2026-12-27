# ADR-1528: ベータ版は日次の自動をやめ、確認したコミットを指定して昇格する

- **Status**: Accepted ([ADR-0055](0055-release-channels-and-calendar-versioning.md) の決定 1・4 のうち、beta の契機 (日次の自動) と、打つコミットの選び方を改める)
- **Date**: 2026-12-28
- **Deciders**: @shinyaoguri
- **PR / Commit**: (#1528 を閉じる PR)

## Context

ADR-0055 は、beta 版を日次で自動に出すと決めた。1 回の差分が小さく、打ち忘れも起きないからである。打つコミットは、staging への配信と実 URL の E2E、nightly まで通った最新のものを選ぶ。

運用すると、次の問題が出た。

- 自動の検査に無い問題は、そのまま beta に出る。このアプリは手での動作確認に時間がかかり (試験・画面共有・C と Python の実行など)、毎日は見られない
- 確認している間にも beta の中身が変わるので、どの版まで確かめたかが分からず、問題に気付くのが遅れる
- beta は、2 月と 8 月に正式版へ昇格する候補である (ADR-0065)。確かめていない版が候補に積まれる

メンテナは 2026-12-28 に、開発版 (staging) を確認して問題が無ければ beta へ昇格する、確認は週 1 回を目安にする、と決めた。

## Considered Options

### Option A: 日次の自動のまま、週 1 回だけ beta を確認する
- Pros: 変更が無い。1 回の差分が小さい
- Cons: 見つけるまでの間、問題のある版が beta に出たままになる。確認した版は、翌日には最新でなくなる

### Option B: 週 1 回、自動で昇格する
- Pros: 打ち忘れが起きない。確認の間隔と更新の間隔がそろう
- Cons: 確認の前に出る。自動の検査に無い問題が出るのは日次と変わらない

### Option C: 確認したコミットを指定して、手で昇格する
- Pros: beta に出る版は、どれも人が確認したものになる。確認の後に main へ入った変更が混ざらない
- Cons: 確認しなければ beta が古くなる。1 回の差分は 1 週間分になる

### Option D: 手で起こすが、コミットは自動で最新のものを選ぶ
- Pros: 起こすときにコミットを調べなくてよい
- Cons: 確認の後に main へ入った変更が、確認されないまま入る

## Decision

**Option C** を採る。

1. `release.yml` から schedule を外す。beta は、人が `commit` を指定して起こしたときだけ出す
2. 打てるコミットの条件は変えない: 最新のタグより新しい main のコミットで、`Deploy` が success であり、そこまでに fix / feat がある。main の最新の完了 nightly が success であることも要る。満たさなければ、別のコミットを選ばずに失敗する
3. `dry_run` では `commit` を省ける。条件を満たす最新のコミットを、確認する候補として出す
4. 間隔は週 1 回を目安とし、検査では強制しない。急ぐ修正は、確認でき次第いつでも出す

版の番号の付け方・ノート・beta の配信のしかた・正式版と patch の経路は、ADR-0055 と ADR-0065 のままとする。

## Consequences

### Positive
- beta に出る版が、確認した版と一致する
- 確認の対象が週に 1 つに決まる

### Negative / Trade-offs
- ADR-0055 が日次を選んだ理由 (差分が最も小さい・打ち忘れが無い) を手放す。壊れたときに追う範囲は、最大で 1 回分の昇格 (目安は 1 週間分) になる。コミットごとの原因探しは、main の履歴と staging の Deploy で行う
- 確認が止まると beta も止まる。どれだけ遅れているかは、状況ページ (#1506) の図で分かる
- beta が毎日は出ないので、main に入った変更を beta で試せるのは次の昇格の後になる。先に見るなら staging を使う

### Follow-ups / 残課題
- なし

## References

- `.github/workflows/release.yml` / `scripts/release.mjs` (`planBeta`)
- [ADR-0055](0055-release-channels-and-calendar-versioning.md) / [ADR-0065](0065-maintenance-month-releases.md)
- [CONTRIBUTING.md「beta 版」](../../CONTRIBUTING.md)
- #1528 / #843 / #845 / #1506
