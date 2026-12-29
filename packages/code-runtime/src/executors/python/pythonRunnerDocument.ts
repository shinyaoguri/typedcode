/**
 * Python の runner (sandbox iframe に読ませる同じ origin の静的なページ) の中身 (#719 / #650 / #897)。
 *
 * iframe は `sandbox="allow-scripts"` (allow-same-origin なし = opaque origin) と `allow="cross-origin-isolated"` を持ち、
 * `src=` で runner のページ (`deliveryPaths.ts` の `RUNNER_PAGE_DIRS.python`) を読む。opaque origin なので、実行コードから
 * editor の IndexedDB (proof)・localStorage・親 DOM に届かない。`allow="cross-origin-isolated"` は、runner の中の Worker で
 * SharedArrayBuffer と `Atomics.wait` (同期の `input()`) を使うため (親は COOP / COEP で cross-origin isolated。
 * 付けないと runner は isolated にならない = #719 の PoC。runner のページの応答も `/*` の COEP を受ける)。
 * isolated かどうかは文書の `crossOriginIsolated` ではなく、検査用の Worker 同士で SharedArrayBuffer を実際に共有して
 * 確かめる (#1050。WebKit では opaque origin の文書の値が false になり、文書と Worker の間では SharedArrayBuffer を
 * 受け渡せない (DataCloneError) が、Worker の中では true になり、Worker 同士なら共有できる)。
 *
 * Worker は `blob:` の URL から起こす。macOS 27 の WebKit は、この iframe の中の `blob:` の Worker を読み込みの段階で
 * 止める (`error`) ので、そのときだけ全部の Worker を data URL から起こす (#1574。`sandbox/workerUrlSource.ts`)。
 *
 * ページは外部の classic script を 1 本だけ読む (`executors/runnerPages.ts` がビルドで組み立てる。module script に
 * しない: opaque origin からの module script の取得は `Origin: null` の CORS の要求になって落ちる)。そのスクリプトが
 * classic Worker を 2 本 (Pyodide の Worker = pythonRunnerWorkerSource.ts と、stdin の書き手 =
 * stdinWriterWorkerSource.ts) 起こし、親と Worker のメッセージを中継する:
 * - opaque origin の iframe の中 (`self.origin === 'null'`) でだけ動く。runner のページは URL で開けるので、sandbox の
 *   無い iframe や別のサイトの iframe に読まれたら何もしない (アプリの origin で実行コードを動かさない)
 * - 親の origin は自分の URL から取る (`new URL(location.href).origin`。opaque origin でも URL は配信元のもの。
 *   runner のページはアプリと同じ配信物から配る)。親へはこの origin を宛先にして送る
 * - 親からのメッセージは `e.source === parent`・`e.origin === 親の origin`・runnerId・type の許可リストと型を確かめ、
 *   外れたものは捨てる。スクリプトは静的なので、runnerId は親の最初のメッセージで受け取り、以後はその一致を見る
 * - 準備応答 (`runner-ready`) は runnerId を持たない。起動時に検査用の classic Worker
 *   (`PYTHON_ISOLATION_PROBE_SOURCE`) を 2 本起こして MessageChannel でつなぎ、stdin の経路と同じ形 (片方が作った
 *   SharedArrayBuffer をもう片方へ渡し、`Atomics.wait` / `notify` で書き換えた値が届く。どちらの Worker の
 *   `crossOriginIsolated` も true) が通るときだけ `crossOriginIsolated: true` を返す。SharedArrayBuffer や Atomics が
 *   無い・Worker を作れない・渡せない (DataCloneError / messageerror)・Worker の error・`Atomics.wait` が使えない・
 *   値が届かない (共有されない) はどれも false。`blob:` の検査用の Worker が返事の前に失敗した (error か、作れない) ときだけ、
 *   data URL で同じ検査をやり直す。返事が来て false なら、やり直さない。data URL の Worker の `crossOriginIsolated` は
 *   仕様で false なので見ず、受け渡しが通ることだけで判定する (#1574)。検査用の Worker は結果が出たら止める。返事が来なければ準備応答を
 *   送らず、親の準備の上限で止まる
 * - isolated でなければ親のメッセージを受けず Pyodide の Worker も作らない。親はそれを見て実行しない (fail closed。
 *   同じ origin の Worker での実行へは戻らない)。Worker は runnerId を受け取ったときに起こす
 *   (失敗は runnerId 付きの `fatal`)
 * - Pyodide の本体 (`pyodideLibrary.ts` の 5 ファイル) は、親が読んで `init` に付けてくる中身 (ArrayBuffer) を、揃っていることを
 *   確かめて Worker へ渡す (transfer)。runner の中からは自分の配信元へ取りに行かない (#1499。理由は `pyodideFiles.ts`)。
 *   揃っていなければ `init-error`
 * - stdin の SharedArrayBuffer は Pyodide の Worker が run ごとに作り、書き手の Worker へ渡す (Worker 同士の
 *   MessageChannel。runner は触れない)。親からの `stdin` / `stdin-eof` は書き手へ中継し、書き手が貯めて、
 *   Pyodide の Worker が入力を求めたら (`stdin-request` → runner → 書き手の `offer`) 書く。書けなかった (貯めが空)
 *   ときだけ、書き手が runner へ返し、runner が `stdin-request` を親へ返す
 *
 * CSP: 既定はすべて禁止し、runner のスクリプト (自分の配信物 = 'self')・Wasm のコンパイル ('wasm-unsafe-eval')・
 * 自分が作る Worker と、Worker が読む Pyodide のスクリプト (blob: と data:) を許す。`'unsafe-eval'` は付けない
 * (Python から `js.eval` で runner の中身に触れさせない)。通信 (connect-src) は、追加ライブラリの配信元と、micropip が
 * import から拾ったパッケージを入れるための PyPI だけ (自分の配信元へも通さない。#1499)。`src=` で読んだ opaque origin の文書は親の CSP を継承せず、自分の応答の
 * CSP を受ける (`blob:` と data URL の Worker はこの CSP を継承する)。ページの `<meta>` と配信の `_headers` (editor の `config/deliveryHeaders.ts`) の両方でこの値を渡す。
 */

import { scriptLiteral } from '../sandbox/runnerDocument.js';
import { SCRIPT_URL_SOURCE } from '../sandbox/workerUrlSource.js';
import { pyodideDirName } from '../../deliveryPaths.js';
import { PYTHON_RUNNER_CSP } from '../../origins.js';
import { PYODIDE_FILE_NAMES } from './pyodideLibrary.js';
import { PYTHON_RUNNER_WORKER_SOURCE } from './pythonRunnerWorkerSource.js';
import { STDIN_WRITER_WORKER_SOURCE } from './stdinWriterWorkerSource.js';

/** runner の CSP (正本は `origins.ts`。アプリの配信ヘッダと同じ値を読む)。ここに許可を足すときは ADR を更新する */
export { PYTHON_RUNNER_CSP };

/** stdin のデータ領域の大きさ (バイト) */
export const STDIN_CAPACITY_BYTES = 64 * 1024;

/**
 * 検査で、読み手の Worker が書き手の Worker の書き込みを待つ上限 (ミリ秒)。data URL でのやり直しも、最初の検査の始まりから
 * 数えてこの長さで終える。親の準備の上限 (`RUNNER_READY_TIMEOUT_MS`) より
 * 短くする (長いと、受け渡せないときに NOT_ISOLATED_ERROR ではなく準備の時間切れになる)
 */
export const ISOLATION_PROBE_WAIT_MS = 5_000;

/**
 * runner が起動時に classic Worker として 2 本起こし、Worker 同士で SharedArrayBuffer を共有できるかを
 * 確かめるだけのスクリプト (#1050)。stdin の経路 (Pyodide の Worker が作った領域を、書き手の Worker へ渡して
 * `Atomics.wait` で待つ) と同じ形を試す。起動メッセージは `{ role: 'reader' | 'writer', port, waitMs, kind }` で、port は
 * もう一方の Worker につながる MessagePort、kind は Worker を起こした URL の種類 ('blob' | 'data')。data URL の Worker では、
 * 下の「cross-origin isolated」の代わりに SharedArrayBuffer があることだけを見る
 * - reader: 自分が cross-origin isolated なら Int32 × 2 の SharedArrayBuffer を作って先頭に 1 を書き、port で渡して、
 *   先頭が 1 でなくなるまで最大 waitMs ミリ秒 `Atomics.wait` で待つ。先頭が 2 になっていれば true を返す
 *   (`Atomics.wait` が使えない場所では投げるので false)
 * - writer: 自分が cross-origin isolated で、受け取ったものが SharedArrayBuffer で先頭が 1 なら、2 に書き換えて
 *   `Atomics.notify` し、true を返す。それ以外 (受け取れない messageerror も) は false
 * テンプレートリテラルと `${` は中で使わない
 */
export const PYTHON_ISOLATION_PROBE_SOURCE = `(function () {
  'use strict';
  var kind = 'blob';
  function isolated() {
    return (kind === 'data' || self.crossOriginIsolated === true) && typeof SharedArrayBuffer === 'function';
  }
  function reader(peer, waitMs) {
    var ok = false;
    try {
      if (isolated()) {
        var cells = new Int32Array(new SharedArrayBuffer(8));
        Atomics.store(cells, 0, 1);
        peer.postMessage(cells.buffer);
        ok = Atomics.wait(cells, 0, 1, waitMs) !== 'timed-out' && Atomics.load(cells, 0) === 2;
      }
    } catch (err) {
      ok = false;
    }
    self.postMessage(ok);
  }
  function writer(peer) {
    peer.onmessage = function (m) {
      var ok = false;
      try {
        if (isolated() && m.data instanceof SharedArrayBuffer) {
          var cells = new Int32Array(m.data);
          if (Atomics.load(cells, 0) === 1) {
            Atomics.store(cells, 0, 2);
            Atomics.notify(cells, 0);
            ok = true;
          }
        }
      } catch (err) {
        ok = false;
      }
      self.postMessage(ok);
    };
    peer.onmessageerror = function () {
      self.postMessage(false);
    };
  }
  self.onmessage = function (e) {
    var d = e.data || {};
    if (!d.port) return;
    kind = d.kind;
    if (d.role === 'reader') reader(d.port, d.waitMs);
    else if (d.role === 'writer') writer(d.port);
  };
})();
`;

/**
 * runner の本体。先頭で INDEX_URL / PYODIDE_FILES / WORKER_SOURCE / STDIN_WRITER_SOURCE / PROBE_SOURCE / PROBE_WAIT_MS /
 * STDIN_CAPACITY と、`workerUrlSource.ts` の `tcScriptUrl` を定義してから使う。
 */
export const PYTHON_RUNNER_SCRIPT = `
  var PARENT_ORIGIN = new URL(location.href).origin;
  // 同じ origin のアプリが sandbox (opaque origin) の iframe に読ませたときだけ動く。runner のページは URL で
  // 開けるので、sandbox の無い iframe・別のサイトの iframe・直接の表示では何もしない (アプリの origin で
  // 実行コードを動かさない)
  if (self.origin !== 'null' || parent === self) return;
  var RUNNER_ID = null;
  var port = null;
  var stdinPort = null;
  var runId = 0;
  // 検査 (probeIsolation) が通った Worker の種類 ('blob' | 'data')。null の間は親の要求を受けず、Pyodide の Worker も作らない
  var workerKind = null;

  function post(msg) {
    if (RUNNER_ID !== null) msg.runnerId = RUNNER_ID;
    parent.postMessage(msg, PARENT_ORIGIN);
  }

  function isRunId(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
  }

  function spawn(source) {
    return new Worker(tcScriptUrl(source, workerKind));
  }

  // stdin の経路と同じ形 (Worker が作った SharedArrayBuffer を別の Worker へ渡し、Atomics.wait / notify で値が届く) が
  // 成り立つかを、検査用の Worker 2 本で実際に確かめる (#1050)。文書の crossOriginIsolated は見ない: WebKit では
  // opaque origin の sandbox iframe の文書で false になるが、その中の Worker では true になり、Worker 同士なら
  // SharedArrayBuffer を共有できる (文書と Worker の間では DataCloneError になる)。report には通った種類か null を渡す
  function probeIsolation(report) {
    if (typeof SharedArrayBuffer !== 'function' || typeof Atomics !== 'object' || !Atomics) {
      report(null);
      return;
    }
    var deadline = Date.now() + PROBE_WAIT_MS;
    probeWith('blob', deadline, function (ok, started) {
      if (ok || started) {
        report(ok ? 'blob' : null);
        return;
      }
      // blob: の Worker が起きないブラウザ (macOS 27 の WebKit。#1574)
      probeWith('data', deadline, function (dataOk) {
        report(dataOk ? 'data' : null);
      });
    });
  }

  // 1 つの種類の Worker で検査する。started は、失敗の前に検査用の Worker から返事が来ていたか
  function probeWith(kind, deadline, report) {
    var probes = [];
    var urls = [];
    var settled = false;
    var started = false;
    function finish(ok) {
      if (settled) return;
      settled = true;
      for (var i = 0; i < probes.length; i++) probes[i].terminate();
      for (var j = 0; j < urls.length; j++) URL.revokeObjectURL(urls[j]);
      report(ok, started);
    }
    function launch(role, peer) {
      // 先に起こした方が失敗して結果が出ていれば、もう起こさない (起こすと止める人がいない)
      if (settled) return;
      var url = tcScriptUrl(PROBE_SOURCE, kind);
      urls.push(url);
      var probe = new Worker(url);
      probes.push(probe);
      probe.onmessage = function (e) {
        started = true;
        // 読み手の true だけで通す (書き手が共有された値を書き換えた後でしか true にならない)。false はどちらからでも落とす
        if (e.data !== true) finish(false);
        else if (role === 'reader') finish(true);
      };
      probe.onmessageerror = function () {
        started = true;
        finish(false);
      };
      probe.onerror = function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        finish(false);
      };
      probe.postMessage({ role: role, port: peer, waitMs: Math.max(0, deadline - Date.now()), kind: kind }, [peer]);
    }
    try {
      var channel = new MessageChannel();
      launch('writer', channel.port2);
      launch('reader', channel.port1);
    } catch (err) {
      finish(false);
    }
  }

  // Pyodide の Worker からのメッセージを親へ中継する。入力を求められたら、書き手に書けるかを聞く
  function relay(m) {
    var x = m.data;
    if (!x || typeof x !== 'object' || typeof x.type !== 'string') return;
    if (x.type === 'stdin-request') {
      if (x.runId === runId && stdinPort) stdinPort.postMessage({ type: 'offer', runId: runId });
      return;
    }
    var copy = {};
    for (var key in x) {
      if (Object.prototype.hasOwnProperty.call(x, key)) copy[key] = x[key];
    }
    post(copy);
  }

  // 書き手が貯めを持っていなかったときだけ、親に入力を求める (received は書き手が受け取っていた数)
  function relayStdin(m) {
    var x = m.data;
    if (!x || typeof x !== 'object' || x.type !== 'stdin-request' || x.runId !== runId) return;
    post({ type: 'stdin-request', runId: runId, received: x.received });
  }

  function crashed(prefix) {
    return function (ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      post({ type: 'fatal', message: prefix + String((ev && ev.message) || 'worker error') });
    };
  }

  // Pyodide の Worker と stdin の書き手の Worker を起こし、runner ⇔ 各 Worker と Worker 同士を MessageChannel でつなぐ。
  // stdin の SharedArrayBuffer は Worker 同士の間でだけ共有し、runner は触れない
  function start() {
    var worker;
    var stdinWorker;
    try {
      worker = spawn(WORKER_SOURCE);
      stdinWorker = spawn(STDIN_WRITER_SOURCE);
    } catch (err) {
      post({ type: 'fatal', message: 'Failed to start the Python runner: ' + String((err && err.message) || err) });
      return;
    }
    worker.onerror = crashed('The Python runner crashed: ');
    stdinWorker.onerror = crashed('The Python stdin channel crashed: ');
    var toWorker = new MessageChannel();
    var toStdin = new MessageChannel();
    var between = new MessageChannel();
    port = toWorker.port1;
    port.onmessage = relay;
    stdinPort = toStdin.port1;
    stdinPort.onmessage = relayStdin;
    worker.postMessage(
      { type: 'connect', port: toWorker.port2, stdinPort: between.port1, indexURL: INDEX_URL, stdinCapacity: STDIN_CAPACITY },
      [toWorker.port2, between.port1]
    );
    stdinWorker.postMessage({ type: 'connect', runner: toStdin.port2, reader: between.port2 }, [toStdin.port2, between.port2]);
  }

  // 親が読んだ Pyodide の本体を、揃っていることを確かめて Worker へ渡す
  function initPyodide(received) {
    var files = {};
    var buffers = [];
    for (var i = 0; i < PYODIDE_FILES.length; i++) {
      var name = PYODIDE_FILES[i];
      var body = received && received[name];
      if (!(body instanceof ArrayBuffer)) {
        post({ type: 'init-error', error: 'The runner did not receive ' + name });
        return;
      }
      files[name] = body;
      buffers.push(body);
    }
    port.postMessage({ type: 'init', files: files }, buffers);
  }

  function onParentMessage(e) {
    if (e.source !== parent || e.origin !== PARENT_ORIGIN || workerKind === null) return;
    var d = e.data;
    if (!d || typeof d !== 'object' || typeof d.runnerId !== 'string' || d.runnerId === '') return;
    if (RUNNER_ID === null) {
      // 最初のメッセージで、この runner の ID を受け取って Worker を起こす
      RUNNER_ID = d.runnerId;
      start();
    } else if (d.runnerId !== RUNNER_ID) {
      return;
    }
    if (!port || !stdinPort) return;
    switch (d.type) {
      case 'init':
        initPyodide(d.files);
        return;
      case 'run': {
        var okPackages = Array.isArray(d.packages) && d.packages.every(function (p) {
          return typeof p === 'string';
        });
        if (!isRunId(d.runId) || typeof d.code !== 'string' || !okPackages) return;
        if (typeof d.outputBudgetChars !== 'number' || !(d.outputBudgetChars > 0)) return;
        runId = d.runId;
        port.postMessage({
          type: 'run',
          runId: runId,
          code: d.code,
          packages: d.packages.slice(),
          outputBudgetChars: d.outputBudgetChars,
        });
        return;
      }
      case 'stdin':
        if (d.runId !== runId || typeof d.text !== 'string') return;
        stdinPort.postMessage({ type: 'stdin', runId: runId, text: d.text });
        return;
      case 'stdin-eof':
        if (d.runId !== runId) return;
        stdinPort.postMessage({ type: 'stdin-eof', runId: runId });
        return;
    }
  }

  addEventListener('message', onParentMessage);
  // 返事が来なければ準備応答を送らず、親の準備の上限 (RUNNER_NOT_STARTED_ERROR) で止まる
  probeIsolation(function (kind) {
    workerKind = kind;
    post({ type: 'runner-ready', crossOriginIsolated: kind !== null });
  });
`;

/**
 * runner のページが読む classic script (Worker のソースを埋め込んだ、静的な 1 本)。`pyodideVersion` は配信する Pyodide の版。
 * Pyodide の中では相対の URL を解決できない (`blob:` か data URL の Worker) ので、runner のページの URL から絶対 URL を作って渡す
 */
export function buildPythonRunnerScript(
  pyodideVersion: string,
  workerSource: string = PYTHON_RUNNER_WORKER_SOURCE,
  stdinWriterSource: string = STDIN_WRITER_WORKER_SOURCE
): string {
  return (
    '(function () {\n' +
    `var INDEX_URL = new URL(${scriptLiteral(`${pyodideDirName(pyodideVersion)}/`)}, location.href).href;\n` +
    `var PYODIDE_FILES = ${JSON.stringify(PYODIDE_FILE_NAMES)};\n` +
    `var STDIN_CAPACITY = ${STDIN_CAPACITY_BYTES};\n` +
    `var WORKER_SOURCE = ${scriptLiteral(workerSource)};\n` +
    `var STDIN_WRITER_SOURCE = ${scriptLiteral(stdinWriterSource)};\n` +
    `var PROBE_SOURCE = ${scriptLiteral(PYTHON_ISOLATION_PROBE_SOURCE)};\n` +
    `var PROBE_WAIT_MS = ${ISOLATION_PROBE_WAIT_MS};\n` +
    `${SCRIPT_URL_SOURCE}${PYTHON_RUNNER_SCRIPT}\n})();\n`
  );
}
