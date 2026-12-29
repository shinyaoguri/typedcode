/**
 * JS / TS の runner (sandbox iframe に読ませる同じ origin の静的なページ) の中身 (#290 / ADR-0041 / #897)。
 *
 * iframe は `sandbox="allow-scripts"` だけを持つ (allow-same-origin なし = opaque origin) で、`src=` で
 * runner のページ (`deliveryPaths.ts` の `RUNNER_PAGE_DIRS.js`) を読む。ページは外部の classic script を 1 本だけ読み
 * (`executors/runnerPages.ts` がビルドで組み立てる。module script にしない: opaque origin からの module script の取得は
 * `Origin: null` の CORS の要求になって落ちる)、そのスクリプトが親から実行要求を 1 回だけ受けて Worker を作り、
 * Worker の出力を親へ中継する。Worker は `blob:` の URL から起こし、`blob:` の Worker が起きないブラウザ (macOS 27 の
 * WebKit) でだけ data URL から起こす (起動時に確かめる。`workerUrlSource.ts`。#1574)。iframe で直接実行しないのは、同じプロセスで動く同期ループが親のメインスレッドごと
 * 固めうるため (Worker なら iframe の除去で確実に止まる)。
 *
 * runner のスクリプトは静的 (run ごとに変わらない) なので、run の ID は親の最初のメッセージ (`run`) で受け取る。
 * 準備応答 (`ready`) は ID を持たず、それ以後に送るものはすべて受け取った ID を持つ。
 *
 * CSP: 既定はすべて禁止し、runner のスクリプト ('self')・Worker 内の AsyncFunction ('unsafe-eval')・自分が作る Worker
 * (blob: と data:) だけを許す。`connect-src 'none'` で fetch / XHR / WebSocket による外部送信の経路を作らない。
 * `src=` で読んだ opaque origin の文書は親の CSP を継承せず、自分の応答の CSP を受ける (`blob:` と data URL の Worker はこの CSP を
 * 継承する)。ページの `<meta>` と配信の `_headers` (editor の `config/deliveryHeaders.ts`) の両方でこの値を渡す。
 */

import { SANDBOX_RUNNER_CSP } from '../../origins.js';
import { SANDBOX_WORKER_SOURCE } from './workerSource.js';
import { SCRIPT_URL_SOURCE, WORKER_KIND_SOURCE } from './workerUrlSource.js';

/** runner の CSP (正本は `origins.ts`。アプリの配信ヘッダと同じ値を読む)。ここに許可を足すときは ADR-0041 を更新する */
export { SANDBOX_RUNNER_CSP };

/** JS の文字列リテラルとして埋め込む。`</script>` などで script が閉じないよう `<` を逃がす */
export function scriptLiteral(value: string): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(new RegExp(String.fromCharCode(0x2028), 'g'), '\\u2028')
    .replace(new RegExp(String.fromCharCode(0x2029), 'g'), '\\u2029');
}

/**
 * runner の本体。先頭で WORKER_SOURCE と、`workerUrlSource.ts` の `tcScriptUrl` / `tcDetectWorkerKind` を定義してから使う。
 * opaque origin の iframe の中 (`self.origin === 'null'`) でだけ動き、親 (parent) で、かつ runner のページと同じ
 * origin (= アプリ。自分の URL から取る) からの `{ type: 'run', runId, code, outputBudgetChars }` を 1 回だけ受け、
 * その runId を以後のメッセージに付ける。Worker 自身の postMessage は聞かない (ユーザーコードが偽の結果を送れないよう、受け取るのは
 * 起動時に渡した MessagePort だけ)。
 */
export const RUNNER_SCRIPT = `(function () {
  var PARENT_ORIGIN = new URL(location.href).origin;
  // 同じ origin のアプリが sandbox (opaque origin) の iframe に読ませたときだけ動く。runner のページは URL で
  // 開けるので、sandbox の無い iframe・別のサイトの iframe・直接の表示では何もしない (アプリの origin で
  // 実行コードを動かさない)
  if (self.origin !== 'null' || parent === self) return;
  var runId = null;
  var workerKind = 'blob';
  function post(msg) {
    if (runId !== null) msg.runId = runId;
    parent.postMessage(msg, '*');
  }
  addEventListener('message', function (e) {
    if (e.source !== parent || e.origin !== PARENT_ORIGIN || runId !== null) return;
    var d = e.data;
    if (!d || d.type !== 'run' || typeof d.runId !== 'string' || d.runId === '' || typeof d.code !== 'string') return;
    runId = d.runId;
    var worker;
    try {
      worker = new Worker(tcScriptUrl(WORKER_SOURCE, workerKind));
    } catch (err) {
      post({ type: 'fatal', message: 'Failed to start the code runner: ' + String((err && err.message) || err) });
      return;
    }
    var channel = new MessageChannel();
    channel.port1.onmessage = function (m) {
      var x = m.data;
      if (!x || typeof x !== 'object') return;
      if ((x.type === 'stdout' || x.type === 'stderr') && typeof x.text === 'string') {
        post({ type: x.type, text: x.text });
      } else if (x.type === 'done') {
        var ok = x.outcome === 'success';
        post({ type: 'done', outcome: ok ? 'success' : 'failure', exitCode: ok ? 0 : 1 });
      }
    };
    worker.onerror = function (ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      post({ type: 'fatal', message: 'The code runner crashed: ' + String((ev && ev.message) || 'worker error') });
    };
    worker.postMessage({ code: d.code, outputBudgetChars: d.outputBudgetChars, port: channel.port2 }, [channel.port2]);
  });
  tcDetectWorkerKind(function (kind) {
    workerKind = kind;
    post({ type: 'ready' });
  });
})();`;

/** runner のページが読む classic script (Worker のソースを埋め込んだ、静的な 1 本) */
export function buildSandboxRunnerScript(workerSource: string = SANDBOX_WORKER_SOURCE): string {
  return (
    `(function () {\nvar WORKER_SOURCE = ${scriptLiteral(workerSource)};\n` +
    `${SCRIPT_URL_SOURCE}${WORKER_KIND_SOURCE}\n${RUNNER_SCRIPT}\n})();\n`
  );
}
