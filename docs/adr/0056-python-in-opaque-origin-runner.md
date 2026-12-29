# ADR-0056: Python (Pyodide) を opaque origin の sandbox iframe の中の Worker で実行し、記録の保存領域から隔離する

- **Status**: Accepted (runner の配信は srcdoc から専用ページへ ADR-0060 で改訂。#897。Pyodide の本体の配信元は決定 6 の追記で改訂。#1414 / #1499。Worker の起こし方は決定 3 と 6 の追記で改訂。#1574)
- **Date**: 2026-11-20
- **Deciders**: @shinyaoguri
- **PR / Commit**: (#719 を閉じる PR。方式の決定と PoC の実測は #650)

## Context

ADR-0047 は Python (Pyodide) をメインスレッドから専用の module Worker へ移し、ターミナルの入力を SharedArrayBuffer (SAB) の行チャネルで stdin に渡した。Worker はエディタと同じ origin なので、DOM と localStorage には届かなくなったが、**proof の IndexedDB には届いた**。#719 は、実行コードから実セッションの `events` を readwrite で開けること、`js.eval` と任意の `fetch` が通ること、偽の完了メッセージで実行の結果を書き換えられることを再現した。

受講者が書いたコードは、記録そのものから見て信頼できない入力である。#650 (2026-11-12) で、実行コードを記録の origin から分離すると決めた。条件は次の 2 つ:

- `input()` / `sys.stdin` の同期読み (SAB と `Atomics.wait`。ADR-0047) を失わない。SAB の使えない構成へは移さない
- opaque origin で足りるなら、別 origin を用意しない小さい構成でよい

親のページは COOP `same-origin` + COEP `credentialless` で cross-origin isolated になっている。

## Considered Options

実測は Chromium 156 (Playwright 1.64.1。headless shell と本体の Chromium)、環境は dev・本番と同じヘッダを返す静的配信・`vite preview` の 3 つで、結果は同じだった (#650 のコメント)。

### Option A: 同じ origin の Worker のまま (ADR-0047 の現状)

- Pros: 変更が無い
- Cons: 実行コードから proof の IndexedDB に届く (#719 の再現)。採れない

### Option B: opaque origin の iframe に、親が作った SAB を渡す

- Pros: 親が stdin の書き手のままでよく、変更が小さい
- Cons: **本体の Chromium では `messageerror` になり、渡せない**。headless shell では届くが、仕様と違う挙動なので頼れない

### Option C: opaque origin の iframe の中で SAB を作り、親は入力の行を postMessage で渡す

`srcdoc` の iframe に `sandbox="allow-scripts"` (`allow-same-origin` は付けない) と `allow="cross-origin-isolated"` を付け、その中で Blob の classic Worker を起こして Pyodide を `importScripts` で読む。

- Pros: 別の origin も配信の変更も要らない。iframe と Worker の両方で `crossOriginIsolated` が `true` になり、SAB と `Atomics.wait` が使える。`indexedDB.open`・`indexedDB.databases()`・localStorage・`parent.document` は SecurityError で、親の行は実行の前後で変わらない。本体の Chromium では、opaque の srcdoc iframe は別プロセスになる
- Cons: `allow="cross-origin-isolated"` が無いと SAB が使えない (属性 1 つに依存する)。opaque origin の Blob からは module Worker を起動できないので、Worker のソースを文字列で持つ classic Worker になる。runner に cross-origin isolation を与えるので、実行コードは高精度のタイマーと SAB を持つ

### Option D: 別 origin の専用 runner

- Pros: 成り立つことは実測した (別サイト + COEP `credentialless` + CORP `cross-origin` + `allow`)
- Cons: ドメインと配信の運用が増える。Option C で足りる

## Decision

**Option C** を採る。

1. **構成**: Python は、親が作る hidden の iframe (`sandbox="allow-scripts"`・`allow="cross-origin-isolated"`・`srcdoc`) の中の classic Worker でだけ動く。**同じ origin で Python を動かす経路は製品コードに残さない** (`pythonWorker.ts` は削除)
2. **fail closed**: runner が cross-origin isolated でない・準備の応答が上限までに来ない・Worker が落ちた、のどれでも、iframe を除去してエラーで終える。同じ origin の Worker での実行へは戻さない
3. **stdin**: SAB は runner が作って Worker と共有する。親は、ターミナルが確定した行と EOF (#707 の `InteractiveStdin`) を postMessage で runner へ送る。親は SAB を持たない
   - **追記 (#1050)**: SAB は runner の文書ではなく、runner が起こした Worker 同士の間でだけ共有する。WebKit (Safe Exam Browser。ADR-0064) では、opaque origin の runner の文書と Worker の間で SAB を受け渡せない (文書から Worker へは DataCloneError、Worker から文書へは届かない)。Worker 同士 (MessageChannel) なら受け渡せ、`Atomics.wait` / `notify` も通る (Playwright の WebKit で実測。Chromium も同じ)。そこで、Pyodide の Worker が run ごとに SAB を作り、runner が並べて起こす stdin の書き手の Worker へ渡す。runner は親から来た行を書き手へ中継するだけで、SAB に触れない。runner が isolated かどうか (準備の応答) も、文書の `crossOriginIsolated` (WebKit では false になる) ではなく、検査用の Worker 2 本で同じ形の受け渡しが通るかで確かめ、通らなければ今までどおり実行しない。iframe の属性・opaque origin・CSP・親から渡すもの・fail closed は変えていない。WebKit で runner が別のプロセスになるかは確かめていない (Consequences の「実行コードが高精度のタイマーと SAB を持つ」の追記)
   - **追記 (#1574)**: 上の形は、macOS 27 の WebKit (22626。実機の Safe Exam Browser 3.7.2 と WKWebView) では動かなかった。この WebKit は、COEP `require-corp` の opaque origin の iframe が起こす `blob:` の Worker を読み込みの段階で `error` にする (Playwright の WebKit では起きないので、CI では見つからなかった)。同じ iframe の中で data URL の classic Worker は起き、Worker 同士の SAB の共有と `Atomics.wait` / `notify` も通る。そこで、`blob:` の検査用の Worker が返事の前に失敗したときだけ、runner の Worker をすべて data URL から起こす。一律に data URL にはしない: Chromium は data URL の Worker に SAB を持たせない。
     data URL の Worker の `crossOriginIsolated` は、SAB を使えても false なので、このときだけ値を見ず、受け渡しが実際に通ることで判定する。`blob:` の条件は変えず、`blob:` の Worker が「共有できない」と返事をしたときは data URL を試さない。どちらも通らなければ今までどおり実行しない (決定 2)。`allow-same-origin` を足せば `blob:` のまま起きるが、隔離が無くなるので採らない。実機の data URL の Worker でも、`eval`・許していない配信元と自分の配信元への `fetch`・IndexedDB が止まることを確かめた
4. **親から渡すもの**: コード・パッケージ名・stdin の行・出力の予算だけ (公開の Pyodide の本体も渡す。決定 6 の #1499 の追記)。proof・sessionStartToken・鍵・DB 名は渡さない
5. **親が受け取るものの検査**: 送り手が runner の window (`e.source`) で、origin が `'null'` (opaque origin) であること。そのうえで、runner ごとの ID・run の番号・`type` の許可リスト・各フィールドの型と長さ (65,536 文字まで) を検査し、知っているフィールドだけを写す。**runner と Worker の中は実行コードの支配下にあるとみなす**: 親は、型と長さを通ったメッセージの中身を「実行コードの出力」として扱い、それ以上は信用しない (下の「既知の限界」)
6. **CSP と通信の権限** (runner の `meta`):

   ```
   default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob: <Pyodide の取得元>; worker-src blob:; connect-src <Pyodide の取得元> https://pypi.org https://files.pythonhosted.org
   ```

   `'unsafe-eval'` は付けない (`js.eval`・`run_js`・`Function` で runner の文脈のコードを作る経路を塞ぐ。Pyodide は無しで動く)。通信は、ランタイムの取得元と、既にある micropip の自動インストールが要る PyPI だけにする。**実行コードから、それ以外への通信は通らなくなる**。許可は 1 か所の定数から作り、足すときはこの ADR を更新する
   - **追記 (2026-12-26 / #1414)**: Pyodide の本体 (npm の `pyodide` 0.27.0 の 5 ファイル) を、jsDelivr ではなく自分の配信物 (`/runner/python/pyodide-<版>/`) から読む。jsDelivr の障害や学校のネットワークでの遮断で Python が動かなくなるのと、授業の開始時の集中を無償の CDN に載せるのを避けるため。追加ライブラリ (micropip・numpy など) は npm に入っていないので、今までどおり jsDelivr から取る。CSP は、`script-src` から jsDelivr を外し (runner と Pyodide のスクリプトは `'self'` で通る)、`connect-src` に `'self'` を足す (Pyodide が wasm・標準ライブラリ・lock file を fetch で読む):

     ```
     default-src 'none'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src blob:; connect-src 'self' <Pyodide の追加ライブラリの配信元> https://pypi.org https://files.pythonhosted.org
     ```

     `'self'` で、実行コードはアプリの配信元の URL へも要求を送れるようになる。そこにあるのは認証なしで公開している静的なファイルだけで、API (Workers) は別の origin なので今までどおり届かない。runner は opaque origin のままなので、要求は `Origin: null` の別 origin 扱いになり、保存領域や親の DOM には届かない。Pyodide の本体を読めるように、`_headers` に CORS の規則を足した。iframe の属性・fail closed・親から渡すもの・本体を最初の実行まで読まないことは変えていない
   - **追記 (2026-12-27 / #1499)**: Pyodide の本体は親 (editor・author の画面) が読み、中身を `init` に付けて runner へ渡す。上の追記では runner の中の Worker が自分で読んでいて、WebKit (SEB) で Python が起動しなくなった。WebKit では、opaque origin の iframe の中で CSP の `'self'` が配信元に一致するのは文書の `<script src>` だけで、文書の `fetch` も、Blob の Worker の `importScripts` と `fetch` も止まる (Playwright の WebKit で、CSP の書き方ごとに実測)。CSP に配信元のホスト名を並べれば読めるが、正式版・beta・staging・PR のプレビューごとに一覧が要り、自分で動かす人の環境にも効かないので採らない。Worker は、スクリプトを Blob の URL から読み、Pyodide が自分で `fetch` するファイルには、初期化の間だけ差し替えた `fetch` で答える。runner は自分の配信元から何も取得しなくなるので、`connect-src` の `'self'` と、上の追記で足した CORS の規則は外す。実行コードからアプリの配信元の URL へ要求を送れない、#1414 の前の状態に戻る。決定 4 の「親から渡すもの」には、公開の Pyodide の本体が加わる
   - **追記 (2026-12-29 / #1574)**: `script-src` と `worker-src` に `data:` を足す (決定 3 の #1574 の追記の Worker と、その中で `importScripts` する Pyodide のスクリプト。data URL の Worker は `blob:` の URL を読めない)。`blob:` を既に許しているので、実行コードにできることは増えない。`connect-src` は変えない
7. **出力**: Worker がまとめて送り (8 KiB・16ms・入力待ちの前・終了の前)、親が JS / TS (ADR-0041) と同じ予算 (100 万文字) で打ち切る
8. **寿命**: ADR-0047 と同じ。初期化で runner を作って実行をまたいで保ち、停止・タイムアウト・異常・予算の超過で iframe を除去して、次の実行で作り直す

## Consequences

### Positive

- 実行コードから proof の IndexedDB・localStorage・親の DOM に届かない。#719 の再現 (列挙・open・読み書き・`js.eval`・任意の `fetch`・グローバルの `postMessage` での偽の完了) は、どれも止まる
- `input()` / `sys.stdin` の同期読み、日本語、複数行、EOF、停止と再実行は ADR-0047 のまま動く
- 無限ループ・初期化の失敗・大量の出力でも、親の記録・保存・export は止まらない
- 別の origin・配信の変更・追加のヘッダが要らない

### Negative / Trade-offs

- **runner の中のメッセージは偽装しうる**: 実行コードは Worker の中で Pyodide の FFI を使えるので、Worker と runner の間のポートを横取りして、自分の run の出力や完了の通知を作ることができる (CSP は eval を塞ぐが、既存の関数の差し替えまでは塞がない)。守っているのは「親の保存領域と DOM に届かないこと」で、「実行の結果が本物であること」ではない。実行の結果と出力は、もともと受講者のプログラムが決められる値なので、proof の信頼には使わない
- **PyPI への通信が開いている**: micropip のために許しているので、実行コードは `pypi.org` と `files.pythonhosted.org` へ GET を送れる (URL に情報を載せられる)。通信の方針は #723 で扱う
- **任意の外部通信ができなくなる**: 実行コードから外部の API を叩く演習は動かなくなる (利用者に見える変更)
- **実行コードが高精度のタイマーと SAB を持つ**: runner に cross-origin isolation を与えるため。本体の Chromium では runner が別プロセスになることを実測したが、ほかのブラウザのプロセス分離は確かめていない
  - 追記 (#1050): SEB の WebKit (ADR-0064) で Python が動くようになったので、この限界は実際に使われる条件になった。WebKit で runner が親 (editor) と別のプロセスになるかは確かめていない (Playwright の WebKit でも、実機の SEB でも)。別のプロセスにならなければ、高精度のタイマーと SAB を持つ実行コードが、Spectre 型の読み出しで同じプロセスにある editor のメモリに届く余地が残る
- **Chromium 以外は未実測**: opaque origin の iframe に `allow="cross-origin-isolated"` で isolation が付かないブラウザでは、Python は fail closed でエラーになる。editor は Chromium 系以外を起動時に止める (#596 / ADR-0033) ので、対象外
  - 追記 (#1050): SEB の WebKit (ADR-0064) は通すようになった。WebKit では runner の文書の `crossOriginIsolated` が false だが、決定 3 の追記の形で動く (Playwright の WebKit で実測)。WebKit のプロセス分離は確かめていない (上の「実行コードが高精度のタイマーと SAB を持つ」の追記)
- Worker のソースと stdin のチャネルを文字列定数で持つ (opaque origin の Blob から module Worker を起動できないため)。型検査が効かないので、ユニットテストは文字列を `vm` で動かして確かめる
- `=> 値` と traceback は出力の予算の外で、65,536 文字に切り詰める

### Follow-ups / 残課題

- C / C++ (Wasmer) は今回の対象外で、これまでどおり親の realm で動く。Wasmer の SDK は module Worker と自前の配信を使うので、同じ箱に入れるには別の検証が要る (2026-11-29 追記: [ADR-0059](0059-clang-in-dedicated-worker-terminated-on-stop.md) で同じ origin の専用の module Worker に移した。同じ箱には入れていない)
- 親に CSP を入れるとき (#411) は、srcdoc が親の CSP を継承するので、runner の取得元と blob の Worker を塞がないこと
- 通信の権限 (PyPI) の扱いは #723
- Cloudflare Pages の本番 URL では確かめていない (本番と同じヘッダを返す手元の配信と、本番ビルドの `vite preview` で確かめた)

## References

- [ADR-0041](0041-sandboxed-code-execution.md) — JS / TS の opaque origin の sandbox (同じ考え方の先例。出力の予算)
- [ADR-0047](0047-python-in-dedicated-worker-with-terminal-stdin.md) — Python を専用の Worker で動かし、SAB で stdin を渡す (本 ADR は Worker の置き場所を改める)
- Issue #719 (実害の再現と受け入れ条件) / #650 (方式の決定と PoC の実測) / #707 (`InteractiveStdin`) / #723 (通信の方針) / #411 (本番の CSP)
- `packages/editor/src/executors/python/` — `PythonRunner.ts` (親の側)・`pythonRunnerDocument.ts` (srcdoc・CSP・属性)・`pythonRunnerWorkerSource.ts`・`pythonRunnerProtocol.ts` (検査)
- `packages/e2e/tests/python-isolation.spec.ts` — 隔離の回帰
