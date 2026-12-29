# ADR-1605: 試験定義は `.seb` ファイルを指し、書き出しのたびに Config Key を計算する

- **Status**: Accepted ([ADR-0064](0064-seb-mode-with-config-key-attestation.md) の決定 2 の検査項目を差し替え、[ADR-1445](1445-exam-conditions-in-the-definition-file.md) の試験定義の版を 1 つ足す)
- **Date**: 2026-12-30
- **Deciders**: @shinyaoguri
- **PR / Commit**: (#1605 を閉じる PR)

## Context

SEB で受ける試験では、`.tcexam` に許す SEB の設定の Config Key を入れる (ADR-0064)。形式 (`exam-package@2` の `seb`) と計算 (#1599) はあるが、作問画面で指定できず、`seb` は常に null になっている。

実機で次のことが分かった (#1070、macOS 27.3.1・SEB 3.7.2・Moodle 4.5 系)。

- Moodle の小テストは、教員がアップロードした `.seb` の `startURL` と `sendBrowserExamKey` を書き換えて配る。Config Key も変わる
- `sendBrowserExamKey` が true でも、`browserWindowWebView` が 3 なら、C の実行から提出まで通った。ADR-0064 の決定 2 のとおりに警告すると、問題なく受けられる設定にも必ず警告が出る
- 開始 URL が Moodle でも、問題文のリンク ([ADR-1603](1603-open-the-exam-from-a-link.md)) から試験を開いて受けられた
- Moodle の「手動で設定」の `.seb` には `allowUploads` が無く、SEB の既定は不許可である

## Considered Options

### Option A: Config Key の値を試験定義に書く
- Pros: 教材フォルダに `.seb` が要らない
- Cons: `.seb` を差し替えても値が古いまま残り、合わない試験を配りうる。どの設定から求めた値かが分からず、書き出すときに設定を検査できない

### Option B: 試験定義は教材フォルダの `.seb` を相対パスで指し、書き出しのたびに計算する
- Pros: ファイルを差し替えれば値も変わる。設定の警告を書き出す前にいつでも出せる。問題文や初期コードと同じ参照の仕組みに乗る
- Cons: `.seb` を教材フォルダに置く手間がある

### 試験定義の版

任意のキーを今の版 (`tc-exam/2`) に足すと、前の版の作問画面は知らない最上位のキーを黙って無視し、SEB の指定を落として書き出す。

## Decision

**Option B** を採る。

1. 試験定義に任意のキー `seb` (試験定義からの相対パス) を足す。`seb` を持つ定義は `format: tc-exam/3` にする。ほかの扱い (前の版に戻さない、手で書かれたキーも読む、種類に合わない指定は残して使わない) は ADR-1445 と同じにする
2. 書き出すときに `.seb` を読み、Config Key 1 つを `seb.configKeys` に入れる。見つからない・読めない・暗号化された `.seb` では書き出さない
3. 選ぶのは、受験者が実際に開く `.seb` とする。Moodle の小テストで使うなら、小テストの画面からダウンロードしたものを選ぶよう、欄のそばに書く
4. 設定の検査は警告にとどめ、書き出しは止めない。検査するのは、実機で受験か提出に困ると分かったものだけにする。項目は system-spec §4.10 を正本とする。ADR-0064 の決定 2 のうち、`sendBrowserExamKey` は検査しない。開始 URL は、TypedCode を指すときだけ `/seb` の入口かどうかを見る
5. SEB の `newBrowserWindowByLinkPolicy` などで新しいウィンドウを止める指定は求めない。Moodle のページから試験を新しいウィンドウで開く流れが動かなくなるため

## Consequences

### Positive
- 教員は鍵の値を書き写さない。`.seb` を差し替えて書き出し直せば、値がそろう
- Moodle が配る設定ファイルを、警告なしでそのまま使える

### Negative / Trade-offs
- 小テストの SEB の設定を変えたら、`.seb` をダウンロードし直して、試験も書き出し直す必要がある。忘れると、SEB の記録が試験の指定と合わない
- アップロード前の `.seb` を誤って選んでも、作問画面からは分からない。欄の説明と手順書で防ぐ
- `seb` を持つ試験定義は、この変更より前の作問画面では開けない

### Follow-ups / 残課題
- 授業の配布物 (`.tcclass`) の SEB の指定 (#1051)
- Turnstile のウィジェットの中のリンクから別のページが開く問題 (#1051 の 2026-12-21 のコメント) は、決定 5 のとおり `.seb` では防がない

## References

- #1605 / #1051 / #1070 / #1599 / #1603
- [docs/system-spec.md](../system-spec.md) §4.10・§6.4、[docs/seb-macos-guide.md](../seb-macos-guide.md)
