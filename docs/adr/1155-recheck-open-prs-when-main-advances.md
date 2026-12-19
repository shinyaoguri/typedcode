# ADR-1155: main の最新化を必須にせず、main が進むたびに開いている PR を検査し直す

- **Status**: Accepted (ADR-0034 の決定 6 を置き換える)
- **Date**: 2026-12-19
- **Deciders**: @shinyaoguri
- **PR / Commit**: #1155

## Context

ADR-0034 の決定 6 (#592) で、main の必須チェックは最新の main の上で緑であることを求めてきた (ruleset の strict)。それぞれ緑の PR が合わさって main を赤にした例が 3 回あったため。

並行して出す PR が増え、この規則の費用が目立つようになった。直近の PR 194 本の実測:

- main の取り込みが 185 回あり、そのうち約 120 回は衝突の無い取り込みだった。1 回ごとに必須チェックがすべて回り直す (中央値で約 8 分)
- main に 1 本入るたびに残りの PR がすべて「古い」扱いに戻るので、並行して作っても 1 本ずつしか入らない
- この規則は衝突を減らさない。衝突した PR は 42 本 (22%) あり、主な原因は全員が行を足す表だった (#1154 で削った)

制約: merge queue は org が所有するリポジトリでしか使えない。このリポジトリは個人の所有で、移管は別に検討している (#1117)。

## Considered Options

### Option A: strict を続ける

- Pros: main に入る組み合わせは、e2e も含めて必ず検査済みになる
- Cons: 上の待ちがそのまま残り、並行する PR の本数に比例して増える

### Option B: strict を外すだけにする

- Pros: 待ちが無くなり、足す仕組みも無い
- Cons: 組み合わせの事故は、必ず main で初めて見つかる。main が赤の間は他の PR も巻き込まれる (#776)

### Option C: strict を外し、main が進むたびに開いている PR を検査し直す

- Pros: PR は待たずに入り、静的な検査とユニットテストで分かる組み合わせの事故は、マージの前に止まる。shinyaoguri/p5stage で同じ仕組みが動いている (同リポの ADR 0094)
- Cons: 検査し直している数分のあいだに入った PR は止められない。e2e は回さないので、e2e でしか分からない事故は main で見つかる

### Option D: org へ移管して merge queue を使う

- Pros: 組み合わせを e2e も含めて検査してから入れられ、更新の手間も無い
- Cons: 移管には Secrets・デプロイ・公開名の移し替えが要る。queue もテキストの衝突は解かない。Option C の効果を見てから決めても遅くない

## Decision

**Option C** を採る。

1. main の ruleset `protect-key-branches` の `strict_required_status_checks_policy` を `false` にする。必須チェックの一覧と他の規則は変えない
2. main の push のたびに `merge-recheck.yml` が、開いている PR (draft と fork を除く) を新しい main に重ねて `npm run check:fast` と同じ検査を回す。一覧は `package.json` から読み、別に持たない
3. 落ちた検査は main だけでも回し、**main だけなら通るものだけ**を PR のせいとみなす。その PR の auto-merge を外してコメントする
4. e2e は回さない。揺れで無関係な PR を止めないため
5. PR のコードを動かす job には読み取りの権限だけを渡し、トークンもキャッシュも残さない。auto-merge を外す job は、PR のコードを取らない
6. 見直す条件: e2e でしか分からない組み合わせの事故が 30 日で 2 回以上 main を赤にしたら、Option D (#1117) を改めて検討する

## Consequences

### Positive

- 衝突していない PR は、他の PR を待たずに入る。CI の回り直しも減る
- ADR-0034 の決定 6 の根拠になった例のうち、ユニットテストで分かる #760 と #755 の組み合わせは、引き続きマージの前に止められる

### Negative / Trade-offs

- e2e でしか分からない組み合わせの事故 (#557・#577 の型) は、main の CI で初めて見つかる。main の CI が落ちれば staging へは公開されない
- 検査し直しが終わる前にマージされた PR は止められない (数分の窓が残る)
- main が進むたびに、開いている PR の数だけ job が走る。PR の CI を待たせないよう、同時に 4 本までにする

### Follow-ups / 残課題

- 2027-01 上旬に、衝突した PR の割合を同じ方法で数え直す (shinyaoguri/setup#356)

## References

- `.github/workflows/merge-recheck.yml`、`scripts/merge-recheck.mjs`、`scripts/recheck-merged.sh`
- [ADR-0034](0034-replace-manual-verification-with-automated-tests.md) の決定 6
- #592・#861 (strict を入れたとき)、#1117 (org への移管の検討)、#1154 (衝突の原因の表を削る)
- shinyaoguri/p5stage の ADR 0094 (移植元)
