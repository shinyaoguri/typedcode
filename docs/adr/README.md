# Architecture Decision Records (ADR)

このディレクトリは、本プロジェクトで下された設計判断とその根拠を **append-only** で蓄積する場所です。コードは「どうなっているか」を語りますが、ADR は「**なぜそうなっているか**」を語ります。

## なぜ ADR を書くか

- AI エージェントが過去の議論をやり直さなくて済む (settled な判断を context として与えられる)
- 半年後の自分 / 新しい貢献者が経緯を辿れる
- 「コードを読めば分かる "What"」ではなく「コードを読んでも分からない "Why"」を記録する

## 何を書くべきか

- **新規追加で書く**: 複数の選択肢があり、片方を選んだ重要な判断 (アルゴリズム選択、互換性方針、フォーマット決定、責務分担)
- **書かなくてよい**: 自明なリファクタ、命名変更、軽微なバグ修正
- **判断基準**: 「6 ヶ月後にこの判断を覆そうとした人が、当時の議論を見ずに同じ結論に達するか?」が NO なら ADR にする

## 書き方

1. [`template.md`](template.md) をコピーして `NNNN-kebab-case-title.md` で保存
2. NNNN は、その判断を扱う **Issue の番号** (4 桁 zero-padded)。「既存最大 + 1」にはしない — 並行する PR が同じ番号を取るため (#1154)。0069 までは以前の連番で、変えない。1 つの Issue から 2 本目の ADR を書くときは、Issue を分ける
3. 1 ADR = 1 判断。複数の判断を 1 ファイルにまとめない
4. **コードと同じ PR で commit**。ADR と実装がアトミックに進む

## 改廃

- ADR は **append-only**。既存 ADR の Decision 以下の本文は編集しない (誤字脱字を除く)
- 例外として、**Status 行には後続の ADR・Issue・実装状況への参照注記を足してよい** (本文は不変。読み手が旧 Decision をそのまま信じる事故を防ぐため)。先例: ADR-0007 (追補 = ADR-0018)、ADR-0010 (入場機構は ADR-0011 で置換)、ADR-0020 (integrity の値域は ADR-0031)
- 判断を覆すときは **新しい ADR を追加し、旧 ADR の Status を `Superseded by ADR-NNNN` にする**
- 「やめた」場合は `Status: Deprecated` で残す

## 既存 ADR を探す

一覧の表は置かない。ADR を足す PR が全員同じ場所に行を足して衝突するうえ、Status が本文と二重になっていたため (#1154)。題と Status は各 ADR の先頭にある。

```bash
grep -h '^# ADR-' docs/adr/[0-9]*.md                  # 題の一覧
grep -H '^- \*\*Status\*\*' docs/adr/[0-9]*.md        # Status の一覧
grep -l '<語>' docs/adr/[0-9]*.md                     # 語で探す
```

## 参考

- [ADR の元になった Michael Nygard の記事](https://cognitect.com/blog/2011/11/15/documenting-architecture-decisions)
- [docs/system-spec.md](../system-spec.md) — コード挙動の仕様 (What)
- 各 `packages/*/AGENTS.md` — サブシステムの責務と不変条件
