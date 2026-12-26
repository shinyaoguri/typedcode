# ADR-1315: 授業・課題の配布物で入力の補助を切るときは、`tcclass/3` に書き、作業スペースの URL で効かせる

- **Status**: Accepted
- **Date**: 2026-12-26
- **Deciders**: @shinyaoguri
- **PR / Commit**: (#1315 を閉じる PR)

## Context

初学者向けの授業では、回によって入力の補助の強さを変えたい。最初の数回は補完なしで打たせる、括弧の対応を自分で書かせる、といった使い方である。いまは全員が同じ補助で、教員は選べない。

試験では [ADR-1017](1017-signed-exam-input-conditions.md) が、補完・括弧の自動閉じ・自動インデントを項目ごとに切れるようにした。editor で切る仕組みと、証明の宣言 (`editor-assist/2`) もそこで入っている (#1323)。授業の配布物 (`.tcclass`) は署名も封印も無く、保存領域は配布物と方針の組ごとに分かれる ([ADR-0062](0062-workspace-per-distributed-package.md)) ので、どこに書き、いつ効かせるかを別に決める必要がある。

制約は 3 つある。

- `tcclass/1` の読み手は、知らないキーを黙って落とす。既存の版にキーを足すと、古い editor が「補完なし」の課題を補完ありで開く
- 補助の状態は起動時に証明へ残る ([ADR-0019](0019-editor-assist-declaration.md))。途中で変えると、記録と実際が食い違う
- 補助の指定は弱めることだけにする。今より強い補助を有効にする値は作らない (2026-12-22 のメンテナの決定)

## Considered Options

### 配布物のどこに書くか

#### Option A: `tcclass/1` と `/2` に、任意のキー `assist` を足す
- Pros: 版が増えない
- Cons: 古い editor が指定を黙って捨てる。学生も教員も気付けない

#### Option B: 指定があるときだけ、新しい版 `tcclass/3` で書く (採用)
- Pros: 古い editor は「新しい版」と断る。指定の無い配布物のバイト列は今と変わらない
- Cons: 読み手が 3 つの版を扱う

#### Option C: 方針 `policy` の中に入れる
- Pros: 教員が決めるものが 1 か所に集まる
- Cons: `policy` も知らないキーを落として読むので、A と同じことが起きる。`policy` は無いこともあり、そのとき補助だけを指定できない

### いつ効かせるか

#### Option D: 配布物を読んだときに、開いているエディタの設定を切り替える
- Pros: ページを移らない
- Cons: 起動時に残した宣言と食い違う。読み込み直した後にどちらの状態で始めるかを、別に覚える必要がある

#### Option E: 作業スペースの URL に入れ、起動時に 1 回だけ決める (採用)
- Pros: 方針 (ADR-0062) と同じ仕組みで、読み込み直し・履歴・ブックマークのどれでも同じ状態になる。宣言は起動時の状態のままでよい
- Cons: 補助の指定を変えた改訂版は、別の作業スペースになる

## Decision

**B と E を採る。項目と意味は ADR-1017 の試験の指定と同じにする。**

1. **形式**: `assist: { completion, brackets, indent }`。3 つとも必須の boolean で、`false` = 使えない。指定があるときだけ `tcclass/3` で書く。`tcclass/3` は教材 (`materials`) があってもなくてもよく、`assist` は必須。`tcclass/1`・`/2` に `assist` があれば、黙って落とさずに断る
2. **URL**: 方針の名前の後ろに `-assist-<3 ビット>` を付ける (`completion`・`brackets`・`indent` の順。`0` = 切る)。例: `/w/class/week-7/take-home-assist-010`。どれも切らない指定は、指定が無いのと同じ URL と作業スペースになる。1 つの状態に 2 つの名前を認めない (`-assist-111` は不正)
3. **作問画面**: 既定は「指定しない」で、配布物は今と同じバイト列になる。選んでも何も切らなければ `assist` を書かない
4. **学生への表示**: 切ってある補助を、問題パネルに出し続ける。切っていなければ何も出さない
5. **照合**: 採点側が `.tcclass` を渡すと、証明にある補助の宣言**すべて**を指定と比べる。理由コードは ADR-1017 決定 5 と同じ (`assist-as-specified` / `assist-differs` / `assist-declaration-missing` / `assist-allowed` / `assist-not-specified`)。`valid`・受理・終了コードは変えない。照合は shared の 1 つの関数 (`checkTypingAssist`) が行い、試験 (#1324) も同じ関数を使う
   - どの問題の答案か分からない証明 (初期コードも教材も無い問題の答案) でも照合する。補助の指定は配布物に 1 つで、問題によらないため
   - 別の配布物の答案と分かった証明では照合しない

## Consequences

### Positive
- 回ごとに補助の強さを変えられ、切ったことが学生にも採点者にも見える
- 補助を切る指定の配布物を、指定を知らない editor が開いてしまうことがない
- 何も選ばない教員には、配布物も URL も今と変わらない

### Negative / Trade-offs
- `.tcclass` には署名が無いので、学生が指定を書き換えて開くことは防げない。採点側の照合では、宣言と指定の違いとして見える
- `tcclass/3` は、この変更より前の editor では開けない
- 補助の指定を変えた配布物を配り直すと、学生の画面では新しい作業スペースになり、前に書いたものは元の URL に残る
- 補助を必要とする人 (支援技術の利用者など) には、指定の違う配布物を別に渡す必要がある。作問画面がその旨を案内する

### Follow-ups / 残課題
- 試験での照合と、必須にするオプション (`--require-input-conditions`) は #1324
- 問題ごとに変えること、学生が自分で変える設定、補完の段階分けは扱わない

## References

- `packages/shared/src/exam/classPackage.ts`・`packages/shared/src/typingAssist.ts`
- `packages/editor/src/core/workspace.ts`・`packages/editor/src/editor/typingAssist.ts`
- [ADR-1017](1017-signed-exam-input-conditions.md)・[ADR-0062](0062-workspace-per-distributed-package.md)・[ADR-0715](0715-class-materials-as-unproven-attachments.md)・[ADR-0019](0019-editor-assist-declaration.md)
- Issue #1315・#1323・#1324
