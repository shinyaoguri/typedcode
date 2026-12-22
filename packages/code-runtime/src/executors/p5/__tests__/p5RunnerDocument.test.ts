/**
 * p5.js の runner のスクリプト (#1295)。node の vm で評価し、window・document・Blob を偽物にする。`<script>` の読み込みは
 * テストが手で進める (p5 本体の読み込み → コードの読み込み → p5 の起動)。実際の p5 と iframe は e2e の `p5-sketch.spec.ts` が見る。
 */

import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { P5_RUNNER_CSP } from '../../../origins.js';
import { buildP5RunnerScript } from '../p5RunnerDocument.js';

const APP = 'https://typedcode.example';
type Listener = (event: Record<string, unknown>) => void;
interface FakeScript {
  src: string;
  onload: () => void;
  onerror: () => void;
}

function startRunner(opts: { origin?: string; topLevel?: boolean; loading?: boolean } = {}) {
  const sent: Record<string, unknown>[] = [];
  const scripts: FakeScript[] = [];
  const sources = new Map<string, string>();
  const listeners = new Map<string, Listener[]>();
  const timers: (() => void)[] = [];
  const parentWindow = { postMessage: (message: Record<string, unknown>) => sent.push(message) };
  class FakeURL extends URL {
    static override createObjectURL(blob: Blob | MediaSource): string {
      const url = `blob:null/${sources.size}`;
      sources.set(url, (blob as unknown as { parts: string[] }).parts.join(''));
      return url;
    }
  }
  const context = vm.createContext({
    origin: opts.origin ?? 'null',
    location: { href: `${APP}/runner/p5/?v=1` },
    performance: { now: () => 0 },
    console: {},
    RTCPeerConnection: class {},
    webkitRTCPeerConnection: class {},
    setTimeout: (fn: () => void) => timers.push(fn),
    addEventListener: (type: string, fn: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    document: {
      readyState: opts.loading ? 'loading' : 'complete',
      createElement: () => ({}),
      body: { appendChild: (script: FakeScript) => scripts.push(script) },
    },
    Blob: class {
      constructor(public parts: string[]) {}
    },
    URL: FakeURL,
    TextDecoder,
  });
  context.parent = parentWindow;
  vm.runInContext(`globalThis.window = globalThis;${opts.topLevel ? ' globalThis.parent = globalThis;' : ''}`, context);
  vm.runInContext(buildP5RunnerScript('p5-test.min.js'), context);

  const dispatch = (type: string, event: Record<string, unknown> = {}) => {
    for (const fn of listeners.get(type) ?? []) fn({ preventDefault: () => {}, ...event });
  };
  const run = (data: Record<string, unknown> = {}, from: { source?: unknown; origin?: string } = {}) =>
    dispatch('message', {
      source: from.source ?? parentWindow,
      origin: from.origin ?? APP,
      data: { type: 'run', runId: 'run-1', code: 'CODE', outputBudgetChars: 1000, ...data },
    });
  /** p5 本体の `<script>` を読み終える。`p5Started` は new p5() の回数 */
  const loadP5 = () => {
    vm.runInContext(
      'var p5Started = 0; function p5() { p5Started++; p5.instance = this; }' +
        ' var loaded = []; p5.prototype.loadJSON = function (url) { loaded.push(url); };',
      context
    );
    scripts[0]?.onload();
  };
  /** 学習者のコードの `<script>` を読み終える (本物のブラウザと同じく global で評価する) */
  const loadSketch = (source: string) => {
    vm.runInContext(source, context);
    scripts[1]?.onload();
  };
  const flush = () => {
    for (const fn of timers.splice(0)) fn();
  };
  return { sent, scripts, sources, context, dispatch, run, loadP5, loadSketch, flush };
}

/** コードを読み終えて描いている状態まで進める */
function drawing(source = 'function draw() {}') {
  const r = startRunner();
  r.run();
  r.loadP5();
  r.loadSketch(source);
  r.sent.length = 0;
  return r;
}

describe('P5_RUNNER_CSP', () => {
  it('allows only local scripts and in-page data, without unsafe-eval or external hosts', () => {
    expect(P5_RUNNER_CSP.split('; ')).toEqual([
      "default-src 'none'",
      "script-src 'self' blob:",
      "style-src 'unsafe-inline'",
      'img-src blob: data:',
      'connect-src blob:',
    ]);
  });
});

describe('p5.js runner script', () => {
  it('does nothing outside an opaque-origin frame (no sandbox, or opened as a top-level page)', () => {
    for (const r of [startRunner({ origin: APP }), startRunner({ topLevel: true })]) {
      r.run();
      expect([r.sent, r.scripts]).toEqual([[], []]);
    }
  });

  it('takes WebRTC, which the CSP does not cover, away before the sketch is read', () => {
    const r = startRunner();
    expect(['RTCPeerConnection' in r.context, 'webkitRTCPeerConnection' in r.context]).toEqual([false, false]);
  });

  it('says it is ready only after the page has loaded, so that p5 never starts before the sketch', () => {
    const r = startRunner({ loading: true });
    expect(r.sent).toEqual([]);
    r.dispatch('load');
    expect(r.sent).toEqual([{ type: 'ready' }]);
  });

  it('accepts a run only from the parent window and from the origin the runner page is served from', () => {
    const r = startRunner();
    r.run({}, { source: {} });
    r.run({}, { origin: 'https://evil.example' });
    r.run({ runId: '' });
    r.run({ code: 1 });
    r.run({ type: 'eval' });
    expect(r.scripts).toEqual([]);
    r.run();
    expect(r.scripts.map((s) => s.src)).toEqual(['./p5-test.min.js']);
  });

  it('reads the sketch once, unmodified, as a script of its own after p5 has loaded', () => {
    const r = startRunner();
    r.run();
    r.run({ runId: 'run-2', code: 'OTHER' });
    r.loadP5();
    expect(r.scripts).toHaveLength(2);
    expect(r.sources.get(r.scripts[1]?.src ?? '')).toBe('CODE');
  });

  it('starts the sketch once, with the files of the first run, however often and whenever the run is sent (#1296)', () => {
    const r = startRunner();
    const files = (text: string) => [{ path: 'a.json', bytes: new TextEncoder().encode(text) }];
    r.run({ files: files('1') });
    r.run({ files: files('2') });
    expect(r.scripts, 'the sketch waits for p5').toHaveLength(1);
    r.loadP5();
    r.run({ files: files('3') });
    r.loadSketch('function setup() {} new p5().loadJSON("a.json");');
    r.run({ files: files('4') });
    expect(r.scripts).toHaveLength(2);
    expect(r.context.p5Started).toBe(1);
    expect([...r.context.loaded].map((url: string) => r.sources.get(url))).toEqual(['49']); // "1" のバイト
  });

  it('ignores a run whose files are not a list of names and bytes (#1296)', () => {
    const r = startRunner();
    for (const files of [{}, [null], [{ path: 1, bytes: new Uint8Array() }], [{ path: 'a', bytes: 'text' }]]) {
      r.run({ files });
    }
    expect(r.scripts).toEqual([]);
  });

  it('starts p5 once the sketch has defined setup or draw as global functions', () => {
    const r = drawing('function setup() {}');
    expect(r.context.p5Started).toBe(1);
  });

  it('does not start a second p5 when the sketch has none of them or has made its own instance', () => {
    expect(drawing('var x = 1;').context.p5Started).toBe(0);
    expect(drawing('new p5(); function draw() {}').context.p5Started).toBe(1);
  });

  it('forwards the console output of the sketch with the run id', () => {
    const r = drawing('console.log("hi", 1); console.error("bad");');
    r.flush();
    r.context.console.log('later');
    r.flush();
    expect(r.sent).toContainEqual({ type: 'stdout', runId: 'run-1', text: 'later\n' });
  });

  it('stops forwarding output one character past the budget', () => {
    const r = startRunner();
    r.run({ outputBudgetChars: 5 });
    r.loadP5();
    r.sent.length = 0;
    r.loadSketch('console.log("0123456789"); console.log("more");');
    r.flush();
    expect(r.sent.map((m) => m.text)).toEqual(['012345']);
  });

  it('reports an uncaught exception once, at the line of the sketch, and says nothing after it', () => {
    const r = drawing();
    const url = r.scripts[1]?.src;
    const error = vm.runInContext('new TypeError("boom")', r.context) as Error;
    // instanceof は runner と同じ realm の Error で見る。p5 の中で投げた例外は、コードの行までスタックを遡る
    error.stack = `TypeError: boom\n    at f (${APP}/runner/p5/p5-test.min.js:3:99)\n    at draw (${url}:7:5)`;
    r.dispatch('error', { error, message: 'Uncaught TypeError: boom', filename: `${APP}/x.js`, lineno: 3, colno: 99 });
    r.dispatch('error', { error, message: 'Uncaught TypeError: boom' });
    r.context.console.log('after');
    r.flush();
    expect(r.sent).toEqual([
      { type: 'stderr', runId: 'run-1', text: 'TypeError: boom (at line 7, column 5)\n' },
      { type: 'done', runId: 'run-1', outcome: 'failure', exitCode: 1 },
    ]);
  });

  it('reports an unhandled promise rejection as a failure', () => {
    const r = drawing();
    r.dispatch('unhandledrejection', { reason: 'nope' });
    expect(r.sent.map((m) => [m.type, m.text ?? m.outcome])).toEqual([
      ['stderr', 'nope\n'],
      ['done', 'failure'],
    ]);
  });

  it('reports a syntax error at the position in the sketch and does not start p5', () => {
    const r = startRunner();
    r.run();
    r.loadP5();
    const error = vm.runInContext('new SyntaxError("Unexpected token")', r.context) as Error;
    error.stack = 'SyntaxError: Unexpected token';
    r.dispatch('error', { error, message: 'x', filename: r.scripts[1]?.src, lineno: 2, colno: 4 });
    r.loadSketch('function draw() {}');
    expect(r.sent.find((m) => m.type === 'stderr')?.text).toBe('SyntaxError: Unexpected token (at line 2, column 4)\n');
    expect(r.context.p5Started).toBe(0);
  });

  it('reports a p5 file that cannot be loaded as a start failure, not as a failure of the sketch', () => {
    const r = startRunner();
    r.run();
    r.scripts[0]?.onerror();
    expect(r.sent.slice(1)).toEqual([{ type: 'fatal', runId: 'run-1', message: 'Failed to load p5.js' }]);
  });
});
