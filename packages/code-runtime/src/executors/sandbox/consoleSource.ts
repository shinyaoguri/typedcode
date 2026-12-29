/**
 * 実行コードの出力を親へ送る部分 (console の代替と出力の予算)。JS / TS の Worker (`workerSource.ts`。#290) と p5.js の
 * runner (`../p5/p5RunnerDocument.ts`。#1295) の文字列に、そのまま埋め込んで共有する。
 *
 * 埋め込む側は、先に次の名前を同じ関数の中に置く (ここでは実行コードが書き換える前の参照だけを使う):
 * - `g`: グローバル (`console` を差し替える先)、`nativeSetTimeout`・`nativeNow`・`stringify`
 * - `budget` (出力の文字数の上限)、`finished` (終わった後は送らない)、`send(msg)` (親へ送る)
 *
 * ここが定義するもの: `emit(stream, text)`・`flush()`・`formatValue`・`installConsole()`。出力は予算を 1 文字超えた
 * ところで送るのをやめる (判定の正本は親)。テンプレートリテラルと `${` は中で使わない (String.raw の都合)。
 */
export const CONSOLE_SOURCE = String.raw`
  var FLUSH_CHARS = 8192;
  var emitted = 0;
  var budgetHit = false;
  var buffer = [];
  var bufferedChars = 0;
  var flushScheduled = false;
  // data URL から起きた Worker (#1574) では、スタックの URL が自分のソースになる (V8 は全体、WebKit は先頭の 1,024 文字)。
  // 出力では、先頭が同じ data URL を短い名前に替える
  var ownUrlHead = g.location && g.location.protocol === 'data:' ? g.location.href.slice(0, 200) : '';

  function hideOwnUrl(text) {
    var parts = text.split(ownUrlHead);
    for (var i = 1; i < parts.length; i++) parts[i] = 'runner.js' + parts[i].replace(/^[A-Za-z0-9+\/=]*/, '');
    return parts.join('');
  }

  function flush() {
    flushScheduled = false;
    var items = buffer;
    buffer = [];
    bufferedChars = 0;
    for (var i = 0; i < items.length; i++) send({ type: items[i][0], text: items[i][1] });
  }

  function emit(stream, text) {
    if (finished || budgetHit) return;
    if (ownUrlHead) text = hideOwnUrl(text);
    var room = budget - emitted;
    if (text.length > room) {
      // 予算を 1 文字だけ超えて送る (親がそこで超過を判定する)。以後は送らない
      text = text.slice(0, room + 1);
      budgetHit = true;
    }
    emitted += text.length;
    var last = buffer[buffer.length - 1];
    if (last && last[0] === stream) last[1] += text;
    else buffer.push([stream, text]);
    bufferedChars += text.length;
    if (budgetHit || bufferedChars >= FLUSH_CHARS) flush();
    else if (!flushScheduled) {
      flushScheduled = true;
      nativeSetTimeout(flush, 0);
    }
  }

  function formatValue(value, expand) {
    if (value === undefined) return 'undefined';
    if (value === null) return 'null';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (typeof value === 'function') return '[Function: ' + (value.name || 'anonymous') + ']';
    if (typeof value === 'symbol') return value.toString();
    if (value instanceof Error) return value.name + ': ' + value.message;
    if (Array.isArray(value)) {
      if (expand || value.length <= 10) {
        try {
          return stringify(value);
        } catch (e) {
          return '[Array]';
        }
      }
      return 'Array(' + value.length + ')';
    }
    if (typeof value === 'object') {
      try {
        var json = stringify(value, null, expand ? 2 : undefined);
        if (!expand && json.length > 100) return json.slice(0, 100) + '...';
        return json;
      } catch (e) {
        return '[Object]';
      }
    }
    return String(value);
  }

  function formatArgs(args) {
    var parts = [];
    for (var i = 0; i < args.length; i++) parts.push(formatValue(args[i]));
    return parts.join(' ');
  }

  function installConsole() {
    var timers = new Map();
    var counts = new Map();
    var out = function (text) {
      emit('stdout', text);
    };
    var err = function (text) {
      emit('stderr', text);
    };
    var noop = function () {};
    var proxy = {
      log: function () { out(formatArgs(arguments) + '\n'); },
      info: function () { out('[INFO] ' + formatArgs(arguments) + '\n'); },
      warn: function () { err('[WARN] ' + formatArgs(arguments) + '\n'); },
      error: function () { err('[ERROR] ' + formatArgs(arguments) + '\n'); },
      debug: function () { out('[DEBUG] ' + formatArgs(arguments) + '\n'); },
      trace: function () { out('[TRACE] ' + formatArgs(arguments) + '\n'); },
      dir: function (obj) { out(formatValue(obj, true) + '\n'); },
      table: function (data) {
        var text;
        try {
          text = stringify(data, null, 2);
        } catch (e) {
          text = '[Object]';
        }
        out('[TABLE] ' + text + '\n');
      },
      clear: function () { out('\x1b[2J\x1b[H'); },
      assert: function (condition) {
        if (!condition) err('Assertion failed: ' + formatArgs(Array.prototype.slice.call(arguments, 1)) + '\n');
      },
      count: function (label) {
        if (label === undefined) label = 'default';
        var c = (counts.get(label) || 0) + 1;
        counts.set(label, c);
        out(label + ': ' + c + '\n');
      },
      countReset: function (label) {
        counts.delete(label === undefined ? 'default' : label);
      },
      group: noop,
      groupCollapsed: noop,
      groupEnd: noop,
      time: function (label) {
        timers.set(label === undefined ? 'default' : label, nativeNow());
      },
      timeEnd: function (label) {
        if (label === undefined) label = 'default';
        var start = timers.get(label);
        if (start !== undefined) {
          out(label + ': ' + (nativeNow() - start).toFixed(2) + 'ms\n');
          timers.delete(label);
        }
      },
      timeLog: function (label) {
        if (label === undefined) label = 'default';
        var start = timers.get(label);
        if (start !== undefined) out(label + ': ' + (nativeNow() - start).toFixed(2) + 'ms\n');
      },
    };
    g.console = proxy;
  }
`;
