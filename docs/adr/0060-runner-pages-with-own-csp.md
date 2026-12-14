# ADR-0060: JS / Python の runner を専用のページで配信し、配信のパスごとに CSP を分ける

- **Status**: Accepted
- **Date**: 2026-12-10
- **Deciders**: @shinyaoguri
- **PR / Commit**: (#897 を閉じる PR)

## Context

#411 で editor の配信に CSP を入れた。ただし `script-src` には `'unsafe-inline'` と `'unsafe-eval'` が残った。親ページの文書自体はどちらも要らない。外せなかったのは、親の CSP が実行系に掛かるからだった。

- JS / TS の runner (ADR-0041) と Python の runner (ADR-0056) は srcdoc の iframe で、本体は inline script。srcdoc は親の CSP を継承する。値を実行ごとに埋め込むので、hash で許すこともできない
- JS / TS の Blob Worker は、ユーザーのコードを `AsyncFunction` で実行する。Worker は作った文書 (srcdoc) の CSP を継承し、その srcdoc は親の CSP を継承する
- Wasmer の glue (`wasmer_sdk_js.js` の `new Function`) は、同じ origin の URL の Worker (C / C++ の実行系の Worker と、その中の Wasmer の worker。ADR-0059) で動く。URL の Worker は自分の応答の CSP を受けるので、`_headers` の `/*` の CSP が掛かる

HTML プレビューは #953 (PR #955) で撤去したので、残る対象はこの 3 つになった。

着手時に Chromium で PoC を測った (#897 のプランのコメント)。

- opaque origin の sandbox iframe (`sandbox="allow-scripts"`) を `src` で読ませると、その文書には自分の応答の CSP が掛かり、親の CSP は継承しない
- その文書では、`script-src 'self'` が配信元の URL に一致し、同じ origin の外部スクリプトを読める
- その中の Blob Worker は runner ページの CSP を継承する (runner の CSP から `'unsafe-eval'` を外すと `EvalError` になった)
- 親の COOP `same-origin` / COEP `credentialless` の下で、iframe (`allow="cross-origin-isolated"`) と Worker の `crossOriginIsolated` は `true` のまま
- 親の CSP (`'unsafe-inline'`・`'unsafe-eval'` なし) での違反は 0 件

## Considered Options

### Option A: runner を同じ origin の専用ページで配信し、`_headers` でパスごとに CSP を分ける ★採用
- Pros: 隔離は今と同じ (opaque origin・`allow-same-origin` なし・Worker で実行)。親の CSP を厳しくでき、runner と Wasmer の Worker には要る許可だけを与えられる。別の origin も Workers も要らない
- Cons: 配信物にページと固定のパスが増える。Cloudflare Pages の `_headers` は、パスに合う規則のヘッダを全部重ねて送る。同じ名前を 2 つの規則が書くと、2 つの CSP が両方効く。広い規則の CSP を外す (`! Content-Security-Policy`) 必要があるが、実際の Pages での挙動は着手時の環境では確かめられなかった

### Option B: srcdoc のまま、親の CSP に nonce / hash を使う
- Pros: 配信の形を変えない
- Cons: srcdoc の inline script は実行ごとに値が変わるので、hash で許せない。nonce は静的な配信 (Pages) では応答ごとに作れない。Blob Worker の `AsyncFunction` に要る `'unsafe-eval'` は、srcdoc が親から継承する限り親に残る

### Option C: runner を別の origin (サブドメイン) で配信する
- Pros: origin ごとに CSP を完全に分けられ、ヘッダの重なりの問題が無い
- Cons: Pages のプロジェクトと origin が増え、配信と dev / preview の構成が大きくなる。opaque origin の iframe で隔離はすでに足りているので、origin を分けても得る分離は増えない (#808 の author / verify の分離とは目的が違う)

### Option D: 現状 (#411 の緩めた CSP) のまま
- Pros: 作業が無い
- Cons: 親ページで XSS が起きたとき、`'unsafe-inline'`・`'unsafe-eval'` が被害を広げる。CSP の目的の大半が効かない

## Decision

**Option A を採る**。

1. **runner ページ**: JS / TS と Python の runner は、同じ origin の専用ページ (`/runner/js/`・`/runner/python/`) にする。iframe は `src` で読ませ、`sandbox="allow-scripts"` (Python は加えて `allow="cross-origin-isolated"`) を保つ。ページの本体は classic script の外部ファイル。module にしないのは、opaque origin からの module の取得は CORS (`Origin: null`) になるため。実行ごとの値 (実行 ID) は srcdoc に埋め込まず、runner の準備応答の後に親が最初のメッセージで渡す。メッセージの検査 (送り手・1 回だけ・型の許可リスト・親の origin) は今の規則を移す
2. **CSP の分け方**: 配信のヘッダは `packages/editor/src/config/deliveryHeaders.ts` の規則の一覧から作る。prod の `_headers`・`vite preview`・dev サーバが同じ一覧を使う
   - `/*`: 親の CSP。`'unsafe-inline'`・`'unsafe-eval'` を持たず、`frame-src` に `'self'` を足す。Pyodide と PyPI は runner の CSP にだけ置き、親からは外す
   - runner ページ: runner の CSP (`SANDBOX_RUNNER_CSP` / `PYTHON_RUNNER_CSP` の `'unsafe-inline'` を `'self'` に替えたもの。正本は code-runtime の `origins.ts`)
   - C / C++ の実行系の Worker と Wasmer の worker の固定のディレクトリ: 親の CSP に `'unsafe-eval'` を足したもの
   - `/*` 以外の規則は、`/*` の CSP を外して (`! Content-Security-Policy`) から自分の CSP を書く
3. **runner の CSP は二重に置く**: 応答ヘッダに加え、runner の HTML の `<meta http-equiv="Content-Security-Policy">` にも同じ値を書く。Pages が外す指示で両方の値を落としても、runner は自分の CSP (`connect-src` の制限を含む) を失わない
4. **runner のページは自分でも身元を確かめる**: runner のページは URL で開ける。そのため runner のスクリプトは、次の 2 つが揃うときだけ実行要求を受ける。揃わなければ何もしない
   - opaque origin の iframe の中にいる (`self.origin === 'null'` で、親がある)
   - 親が runner のページと同じ origin (アプリ。自分の URL から取る) である
   sandbox の無い iframe・別のサイトの iframe・直接の表示では、アプリの origin のまま利用者のコードを動かさない。runner の CSP には `frame-ancestors` を付けない (`<meta>` では効かず、違反の警告になるため)。埋め込み元の制限は、このスクリプトの検査が担う
5. **配置**: runner のページは editor と author のビルドが同じ中身を `/runner/` に出し、配信物には 1 組だけ置く。runner のスクリプトの名前には内容のハッシュを入れ、親は `?v=<hash>` 付きの URL で読む。Wasmer の glue と 2 つの Worker は `<assetsDir>/wasm-runtime/` にまとめる。`'unsafe-eval'` は、このディレクトリにだけ付ける。`new Function` を要るのが 2 つの Worker のどちらかは、切り分けていない
6. **実 Pages での確認**: `deployed.spec.ts` (main の push 後に staging の配信へ走る) で次を確かめる。CSP が 2 つ重なって返ると runner が動かないので、production への deploy の前にここで止める
   - runner ページと Wasmer の Worker が、CSP をちょうど 1 つ (期待する値で) 返す
   - JS の実行が通る

## Consequences

### Positive
- 親ページ (editor・`/verify/*`・`/author`) の `script-src` から `'unsafe-inline'` と `'unsafe-eval'` が外れる
- runner と Wasmer の Worker の許可が、それを要る場所だけに閉じる。許可の一覧と理由が `deliveryHeaders.ts` の 1 か所に集まる
- runner の CSP は親の CSP を継承しなくなる。親の CSP を変えても、実行系が黙って塞がれることはない (#411 で書いた「親の CSP で runner を塞がないこと」という注意が要らなくなる)

### Negative / Trade-offs
- 配信物に固定のパス (`/runner/*` と Wasmer の Worker のディレクトリ) が増え、`_headers` の規則が複数になる。固定のパスはチャンク名の規則に依存するので、ビルドの設定を変えるときに一緒に見る
- runner のスクリプトとページは、親と別の取得になる。古い runner と新しい親が組み合わないよう、runner のスクリプトの名前に内容のハッシュを入れる
- Pages の `_headers` の外す指示の挙動を、実装の時点では実機で確かめていない。確かめるのは staging の deployed spec になる
- Safari の挙動は確かめていない (opaque origin での `'self'` の解釈と、`allow="cross-origin-isolated"`)。editor の記録は Chromium 系だけを対象にしている (ADR-0033)

### Follow-ups / 残課題
- p5.js の描画 runner (#706) は、同じ形 (専用ページ + 個別の CSP) に乗せる
- author を別の origin で配信する (#858) ときは、author の配信物にも runner ページを含める (#858 で実施: author のビルドが自分の dist に `runner/` を出し、規則は code-runtime の `deliveryHeaders.ts` を editor と共有する)

## References

- ADR-0041 (JS / TS の sandbox runner)、ADR-0056 (Python の runner)、ADR-0059 (C / C++ の実行系の Worker)。この ADR は 3 つの srcdoc と配信の部分を改める
- ADR-0033 (記録は Chromium 系だけ)
- #411 (CSP の導入)、#897 (この ADR)、#953 / PR #955 (HTML プレビューの撤去)、#858 (author の origin の分離)、#706 (p5.js)
- `packages/editor/src/config/deliveryHeaders.ts`、`packages/code-runtime/vite.ts`、`packages/code-runtime/src/executors/sandbox/`、`packages/code-runtime/src/executors/python/`
