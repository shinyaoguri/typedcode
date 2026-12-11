# ADR-0062: 授業・課題の保存領域を、配布物 (classId) と方針の組ごとの作業スペースに分ける

- **Status**: Accepted (授業・課題の `.tcclass` に適用。試験の `.tcexam` は [ADR-0063](0063-exam-workspace-unlocks-in-its-own-gate.md) (#889) で同じ形にした。封印を解く場所が要るので、移り方だけが違う)
- **Date**: 2026-12-12
- **Deciders**: @shinyaoguri
- **PR / Commit**: (#646 を閉じる PR)

## Context

[ADR-0011](0011-course-modes-and-path-routing.md) はモードごとに保存領域 (IndexedDB・sessionStorage・localStorage) の名前を分けた (`typedcode-session` と `-class` / `-assignment` / `-exam`)。このため、同じモードで開いたものはすべて 1 つの保存領域に入る。

- 第 1 回と第 2 回の `.tcclass` を順に開くと、2 回分のタブが 1 つのセッションに混ざる。問題文は**ファイル名**を鍵に保存するので、同じ名前 (`p1.c` など) なら前の回の問題文が上書きされる
- 練習 (`/`) で書いている途中に問題ファイルを読み込めない。読み込めたとしても、練習のタブと混ざる
- [#645](https://github.com/shinyaoguri/typedcode/issues/645) で能力 (スクリーンショットなど) は `.tcclass` の方針が決めるようになったが、`proof.mode` は入口のパスのままで、`/class` で持ち帰りの問題を開くと「mode は class、スクリーンショットは無し」という食い違った proof になる

[ADR-0046](0046-entry-without-mode-choice.md) は段階 3 として、保存領域を配布物の単位にし、`proof.mode` を配布物から決めることにしていた。

制約は 2 つある。typing-proof@1 は `mode` を root に束縛する (system-spec §4.11) ので、**mode はタブを作る前に確定していなければならず、後から変えられない**。また、保存領域の名前は起動の最初期に 1 回だけ決め、以降のすべての保存がそれを使う。

## Considered Options

### Option A: 保存領域はモード別のまま、タブに配布物の ID を付けて画面で絞り込む
- Pros: URL も保存領域の名前も変わらない。
- Cons: 復元・閉じたタブ・リセット・二重起動・救出のすべてに絞り込みが要り、1 か所の漏れで混ざる。mode がタブごとに違うことになり、能力 (画面共有・全画面の記録) を 1 ページに共存させられない。

### Option B: ページを変えずに、動いているエディタの保存領域と mode を切り替える
- Pros: 読み込みが速い。画面共有を続けられる。
- Cons: 開いている DB 接続・トラッカー・署名・多重起動のロックをすべて作り直すことになる。切り替えの途中で届いた打鍵がどちらのタブにも載りうる。

### Option C: 作業スペースの ID を localStorage に覚え、URL は変えない
- Pros: URL が短い。
- Cons: 「いまどの作業スペースか」がリロードや別のブラウザタブで食い違う。ADR-0011 が sticky な試験モードをやめたのと同じ問題に戻る。

### Option D: 作業スペースごとに URL を持ち、ページごと移る
- Pros: mode・能力・保存領域の名前が URL だけから同期的に決まる。リロード・履歴・ブックマークで同じ作業スペースに戻る。起動の経路が 1 本のままで済む。
- Cons: 読み込みのたびにページが読み直され、入口で始めた画面共有は続けられない (作業スペースの起動で選び直す)。

## Decision

**Option D を採る。** [ADR-0011](0011-course-modes-and-path-routing.md) §1 の「モードは URL パスから毎回確定する」を、配布物の単位まで延ばす。

1. **URL** は `/w/class/<encodeURIComponent(classId)>/<方針>`。方針は `classroom` (教室で実施)・`take-home` (持ち帰り)、プリセットに無い組み合わせは `custom-<3 ビット>` (スクリーンショット・全画面の記録・export 前認証の緩和の順)。同じ方針に 2 つの名前は認めない (`custom-111` は不正)
2. **名前空間**は `-w:class:<encodeURIComponent(classId)>:<方針>`。`:` は ID の符号化で必ず消えるので、ID が何であっても別の組と衝突しない。試験は `-w:exam:<examId>[:<variant>]` を予約する (ADR-0063 が使う。/author は examId を classId に流用するので、種別を必ず入れる)。多重起動の検出 (`SingleInstanceGuard`) も同じ単位にする
3. **mode は方針から決める**: スクリーンショットを撮るなら `class`、撮らないなら `assignment`
4. **方針の無い `.tcclass`** (#645 より前) は、読み込んだ場所の方針で開く。`/class` は教室で実施、`/assignment` と練習 (`/`) は持ち帰り、作業スペースの中ならその方針
5. **壊れた URL** (知らない方針・復号できない ID・区切りの数が違う) は not-found にし、エディタを起動しない。既定の作業スペースや練習に倒すと、書いたものが別の場所に記録される
6. **移り方**: 移動先の名前空間の sessionStorage へ配布物を書き、記録の計算を待ち、いまの作業を保存してから、確認なしで離れる。どれかに失敗したら移らない
7. **改訂版** (同じ classId・同じ方針) は同じ作業スペースで開き、既にあるファイル名のタブには触らず、問題文だけを差し替える。無いファイル名だけタブを足す
8. **以前からある保存領域はそのまま使う**: `/` `/class` `/assignment` `/exam` は従来の名前を読み続ける。コピーも削除もしない

6 の「移る前に方針を含めて渡す」によって、移動先は URL と配布物だけで起動でき、元のページの状態を知らなくてよい。

## Consequences

### Positive
- 回ごとにタブと問題文が分かれ、URL に戻れば続きから書ける
- `proof.mode` と能力が食い違わない。mode は root に束縛されるので、配布物の方針が証明に残る (信頼の判定には使わない = [ADR-0020](0020-three-layer-assurance-vocabulary.md) のまま)
- リセットと多重起動の検出も配布物の単位になる
- 起動後に能力を切り替える経路 (#645 の `applyClassPolicy`) が要らなくなった

### Negative / Trade-offs
- `/class` で画面共有を始めてから「教室で実施」の問題を読み込むと、作業スペースの起動で画面共有をもう一度選ぶ (共有はページを越えられない)
- 配布物ごとに IndexedDB が増える。自動では消えない (利用者の明示の操作なしに消さない = [ADR-0057](0057-keep-closed-tabs-as-archive.md))。消すのはその作業スペースのリセットだけ
- classId は URL に出る。教員が付ける回の名前で、秘密ではない (proof の `templateName` にも既に載る)
- URL で往復できない classId (`.`・`..`・対にならないサロゲート) の `.tcclass` は開けない
- 同じ classId を別の科目で使うと、同じブラウザでは同じ作業スペースになる。classId を一意にするのは教員の責任のまま

### Follow-ups / 残課題
- ~~試験の `.tcexam` を配布物の単位にする (#889)~~ → [ADR-0063](0063-exam-workspace-unlocks-in-its-own-gate.md) で実装
- 作業スペースの一覧から戻る画面は持たない。戻る手段は URL・履歴・同じファイルの読み込み直し

## References

- `packages/editor/src/core/workspace.ts` (URL・名前空間・方針の名前)、`core/mode.ts` (`resolveEditorLocation`)、`core/storageKeys.ts`
- `packages/editor/src/app/classWorkspace.ts` (移動と改訂版)、`services/PendingClassPackageStore.ts` (受け渡し)
- [ADR-0011](0011-course-modes-and-path-routing.md) — 本 ADR が保存領域の名前空間の節 (§1 の「モード別に名前空間化」) を置き換える。入口のパスの名前空間は残る
- [ADR-0014](0014-class-mode-unsealed-problem-distribution.md) — `.tcclass` の形式 (変えていない)
- [ADR-0046](0046-entry-without-mode-choice.md) — 段階 3
- Issue #646 / #889 / #643 / #645
