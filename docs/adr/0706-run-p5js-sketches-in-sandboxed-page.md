# ADR-0706: p5.js のスケッチを専用のページで動かし、終わりの無い実行を開始と停止で記録する

- **Status**: Accepted (範囲と記録の決定。実装は #1295 → #1296 → #1297 の順)
- **Date**: 2026-12-22
- **Deciders**: @shinyaoguri
- **PR / Commit**: #1295

## Context

p5.js の作品を、エディタの中で書いて動かしたい (#706)。JavaScript の実行 (ADR-0041) は、画面の無い Worker の中で動き、時間の上限で必ず終わる。p5.js はどちらも合わない。描画と入力に DOM が要り、`draw()` は止めるまで続く。

メンテナの決定で、次の点は先に決まっている。

- 範囲は 2D の描画・画像と JSON の読込・PNG の保存。p5 は 1.11.10 に固定する。音声と WebGL は入れない (2026-11-23)
- 学習者が書くのは `sketch.js` だけ。HTML は実行側が用意する。描画の開始を start、停止・再実行・破棄を result として 1 回ずつ記録する。証明の形式は変えない (2026-12-21)
- p5.js は言語の一覧に足す。初期版は自由利用だけで使う (2026-12-22)

残りを決めるときの制約は次のとおり。

- 学習者のコードは、エディタの DOM・保存領域・ネットワークに届いてはならない (ADR-0041)
- 同期の無限ループの間も、編集・保存・停止ができなければならない。Worker と違い、ページで動くコードは `terminate` で止められない
- p5 のライセンスは LGPL-2.1

## Considered Options

### D1. コードを動かす場所

#### Option A: 同じ配信元の専用のページ (`/runner/p5/`) を、`sandbox="allow-scripts"` の iframe で読む

- Pros: JS / Python の runner と同じ形 (ADR-0060)。ページごとの CSP を掛けられる。opaque origin なので、親の DOM と保存領域に届かない
- Cons: 無限ループで親が止まらないことを、ブラウザが iframe を別のプロセスで動かすことに頼る

#### Option B: Worker と OffscreenCanvas

- Pros: `terminate` で必ず止まる
- Cons: p5 1.x は DOM を前提にしていて、Worker では動かない。スライダーなどの部品も使えない

#### Option C: 別のサイトから配信する

- Pros: プロセスの分離がより確実になる
- Cons: 配信先とデプロイが 1 つ増える。実測では、Option A でも分離された

### D2. 固まったプロセスの扱い

iframe を取り除いても、無限ループで固まったプロセスは残る (実測で 5 秒を超え、20 秒までに消えた)。その間、同じ配信元の次の iframe は起動しない。

#### Option A: 取り除いた直後に、同じ URL の iframe を作って捨てる

- Pros: 固まったプロセスがすぐ終わり、次の実行が 12〜47 ms で起動する (実測)
- Cons: ブラウザの挙動に頼る。仕様で保証された動きではない

#### Option B: 消えるまで待つ

- Pros: 特別な手順が要らない
- Cons: 停止の後、最大 20 秒ほど再実行できない。JS / Python の実行も待たされる

`about:blank` の iframe を捨てる方法と、取り除く前に `src` を `about:blank` にする方法は、効かなかった。

### D3. 外への通信の止め方

CSP は `connect-src blob:`・`img-src blob: data:` で外の URL を止める。WebRTC は `connect-src` の対象外で、残る。

#### Option A: コードを読む前に、`RTC*` をグローバルから消す

- Pros: 今の Chromium で効く。子の iframe から取り直すこともできない (実測)
- Cons: 入口の名前が増えると漏れる

#### Option B: CSP の `webrtc 'block'`

- Pros: 宣言だけで済む
- Cons: Chromium 159 が解さず、接続できた (実測)

### D4. 終わりの無い実行の記録

#### Option A: 開始 1 件と、終わり方 1 件

- Pros: ADR-0021 の形のまま書ける。古い検証器でも読める
- Cons: どれだけ描いたか、何が見えたかは残らない

#### Option B: フレームや一定の間隔ごとに記録する

- Pros: 動いていた間の様子が残る
- Cons: 1 秒に 60 件まで増え、チェーンの大半を占める。描いた結果の証明にはならない

## Decision

すべて Option A にする。

**実行**

- 実行のたびに iframe を作り直す。終わらせるときは必ず取り除き、D2 の手順を続ける
- 親側は、JS / TS と同じ `SandboxRunner` (送り元・実行の番号・形・出力の量の検査) を使う。時間の上限だけを外す
- コードは Blob の classic script として 1 回だけ読む。`setup` / `draw` がそのまま p5 から見え、エラーの行番号も合う。`'unsafe-eval'` は要らない
- p5 は変更を加えずに別のファイルで配り、ライセンス文とソースの在処を隣に置く。取得は最初の実行のとき

**記録** (`codeExecution`。`language` は `p5js`)

| 終わり方 | outcome |
|---|---|
| 停止・再実行・描画やパネルやタブを閉じる・言語の変更 | `aborted` |
| 捕まえていない例外・Promise の拒否 | `failure` |
| 起動の失敗・出力の上限 | `error` |
| 動いている間にページを閉じる | 記録なし (start だけが残る) |

`success` と `timeout` は使わない。スケッチに「正しく終わった」は無く、`aborted` は失敗を意味しない。

**使える場所**

- 自由利用だけ。試験の許可言語に `p5js` と書かれていても許可しない。授業・課題・試験では素材の配布と提出が決まっておらず、Safe Exam Browser (WebKit) では無限ループの扱いを確かめていない
- 対応するのは、デスクトップの Chromium 系のブラウザ (ADR-0033)

## Consequences

### Positive

- 停止・再実行・記録・出力の上限が、JavaScript の実行と同じ仕組みに乗る
- 証明の形式が変わらず、`language` を見れば p5.js の作品と分かる

### Negative / Trade-offs

- メモリの少ない端末などでブラウザがプロセスを分けないと、無限ループの間はエディタも止まる
- iframe 自身が外のページへ移ることは、アプリのページの `frame-src` が止める。dev サーバはこの CSP を送らないので、止まるのは本番の配信だけ
- DNS の先読みは CSP の対象外で、塞いでいない
- 描画をクリックするとエディタからフォーカスが外れ、`focusChange` が残る
- 拡張子は `.js` のままなので、ファイル名だけでは JavaScript と区別できない
- `/author` の配信物にも p5 (約 1 MB) が入る。`/author` では使わない

### Follow-ups / 残課題

- 画像と JSON の素材 (#1296)、PNG の保存と本番ビルドの通しの確認 (#1297)
- p5 の版を上げるときと、対応する Chromium が変わるときは、D2 と D3 を測り直す。回帰は `packages/e2e/tests/p5-sketch.spec.ts` が見る

## References

- 実装: `packages/code-runtime/src/executors/p5/`、`packages/editor/src/ui/components/DrawingPanel.ts`、`packages/editor/src/execution/stopSketch.ts`
- 理由と実測の詳細: [packages/code-runtime/docs/pitfalls/code-execution.md](../../packages/code-runtime/docs/pitfalls/code-execution.md)
- [ADR-0021](0021-code-execution-result-capture.md) (実行の記録)、[ADR-0041](0041-sandboxed-code-execution.md) (JS / TS の隔離)、[ADR-0060](0060-runner-pages-with-own-csp.md) (runner のページ)、[ADR-0033](0033-e2e-round-trip-harness-as-deploy-gate.md) (対応ブラウザ)
- #706・#1295・#1296・#1297
