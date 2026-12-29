/**
 * runner が Worker を起こす URL の作り方 (#1574)。JS / TS と Python の runner のスクリプトと、Pyodide の Worker の文字列に
 * そのまま埋め込んで共有する。
 *
 * 既定は `blob:` の URL。macOS 27 の WebKit は、opaque origin (`sandbox="allow-scripts"`) で COEP `require-corp` の iframe が
 * 起こす `blob:` の Worker を、読み込みの段階で `error` にする (スクリプトは 1 行も走らない)。data URL の classic Worker なら
 * 起きるので、`blob:` が応答の前に失敗した環境でだけ data URL に切り替える。一律に data URL にはしない: Chromium は
 * data URL の Worker に SharedArrayBuffer を持たせず、Python の `input()` が動かなくなる。
 *
 * テンプレートリテラルと `${` は中で使わない。
 */

/**
 * `blob:` の Worker の応答を待つ上限 (ミリ秒)。応答も error も来なければ `blob:` のまま進む。親の準備の上限
 * (`limits.ts` の `RUNNER_READY_TIMEOUT_MS`) より短くする
 */
export const WORKER_KIND_DETECT_MS = 3_000;

/**
 * `tcScriptUrl(body, kind)`: スクリプトの中身 (文字列か ArrayBuffer) を読ませる URL を作る。kind は 'blob' | 'data'。
 * 'blob' の URL は、要らなくなったら呼び出し側が revoke する (data URL を revoke しても何も起きない)
 */
export const SCRIPT_URL_SOURCE = `
  function tcScriptUrl(body, kind) {
    if (kind !== 'data') return URL.createObjectURL(new Blob([body], { type: 'text/javascript' }));
    var bytes = typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body);
    // 引数の数に上限があるので、分けて文字列にする (pyodide.asm.js は 1 MB を超える)
    var parts = [];
    for (var i = 0; i < bytes.length; i += 0x8000) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)));
    }
    return 'data:text/javascript;charset=utf-8;base64,' + btoa(parts.join(''));
  }
`;

/**
 * `tcDetectWorkerKind(report)`: `blob:` の Worker を 1 本試し、使う種類を report に渡す。応答の前に失敗したとき
 * (コンストラクタの例外も) だけ 'data'。`SCRIPT_URL_SOURCE` の後ろに置く
 */
export const WORKER_KIND_SOURCE = `
  function tcDetectWorkerKind(report) {
    var url = null;
    var worker = null;
    var settled = false;
    function finish(kind) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (worker) worker.terminate();
      if (url) URL.revokeObjectURL(url);
      report(kind);
    }
    var timer = setTimeout(function () {
      finish('blob');
    }, ${WORKER_KIND_DETECT_MS});
    try {
      url = tcScriptUrl('postMessage(1);', 'blob');
      worker = new Worker(url);
      worker.onmessage = function () {
        finish('blob');
      };
      worker.onerror = function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        finish('data');
      };
    } catch (err) {
      finish('data');
    }
  }
`;
