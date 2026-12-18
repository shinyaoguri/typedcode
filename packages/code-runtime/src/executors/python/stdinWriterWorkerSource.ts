/**
 * Python の runner (opaque origin の sandbox iframe) が、Pyodide の Worker と並べて起こす stdin の書き手の
 * classic Worker のソース (#1050)。
 *
 * Pyodide の stdin は同期で返す必要があるので、Pyodide の Worker は SharedArrayBuffer を `Atomics.wait` で待つ
 * (stdinChannelSource.ts)。その領域に書いて起こす役は、別のエージェントでなければならない。以前は runner の文書が
 * 書き手だったが、WebKit では opaque origin の文書と Worker の間で SharedArrayBuffer を受け渡せない
 * (DataCloneError。Worker 同士なら渡せる = #1050 の実測)。そこで書き手を Worker に移し、SharedArrayBuffer は
 * Worker 同士 (Pyodide の Worker と書き手) の間でだけ共有する。runner は文字列の行を中継するだけになる。
 *
 * - 起動メッセージ `{ type: 'connect', runner, reader }` を 1 回だけ受ける。runner は runner への port、reader は
 *   Pyodide の Worker への port。以後の通信はこの 2 つだけで行う (Worker の `postMessage` は runner が聞いていない)
 * - reader から: `{ type: 'buffer', runId, buffer }`。Pyodide の Worker が run ごとに作った領域で、届いたら書き手を
 *   作り、貯めておいた行を渡す
 * - runner から: `{ type: 'stdin', runId, text }` / `{ type: 'stdin-eof', runId }` (親から届いた行と入力の終わり)・
 *   `{ type: 'offer', runId }` (Pyodide の Worker が入力を求めた)。offer で書けなければ (貯めが空)、runner へ
 *   `{ type: 'stdin-request', runId, received }` を返す。received はこの run で受け取った stdin のメッセージの数で、
 *   親は送った数より少なければ「届く途中」とみなす (pythonRunnerProtocol.ts)
 * - run の境目は runId で決める。2 つの port からの到着順は保証されないので、新しい runId のメッセージが来たら
 *   (どちらの port からでも) 前の run の状態を捨てて、その run を始める。古い runId のメッセージは捨てる
 * - 領域が届く前の offer は、貯めがあれば何も返さない (領域が届いたときに書くので、Pyodide の Worker は起きる)
 *
 * 文字列定数にしているのは Blob にそのまま入れるため。テストは node の vm で評価する
 * (`__tests__/stdinWriterWorkerSource.test.ts`)。テンプレートリテラルと `${` は中で使わない。
 */

import { STDIN_CHANNEL_SOURCE } from './stdinChannelSource.js';

const WRITER_BODY = `
  var runner = null;
  var runId = 0;
  var writer = null;
  var queued = [];
  var closed = false;
  var received = 0;

  function isRunId(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
  }

  // 今の run のメッセージなら true。新しい run なら前の run の状態を捨てて始める
  function accept(id) {
    if (!isRunId(id) || id < runId) return false;
    if (id > runId) {
      runId = id;
      writer = null;
      queued = [];
      closed = false;
      received = 0;
    }
    return true;
  }

  function onRunner(e) {
    var d = e.data;
    if (!d || typeof d !== 'object' || !accept(d.runId)) return;
    if (d.type === 'stdin') {
      if (typeof d.text !== 'string') return;
      received++;
      if (writer) {
        writer.push(d.text);
        writer.offer();
      } else {
        queued.push(d.text);
      }
    } else if (d.type === 'stdin-eof') {
      received++;
      closed = true;
      if (writer) {
        writer.close();
        writer.offer();
      }
    } else if (d.type === 'offer') {
      if (writer ? writer.offer() : queued.length > 0 || closed) return;
      runner.postMessage({ type: 'stdin-request', runId: runId, received: received });
    }
  }

  function onReader(e) {
    var d = e.data;
    if (!d || typeof d !== 'object' || d.type !== 'buffer' || !(d.buffer instanceof SharedArrayBuffer)) return;
    if (!accept(d.runId) || writer) return;
    writer = tcStdinWriter(d.buffer);
    for (var i = 0; i < queued.length; i++) writer.push(queued[i]);
    queued = [];
    if (closed) writer.close();
    writer.offer();
  }

  function onConnect(e) {
    var d = e.data || {};
    if (runner || d.type !== 'connect' || !d.runner || !d.reader) return;
    self.removeEventListener('message', onConnect);
    runner = d.runner;
    runner.onmessage = onRunner;
    d.reader.onmessage = onReader;
  }
  self.addEventListener('message', onConnect);
`;

/** runner が Blob に入れて classic Worker として起動する、stdin の書き手のソース */
export const STDIN_WRITER_WORKER_SOURCE = `(function () {
  'use strict';
${STDIN_CHANNEL_SOURCE}
${WRITER_BODY}
})();
`;
