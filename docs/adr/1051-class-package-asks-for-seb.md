# ADR-1051: 授業・課題の配布物の SEB の指定は、`tcclass/4` に書き、作業スペースの URL で効かせる

- **Status**: Accepted ([ADR-0064](0064-seb-mode-with-config-key-attestation.md) の決定 2 のうち、授業の配布物の分)
- **Date**: 2026-12-31
- **Deciders**: @shinyaoguri
- **PR / Commit**: (#1051 を閉じる PR)

## Context

[ADR-0064](0064-seb-mode-with-config-key-attestation.md) は、配布物が Safe Exam Browser (SEB) の指定 (要否と Config Key) を持つと決めた。試験では `exam-package@2` の署名 core に入り (ADR-0069)、作問画面で `.seb` を選べる ([ADR-1605](1605-exam-definition-points-at-the-seb-file.md))。授業の配布物 (`.tcclass`) には置き場が無く、教員は授業を SEB で行っても、そのことを答案に残せない。

`.tcclass` は試験と 3 つの点で違う。

- 署名も封印も無い (tier ①)。指定は学生が書き換えられる
- 保存領域は配布物と設定の組ごとに分かれ、設定は作業スペースの URL から起動時に決まる ([ADR-0062](0062-workspace-per-distributed-package.md)・[ADR-1315](1315-class-package-turns-off-typing-aids.md))
- タブが起動の後に増える。問題のタブ自体が、起動時の記録の後に作られる

## Considered Options

### 配布物のどこに書くか

#### Option A: `tcclass/1`〜`/3` に任意のキーを足す
- Pros: 版が増えない
- Cons: 古い editor が指定を黙って捨て、SEB の指定の無い授業として開く

#### Option B: 指定があるときだけ、新しい版 `tcclass/4` で書く (採用)
- Pros: 古い editor は「新しい版」と断る。指定の無い配布物のバイト列は変わらない
- Cons: 読み手が 4 つの版を扱う

### いつ、何から決めるか

#### Option C: 読み込んだ配布物を保存しておき、起動時に読む (試験と同じ)
- Pros: URL が変わらない
- Cons: 保存した配布物が消えると、指定の無い授業として開く。指定のある・無い配布物が同じ保存領域を共有し、途中で振る舞いが変わる

#### Option D: 指定の有無を作業スペースの URL に入れる (採用)
- Pros: 方針・補助と同じ仕組みで、読み込み直しでも同じ状態になる
- Cons: 指定を足した改訂版は、別の作業スペースになる

## Decision

**B と D を採る。形と規則は試験の `seb` と同じにする。**

1. **形式**: `seb: { configKeys }` を必須で持つ `tcclass/4` を足す。規則は `exam-package@2` と同じ (1〜8 個・小文字の hex 64 桁・重複なし)。`assist` と `materials` は任意。`tcclass/1`〜`/3` に `seb` があれば、黙って落とさずに断る
2. **URL**: 設定の名前の最後に `-seb` を付ける (例: `/w/class/week-7/take-home-assist-010-seb`)。Config Key は入れない。editor は値を使わず、`.seb` を作り直しただけで学生の作業スペースが変わるのを避けるため
3. **SEB の中と外の振る舞い**: ADR-0064 の決定 4・5 のとおりで、試験と同じにする。SEB の中では方針が「教室で実施」でも画面共有・撮影・フルスクリーンを省く。外では止めずに警告し、能力は方針のままにする
4. **記録するタブ**: 起動時にあるタブに加えて、後から作ったタブと、開き直した「削除したファイル」にも記録する。1 つの提出物の中に、SEB の記録の無いタブが混ざらないようにするため
5. **作問画面**: 試験と同じ「Safe Exam Browser」の節を授業にも出し、Config Key の計算・警告・書き出しを止める条件を共有する。試験定義の版 (`tc-exam/3`) は変えない
6. **利用規約**: SEB の記録とサーバへ送るものの説明に授業・課題を加え、版を上げてもう一度同意を求める

## Consequences

### Positive
- SEB で行った授業・小テストの答案に、試験と同じ記録が残る
- 指定の無い配布物・URL・保存領域は、今までと 1 つも変わらない

### Negative / Trade-offs
- `.tcclass` には署名が無いので、学生が指定を外して開くことは防げない。その答案には SEB の記録が 1 つも残らない
- `tcclass/4` は、この変更より前の editor では開けない
- 授業の試験定義に書いてあった `seb` は、これまで無視されていたが、この変更から効く (`.seb` が無ければ書き出しも止まる)
- 同意済みの利用者に、もう一度だけ規約への同意を求める
- 入口の `/class` は、配布物を選ぶ前に画面共有を尋ねる。SEB では `/seb/assignment` を開始 URL にするよう、手順書で案内する

### Follow-ups / 残課題
- 授業の答案の SEB の記録を、`.tcclass` の Config Key と照合する表示 (#1639 で足した。system-spec §5.2.2)
- 実機の SEB で開く確認。SEB の中の振る舞いは試験と同じ部品を使い、E2E では模擬した SEB で確かめている

## References

- `packages/shared/src/exam/classPackage.ts`・`packages/editor/src/core/workspace.ts`・`packages/editor/src/main.ts`・`packages/author/src/distribution.ts`
- [docs/system-spec.md](../system-spec.md) §4.8.3・§4.10・§4.12、[docs/seb-macos-guide.md](../seb-macos-guide.md)
- Issue #1051・#1605・#1052・#1054・#1639
