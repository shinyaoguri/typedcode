# ADR-1603: 封印した試験ファイルをリンクに入れ、読み込んだ状態で開く

- **Status**: Accepted ([ADR-0063](0063-exam-workspace-unlocks-in-its-own-gate.md) の `/exam` の入口に、ファイルを選ぶほかの入り方を足す)
- **Date**: 2026-12-29
- **Deciders**: @shinyaoguri
- **PR / Commit**: (#1603 を閉じる PR)

## Context

試験の受験者は、配られた `.tcexam` をダウンロードし、`/exam` を開いて、同じファイルを選び直す。Safe Exam Browser (SEB) の実機確認 (#1041) で、この選び直しは手間が多く、間違えやすいと分かった。試験のページを開いたら、問題を読み込んだ状態で監督コードの入力から始めたい。

動かせない前提は次のとおり。

- 封印と監督コードは残す。試験の開始時にサーバへ頼らない ([ADR-0006](0006-exam-mode-sealed-problem-binding.md))
- 監督コードと、解錠した問題を URL に載せない (ADR-0063)
- SEB を指定した試験ファイルは、許す SEB の設定の Config Key を持つ ([ADR-0064](0064-seb-mode-with-config-key-attestation.md))

## Considered Options

### Option A: 試験ファイルを、リンクの `#` の後ろに入れる
- Pros: サーバも置き場も要らない。`#` の後ろはサーバへ送られない。学習管理システムのページにリンクを貼るだけで使える
- Cons: リンクが長い (中身の約 1.35 倍。文章とコードだけの試験で数千〜数万字)。試験を書き出し直すと、貼り直しが要る

### Option B: 学習管理システムに置いた `.tcexam` の URL を渡し、editor が取りに行く
- Pros: リンクが短い。ファイルを差し替えれば、リンクはそのままでよい
- Cons: Moodle は、ふつうのファイルの応答に CORS の許可を付けない (4.5 の `lib/filelib.php` で確認)。別の origin の editor からは読めない

### Option C: `.tcexam` をこちらのサーバに置き、番号で開く
- Pros: リンクが短く、差し替えもできる
- Cons: 試験の開始時にサーバへ頼る。教員の認証・保管・削除の仕組みが要る

### Option D: SEB の設定ファイル (`.seb`) の開始 URL に試験ファイルを入れる
- Pros: SEB を開くとすぐに試験になる
- Cons: 開始 URL を変えると Config Key が変わり、それを持つ試験ファイルも変わるので、値が決まらない。Moodle の小テストの SEB 設定は、開始 URL を小テストのページに書き換える (4.5 で確認)。SEB を使わない試験には効かない

## Decision

**Option A** を採る。

1. リンクは `<editor>/exam#tcexam=<base64url(gzip(.tcexam の JSON))>` とする。SEB で使うものは `/seb/exam#…`。監督コードは入れない
2. リンクは運び方だけを変える。形式と出題者の署名の検査、作業スペースへの移動、監督コードでの解錠は、ファイルを選んだときと同じものを通す
3. editor は、起動のはじめに中身をアドレス欄から外す。外した値は `history.state` に置き、規約の確認の間に読み込み直しても続けられるようにする
4. 読めない・署名の合わないリンクは、理由を出して、ファイルを選ぶ段に戻す。ファイルでの配布はこれまでどおり使える
5. リンクの長さと、展開した中身の大きさに上限を置く (値は `packages/shared/src/exam/examLink.ts`)。Chromium は 200 万字を超える URL の中身を落とす (実測)。ほかのブラウザや SEB の上限は分からないので、余裕を取る。超える試験は、作問画面がファイルでの配布を案内する
6. リンクは作問画面が作る。SEB を指定した試験では、SEB 用のリンクだけを出す

授業・課題の配布物 (`.tcclass`) は対象にしない。教材を 5 MB まで持てるので、同じ形には入り切らないものがある。

## Consequences

### Positive
- 受験者は、リンクを押して監督コードを入れるだけで始められる
- 試験ファイルを置くサーバが要らず、ADR-0006 の前提が変わらない

### Negative / Trade-offs
- 書き出し直すたびに別の試験ファイルになる。リンクを貼り直さないと、受験者が解く試験と、採点に使う `.tcexam` が食い違う (`verify-cli --exam-package` が不合格にする)
- 長いリンクを貼れる場所が限られる。Moodle では、説明文やページの本文に貼る。「URL」活動は長いリンクをヘッダで渡すので使わない
- リンクを持つ人は、封印されたままの試験ファイルを取り出せる。ファイルを配ったときと同じで、中身は監督コードで守る
- アドレス欄からは外すが、リンクを開いたブラウザの側には残りうる。SEB のログには、リンクが中身ごと残った (実機で確認)。配った `.tcexam` が端末に残るのと同じに扱う

### Follow-ups / 残課題
- 約 1,400 字のリンクは、Moodle の小テストに貼り、macOS の SEB の中で開いて提出するまで確かめた (2026-12-30)。5,000 字を超えるリンクは、これから確かめる (#1070 と一緒に行う)

## References

- [docs/system-spec.md](../system-spec.md) §4.7 (リンクの形)、[docs/seb-macos-guide.md](../seb-macos-guide.md) (貼り方)
- `packages/shared/src/exam/examLink.ts`・`packages/editor/src/app/examLink.ts`・`packages/author/src/examLinks.ts`
