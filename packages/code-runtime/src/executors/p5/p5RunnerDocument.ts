/**
 * p5.js の runner (sandbox iframe に読ませる同じ origin の静的なページ) の中身 (#1295 / ADR-0706)。
 *
 * iframe は `sandbox="allow-scripts"` だけを持つ (allow-same-origin なし = opaque origin)。ページの組み立てと隔離の考え方は
 * JS / TS の runner (`../sandbox/runnerDocument.ts`) と同じで、違うのは次の 2 つ:
 * - 学習者のコードは Worker ではなくページそのもので動かす (描画と入力に DOM が要る)。同期の無限ループで親が止まらない
 *   ことは、Chromium が sandbox の iframe を別プロセスで動かすことに頼る (実測と対応ブラウザは docs/pitfalls の p5.js の項)
 * - コードは Blob の classic script として 1 回だけ読む。関数の `setup` / `draw` がそのまま global になり p5 の global mode
 *   から見え、エラーの行・列は書いたコードのまま合う (前置きを足さないので引き算が要らない)
 *
 * p5 本体は改変せずに別ファイルで配り (`runnerPages.ts` の `P5_LIBRARY`)、実行要求を受けてから読む。ページの読み込みが
 * 終わった (`readyState` が complete の) 後に読むので、p5 自身の global mode の起動は setup / draw の無い時点で空振りし、
 * コードを読み終えた後に下の `startSketch` が同じ条件で 1 回だけ起動する。
 *
 * 素材 (入力ファイル。#1296) は実行要求と同じメッセージで届くので、p5 を読み始める時点で全部そろっている。p5 を読み終えて
 * から `loadImage` と `loadJSON` を差し替え (`p5AssetsSource.ts`)、その後でコードを読む。
 *
 * 親へ送るのは JS / TS の runner と同じ形 (`../sandbox/protocol.ts`)。描画は終わらないので `done` は未捕捉の例外と Promise の
 * 拒否 (`failure`) のときだけ送る (フレームごとの成功は送らない)。学習者のコードは runner と同じ realm で動くので、run の ID と
 * ネイティブの関数は、コードを読む前に閉包の中へ取っておく (コードからは ID が見えず、結果を偽れない)。コードを読んだ後に届く
 * 「画像を保存」の要求 (#1297。`p5SaveSource.ts`) は、コードが横取りできるので ID を持たない。
 */

import { CONSOLE_SOURCE } from '../sandbox/consoleSource.js';
import { scriptLiteral } from '../sandbox/runnerDocument.js';
import { P5_ASSETS_SOURCE } from './p5AssetsSource.js';
import { P5_SAVE_SOURCE } from './p5SaveSource.js';

/** runner の本体。先頭で P5_FILE (p5 本体のファイル名) を定義してから使う */
const P5_RUNNER_SCRIPT = [
  `
  var g = window;
  var host = g.parent;
  var PARENT_ORIGIN = new URL(location.href).origin;
  // アプリが sandbox (opaque origin) の iframe に読ませたときだけ動く (runnerDocument.ts と同じ検査)
  if (g.origin !== 'null' || host === g) return;
  var nativeSetTimeout = g.setTimeout.bind(g);
  var nativeNow = g.performance.now.bind(g.performance);
  var stringify = JSON.stringify;
  var createUrl = URL.createObjectURL.bind(URL);
  var budget = Infinity;
  var finished = false;
  var runId = null;
  var sketchUrl = null;

  // WebRTC は CSP の connect-src で止まらないので、コードを読む前に入口を消す。新しい realm (子の iframe) は別の opaque origin で、
  // CSP も引き継ぐので、そこから取り直すこともできない (JS / TS の runner はコードを Worker で動かすので、もともと無い)
  Object.getOwnPropertyNames(g).forEach(function (name) {
    if (/^(webkit)?RTC/.test(name)) delete g[name];
  });

  function send(m) {
    host.postMessage(
      {
        type: m.type,
        runId: runId,
        text: m.text,
        outcome: m.outcome,
        exitCode: m.exitCode,
        message: m.message,
        saveId: m.saveId,
        reason: m.reason,
        notice: m.notice,
      },
      '*'
    );
  }
`,
  CONSOLE_SOURCE,
  P5_ASSETS_SOURCE,
  P5_SAVE_SOURCE,
  String.raw`
  function fatal(message) {
    if (finished) return;
    finished = true;
    send({ type: 'fatal', message: message });
  }

  // 学習者のコードの中の位置。p5 の中で投げた例外は、スタックを遡って最初に出てくるコードの行を指す
  function locate(stack) {
    var i = sketchUrl === null ? -1 : stack.indexOf(sketchUrl);
    var m = i < 0 ? null : /^:(\d+):(\d+)/.exec(stack.slice(i + sketchUrl.length));
    return m ? { line: m[1], column: m[2] } : null;
  }

  function reportUncaught(error, fallback, at) {
    if (finished) return;
    var text;
    try {
      text = error instanceof Error ? error.name + ': ' + error.message : fallback || String(error);
      var loc = (error instanceof Error && locate(String(error.stack || ''))) || at;
      if (loc) text += ' (at line ' + loc.line + ', column ' + loc.column + ')';
    } catch (e) {
      text = 'Error';
    }
    emit('stderr', text + '\n');
    flush();
    finished = true;
    send({ type: 'done', outcome: 'failure', exitCode: 1 });
  }

  function loadScript(src, crossOrigin, onload, message) {
    var script = document.createElement('script');
    if (crossOrigin !== null) script.crossOrigin = crossOrigin;
    script.onload = onload;
    script.onerror = function () {
      fatal(message);
    };
    script.src = src;
    document.body.appendChild(script);
  }

  function runSketch(code) {
    var P5 = g.p5;
    if (typeof P5 !== 'function') return fatal('Failed to load p5.js');
    installAssetLoaders(P5);
    installSaveNotice(P5);
    installConsole();
    g.addEventListener('error', function (ev) {
      ev.preventDefault();
      // 構文エラーはスタックにコードの行を持たないので、イベントの位置を使う
      var at = ev.filename === sketchUrl ? { line: ev.lineno, column: ev.colno } : null;
      reportUncaught(ev.error, ev.message, at);
    });
    g.addEventListener('unhandledrejection', function (ev) {
      ev.preventDefault();
      reportUncaught(ev.reason);
    });
    sketchUrl = createUrl(new Blob([code], { type: 'text/javascript' }));
    loadScript(
      sketchUrl,
      null,
      function startSketch() {
        if (finished) return;
        // p5 の global mode と同じ条件 (instance mode の new p5(...) を書いたコードでは起動しない)
        if ((typeof g.setup === 'function' || typeof g.draw === 'function') && !P5.instance) new P5();
      },
      'Failed to load the sketch'
    );
  }

  g.addEventListener('message', function (e) {
    if (e.source !== host || e.origin !== PARENT_ORIGIN) return;
    var d = e.data;
    if (runId !== null) {
      if (d && d.type === 'save-image' && typeof d.saveId === 'number') saveImage(d.saveId);
      return;
    }
    if (!d || d.type !== 'run' || typeof d.runId !== 'string' || d.runId === '' || typeof d.code !== 'string') return;
    if (d.files !== undefined && !isAssetList(d.files)) return;
    runId = d.runId;
    if (d.files) useAssets(d.files);
    if (typeof d.outputBudgetChars === 'number' && d.outputBudgetChars > 0) budget = d.outputBudgetChars;
    // opaque origin からは p5 のファイルも別の配信元なので、CORS で読まないと、その中で投げられた例外の中身を
    // ブラウザが伏せる (#1318)。応答の Access-Control-Allow-Origin は origins.ts の P5_RUNNER_CORS_HEADERS
    loadScript('./' + P5_FILE, 'anonymous', function () { runSketch(d.code); }, 'Failed to load p5.js');
  });

  function ready() {
    host.postMessage({ type: 'ready' }, '*');
  }
  if (document.readyState === 'complete') ready();
  else g.addEventListener('load', ready);
`,
].join('');

/** p5.js の runner のページが読む classic script。`p5FileName` はページと同じディレクトリの p5 本体 */
export function buildP5RunnerScript(p5FileName: string): string {
  return `(function () {\nvar P5_FILE = ${scriptLiteral(p5FileName)};\n${P5_RUNNER_SCRIPT}\n})();\n`;
}
