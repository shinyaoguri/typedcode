# @typedcode/author

TypedCode の作問画面 (`/author`)。教員が教材フォルダ (問題文・初期コード・ヒント・解答例・ケース・プログラムが読む教材ファイル) をブラウザで編集し、足りないものと解答例の確認の状態を画面で見ながら直し、署名済みの封印問題 (`.tcexam`) と未封印の配布物 (`.tcclass`) を書き出す (private。npm へは公開しない)。鍵・問題はこの端末から外部へ送信されない。

## 構成

| 場所 | 役割 |
|---|---|
| `index.html` / `src/main.ts` | ページのエントリ。本番は自分の origin の `/` で配る (#858) |
| `src/AuthorPage.ts` | 画面の殻 (組み立て・ビューの切り替え・実行の配線) |
| `src/workspace/` | 教材フォルダの読み書き・文書の状態 (`AuthorWorkspace`)・定義ファイルの読み書き・問題のコピー |
| `src/ui/` | エクスプローラー・エディタ群・フォーム・プレビュー・ダイアログ・解答例の確認のビュー (`ChecksView.ts`)・下のパネル (`BottomPanel.ts` = 指摘 `IssuesPanel.ts` / ターミナル / テスト結果 `VerificationPanel.ts`)。確認と指摘の配線は `CheckCenter.ts`、配布のビュー (`ExportView.ts`) と書き出しの配線は `ExportCenter.ts` |
| `src/verification/` | 解答例 × ケースの一括検証 (実行は `@typedcode/code-runtime`)。画面での進行 (1 問・全問) とターミナルの実行との排他は `verificationRun.ts`、問題ごとの記録と「古い」の判定は `workspaceChecks.ts`、足りないものの判定は `problemFindings.ts` |
| `src/seb/` | `.seb` の読み取り・Config Key の計算・設定の警告 |
| `src/distribution.ts` ほか | 試験定義と問題列から配布物を組み立てる |
| `src/config/deliveryHeaders.ts` | 配信ヘッダ (COOP / COEP / CSP) の正本。build が `_headers` を出し、`vite preview` も同じ値を返す |
| `src/i18n/` | `/author` の翻訳 (ja / en) |
| `src/styles/author.css` | `/author` のスタイル (共通のクロムは `@typedcode/app-ui/styles`) |

## エクスプローラー

教材フォルダの実際のフォルダとファイルが、VS Code のエクスプローラーと同じように並ぶ。問題 (`*.problem.yaml`) はタイトルで出て、その下に本文・初期コード・解答例・ケースなどが入れ子になる。

- 上のボタンと右クリックのメニューで、選んでいるフォルダの中に問題・試験・ファイル・フォルダを作る
- ドラッグか、切り取りと貼り付け (Ctrl / Cmd + X・V) で別のフォルダへ移す。問題は、その問題だけが使っている同じフォルダのファイルと一緒に動き、問題定義と試験定義の参照も直る
- コピーと貼り付け (Ctrl / Cmd + C・V) で複製する。名前と `id` は、ほかと重ならない値になる
- Ctrl / Cmd + クリックや、Shift + クリック・Shift + 上下の矢印で複数の行を選び、まとめて削除・移動・コピーする
- F2 で改名、Delete で削除、Ctrl / Cmd + Z で名前の変更・移動・削除を取り消す (フォルダを開いている間だけ)
- PC のファイルやフォルダを落とすと、そのフォルダにコピーする

## キーボードの操作

キーは VS Code と同じ。Mac では Ctrl の代わりに Cmd を使う。割り当てたキーは、ボタンにポインタを乗せると出る。

| キー | 操作 |
|---|---|
| Ctrl + P | ファイル名で開く (フォルダの名前や問題のタイトルでも探せる) |
| Ctrl + Shift + F | 教材フォルダ全体の文字を探す (保存していない変更も含む。単語単位と正規表現も選べる) |
| Ctrl + Shift + H | 教材フォルダ全体の文字を置き換える |
| Ctrl + Shift + E | エクスプローラーを出す |
| Ctrl + B / Ctrl + J | サイドバー / 下のパネルの開閉 |
| Ctrl + \ | 右に分割 |
| Ctrl + S / Ctrl + Shift + S | 保存 / すべて保存 |

タブは中クリックでも閉じる。ドラッグで並べ替えや、分割したもう片方への移動ができる。右クリック (または Shift + F10) のメニューから、まとめて閉じる・パスをコピーする・エクスプローラーで表示する・閉じたタブを開き直すことができる。

置き換えは、1 か所・1 ファイル・すべてから選べる。正規表現で探しているときは、`$1` や `$&` で一致した文字を使える。置き換えるとファイルに保存する。ただし、保存していない変更のあるファイルは、開いているタブの中だけを直して保存しない。直後の知らせの「元に戻す」で、1 回分をまとめて戻せる。

## 解答例の確認

教材フォルダを開くと、足りないもの (ケースなし・解答例なし・ファイルなし・読めない定義) がツリーの問題の行と、下のパネルの「指摘」に出る。解答例を確かめるのは次のどちらか。

- 左端のバーの「解答例の確認」→「すべて確かめる」。問題を順に確かめ、途中で止められる。確かめられない問題は理由を残して次へ進む
- エクスプローラーの問題の行のボタン (その問題だけ)

結果は問題 → 解答例 → ケースの木に並び、ケースを選ぶと、下のパネルの「テスト結果」に期待と実際の出力が左右に並ぶ。確かめた後に問題定義・解答例・ケース・教材を直すと、結果は「古い」になる (元に戻せば戻る)。まとめはステータスバーにも出る。結果は画面だけのもので、教材フォルダにも配布物にも書かない。

## 試験の設定と書き出し

試験 1 つの設定 (ID・種類・言語・監督コードを使うか・出題する問題・授業の実施のしかた・Safe Exam Browser の設定ファイル・入力の条件・配布物の区分) は、試験定義 (`*.exam.yaml`) のタブで決め、ファイルに残る (形は [docs/system-spec.md](../../docs/system-spec.md) §4.10)。書き出しは左端のバーの「書き出し」で行う。試験定義を選ぶと、まだ書き出せない理由 (未保存の変更・欠けたファイルなど) が押す前から並び、理由を押すと直す場所が開く。署名鍵と監督コードは試験を選んだときにここで入れる。どちらもファイルには残らない。

試験を受験者が開けるのは、署名鍵の公開鍵が出題者鍵の登録簿 ([`registry.ts`](../shared/src/examAuthorityKeys/registry.ts)) に入った版が配信されてから。登録簿に無い keyId を入れると書き出す前に、できた試験の署名が登録簿の鍵で通らなければ (未登録・鍵の取り違え・失効・期間外) 書き出した後に、受験者が開けないことを知らせる。書き出しは止めない。登録の手順は [docs/seb-macos-guide.md](../../docs/seb-macos-guide.md)「試験で使う前に: 出題者の鍵を登録する」。授業の配布物には署名が無く、登録は要らない。

Safe Exam Browser で開かせる試験・授業では、試験の設定で受験者や学生が開く `.seb` を選ぶ。書き出すたびに設定から Config Key を計算して、配布物に入れる。解答か提出に困る設定が見つかると知らせる (書き出しは止めない)。Moodle の小テストで使うときは、小テストの画面からダウンロードした `.seb` を選ぶ (手順は [docs/seb-macos-guide.md](../../docs/seb-macos-guide.md)、項目は [docs/system-spec.md](../../docs/system-spec.md) §4.10)。

試験を書き出すと、監督コードと一緒に「試験を開くリンク」をコピーできる。学習管理システムの説明文などに貼ると、受験者はファイルを選ばずに監督コードの入力から始められる (監督コードを使わない試験では「開始」を押すだけ)。Safe Exam Browser で使うときは SEB 用のリンクを貼る。リンクには書き出した試験が封印されたまま入っているので、書き出し直したら貼り直す (貼り方は [docs/seb-macos-guide.md](../../docs/seb-macos-guide.md)、形は [docs/system-spec.md](../../docs/system-spec.md) §4.7)。

監督コードは、試験の設定で「使わない」にできる。使わない試験は、リンクか `.tcexam` を受け取った人なら誰でもすぐに問題を読めるので、Moodle の小テストの問題文のように、試験が始まるまで見えない場所にだけ置く。答案からは、いつ始めたかは分からなくなる ([docs/seb-macos-guide.md](../../docs/seb-macos-guide.md)「監督コードを省くとき」)。

## 開発

```bash
npm run dev:author                           # http://localhost:5175 (npm run dev ならセットで起動。editor の /author はここへ 302)
npm run typecheck -w @typedcode/author
npm run test:run -w @typedcode/author
npm run test:coverage -w @typedcode/author
npm run build:author                         # packages/author/dist
```

本番は `packages/author/dist` をそのまま author 用の Pages プロジェクトへ送り、自分の origin で配る (#858 / ADR-0052)。production は `https://author.typedcode.dev`、beta は `https://author-beta.typedcode.dev`、dev (開発版) と PR の preview は `dev.<author のプロジェクト>.pages.dev` / `pr-<N>.<author のプロジェクト>.pages.dev` (プロジェクト名はリポジトリの variable `CLOUDFLARE_AUTHOR_PROJECT_NAME`。例: `typedcode-author`)。editor の origin の旧入口 `/author`・`/author.html` は author の `/` へ 302 で転送する。教材フォルダ・表示言語・テーマの記憶は origin ごとなので、editor の origin で開いていた教材フォルダは author の origin で開き直す。

## 依存関係

版は各パッケージの `package.json` を参照してください (README には書き写しません)。

| パッケージ | 用途 |
|---------|---------|
| @typedcode/shared | 配布物の形式・署名・検証と型定義 |
| @typedcode/code-runtime | コード実行 (実行器・ターミナル。内部ライブラリ) |
| @typedcode/app-ui | 共有 UI (モーダル・ダイアログの a11y・markdown・Monaco の設定・外からの文字列のドロップ・共通 CSS。内部ライブラリ) |
| monaco-editor | 本文・コードのエディタ |
| @xterm/xterm | ターミナルの CSS (xterm.css。ターミナル本体は code-runtime) |
| yaml | 問題・試験・ケース定義 (YAML) の解析と書き戻し |
| vite | ビルドツール (rolldown) |
