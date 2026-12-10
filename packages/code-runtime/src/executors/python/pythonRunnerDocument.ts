/**
 * Python の runner (sandbox iframe に読ませる同じ origin の静的なページ) の中身 (#719 / #650 / #897)。
 *
 * iframe は `sandbox="allow-scripts"` (allow-same-origin なし = opaque origin) と `allow="cross-origin-isolated"` を持ち、
 * `src=` で runner のページ (`deliveryPaths.ts` の `RUNNER_PAGE_DIRS.python`) を読む。opaque origin なので、実行コードから
 * editor の IndexedDB (proof)・localStorage・親 DOM に届かない。`allow="cross-origin-isolated"` は、runner と Worker で
 * SharedArrayBuffer と `Atomics.wait` (同期の `input()`) を使うため (親は COOP / COEP で cross-origin isolated。
 * 付けないと runner は isolated にならない = #719 の PoC。runner のページの応答も `/*` の COEP を受ける)。
 *
 * ページは外部の classic script を 1 本だけ読む (`executors/runnerPages.ts` がビルドで組み立てる。module script に
 * しない: opaque origin からの module script の取得は `Origin: null` の CORS の要求になって落ちる)。そのスクリプトが
 * Blob の classic Worker (pythonRunnerWorkerSource.ts) を起こし、親と Worker のメッセージを中継する:
 * - opaque origin の iframe の中 (`self.origin === 'null'`) でだけ動く。runner のページは URL で開けるので、sandbox の
 *   無い iframe や別のサイトの iframe に読まれたら何もしない (アプリの origin で実行コードを動かさない)
 * - 親の origin は自分の URL から取る (`new URL(location.href).origin`。opaque origin でも URL は配信元のもの。
 *   runner のページはアプリと同じ配信物から配る)。親へはこの origin を宛先にして送る
 * - 親からのメッセージは `e.source === parent`・`e.origin === 親の origin`・runnerId・type の許可リストと型を確かめ、
 *   外れたものは捨てる。スクリプトは静的なので、runnerId は親の最初のメッセージで受け取り、以後はその一致を見る
 * - 準備応答 (`runner-ready`) は runnerId を持たない。cross-origin isolated でなければ `crossOriginIsolated: false`
 *   を返し、親のメッセージを受けず Worker も作らない。親はそれを見て実行しない (fail closed。同じ origin の
 *   Worker での実行へは戻らない)。Worker は runnerId を受け取ったときに起こす (失敗は runnerId 付きの `fatal`)
 * - stdin の SharedArrayBuffer は runner が run ごとに作って Worker と共有する。親からの `stdin` の行は
 *   ここに貯め、Worker が入力を求めたら書く。書けなかった (貯めが空) ときだけ `stdin-request` を親へ返す
 *
 * CSP: 既定はすべて禁止し、runner のスクリプト ('self')・Wasm のコンパイル ('wasm-unsafe-eval')・Blob の Worker・
 * Pyodide の配信元からのスクリプトを許す。`'unsafe-eval'` は付けない (Python から `js.eval` で runner の中身に
 * 触れさせない)。通信 (connect-src) は Pyodide の配信元と、micropip が import から拾ったパッケージを入れるための
 * PyPI だけ。`src=` で読んだ opaque origin の文書は親の CSP を継承せず、自分の応答の CSP を受ける (Blob の Worker は
 * この CSP を継承する)。ページの `<meta>` と配信の `_headers` (editor の `config/deliveryHeaders.ts`) の両方でこの値を渡す。
 */

import { scriptLiteral } from '../sandbox/runnerDocument.js';
import { PYODIDE_CDN_URL, PYTHON_RUNNER_CSP } from '../../origins.js';
import { PYTHON_RUNNER_WORKER_SOURCE } from './pythonRunnerWorkerSource.js';
import { STDIN_CHANNEL_SOURCE } from './stdinChannelSource.js';

/** runner の CSP (正本は `origins.ts`。アプリの配信ヘッダと同じ値を読む)。ここに許可を足すときは ADR を更新する */
export { PYTHON_RUNNER_CSP };

/** stdin のデータ領域の大きさ (バイト) */
export const STDIN_CAPACITY_BYTES = 64 * 1024;

/**
 * runner の本体。先頭で INDEX_URL / WORKER_SOURCE / STDIN_CAPACITY を定義し、STDIN_CHANNEL_SOURCE を
 * 連結してから使う。
 */
export const PYTHON_RUNNER_SCRIPT = String.raw`
  var PARENT_ORIGIN = new URL(location.href).origin;
  // 同じ origin のアプリが sandbox (opaque origin) の iframe に読ませたときだけ動く。runner のページは URL で
  // 開けるので、sandbox の無い iframe・別のサイトの iframe・直接の表示では何もしない (アプリの origin で
  // 実行コードを動かさない)
  if (self.origin !== 'null' || parent === self) return;
  var RUNNER_ID = null;
  var worker = null;
  var port = null;
  var runId = 0;
  var writer = null;
  var received = 0;

  function post(msg) {
    if (RUNNER_ID !== null) msg.runnerId = RUNNER_ID;
    parent.postMessage(msg, PARENT_ORIGIN);
  }

  function isRunId(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
  }

  function isolated() {
    return self.crossOriginIsolated === true && typeof SharedArrayBuffer === 'function';
  }

  function relay(m) {
    var x = m.data;
    if (!x || typeof x !== 'object' || typeof x.type !== 'string') return;
    // 入力があればここで渡す。渡せなかったときだけ親に入力を求める
    if (x.type === 'stdin-request') {
      if (x.runId !== runId || !writer || writer.offer()) return;
      post({ type: 'stdin-request', runId: runId, received: received });
      return;
    }
    var copy = {};
    for (var key in x) {
      if (Object.prototype.hasOwnProperty.call(x, key)) copy[key] = x[key];
    }
    post(copy);
  }

  function start() {
    try {
      var url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
      worker = new Worker(url);
    } catch (err) {
      post({ type: 'fatal', message: 'Failed to start the Python runner: ' + String((err && err.message) || err) });
      return;
    }
    worker.onerror = function (ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      post({ type: 'fatal', message: 'The Python runner crashed: ' + String((ev && ev.message) || 'worker error') });
    };
    var channel = new MessageChannel();
    port = channel.port1;
    port.onmessage = relay;
    worker.postMessage({ type: 'connect', port: channel.port2, indexURL: INDEX_URL }, [channel.port2]);
  }

  function onParentMessage(e) {
    if (e.source !== parent || e.origin !== PARENT_ORIGIN || !isolated()) return;
    var d = e.data;
    if (!d || typeof d !== 'object' || typeof d.runnerId !== 'string' || d.runnerId === '') return;
    if (RUNNER_ID === null) {
      // 最初のメッセージで、この runner の ID を受け取って Worker を起こす
      RUNNER_ID = d.runnerId;
      start();
    } else if (d.runnerId !== RUNNER_ID) {
      return;
    }
    if (!port) return;
    switch (d.type) {
      case 'init':
        port.postMessage({ type: 'init' });
        return;
      case 'run': {
        var okPackages = Array.isArray(d.packages) && d.packages.every(function (p) {
          return typeof p === 'string';
        });
        if (!isRunId(d.runId) || typeof d.code !== 'string' || !okPackages) return;
        if (typeof d.outputBudgetChars !== 'number' || !(d.outputBudgetChars > 0)) return;
        runId = d.runId;
        received = 0;
        var stdinBuffer = tcCreateStdinBuffer(STDIN_CAPACITY);
        writer = tcStdinWriter(stdinBuffer);
        port.postMessage({
          type: 'run',
          runId: runId,
          code: d.code,
          packages: d.packages.slice(),
          outputBudgetChars: d.outputBudgetChars,
          stdinBuffer: stdinBuffer,
        });
        return;
      }
      case 'stdin':
        if (d.runId !== runId || !writer || typeof d.text !== 'string') return;
        received++;
        writer.push(d.text);
        writer.offer();
        return;
      case 'stdin-eof':
        if (d.runId !== runId || !writer) return;
        received++;
        writer.close();
        writer.offer();
        return;
    }
  }

  addEventListener('message', onParentMessage);
  post({ type: 'runner-ready', crossOriginIsolated: isolated() });
`;

/** runner のページが読む classic script (Worker のソースを埋め込んだ、静的な 1 本) */
export function buildPythonRunnerScript(workerSource: string = PYTHON_RUNNER_WORKER_SOURCE): string {
  return (
    '(function () {\n' +
    `var INDEX_URL = ${scriptLiteral(PYODIDE_CDN_URL)};\n` +
    `var STDIN_CAPACITY = ${STDIN_CAPACITY_BYTES};\n` +
    `var WORKER_SOURCE = ${scriptLiteral(workerSource)};\n` +
    `${STDIN_CHANNEL_SOURCE}\n${PYTHON_RUNNER_SCRIPT}\n})();\n`
  );
}
