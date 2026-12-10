/**
 * Python の runner のスクリプト (runner のページが読む classic script。#719 / #897)。CSP と、スクリプトの振る舞い
 * (opaque origin の iframe の中でだけ動く・受け取りの検査・runnerId の受け取り・fail closed・中継・stdin の受け渡し)
 * を確かめる。スクリプトは node の vm で評価し、window・Worker・MessageChannel を偽物にする。
 */

import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { buildPythonRunnerScript, PYTHON_RUNNER_CSP } from '../pythonRunnerDocument.js';
import { PYODIDE_CDN_URL } from '../pythonRunnerProtocol.js';

const RUNNER_ID = 'runner-1';
/** runner のページの配信元 (= 親の origin) */
const PARENT = 'https://typedcode.example';

function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp.split(';').map((d) => {
      const [name, ...values] = d.trim().split(/\s+/);
      return [name as string, values];
    })
  );
}

describe('Python runner CSP', () => {
  it('declares a CSP without eval or inline script that loads scripts only from itself and the Pyodide index and connects only to it and PyPI', () => {
    const csp = directives(PYTHON_RUNNER_CSP);
    expect(csp.get('default-src')).toEqual(["'none'"]);
    expect(csp.get('script-src')).toEqual(["'self'", "'wasm-unsafe-eval'", 'blob:', PYODIDE_CDN_URL]);
    expect(csp.get('worker-src')).toEqual(['blob:']);
    expect(csp.get('connect-src')).toEqual([PYODIDE_CDN_URL, 'https://pypi.org', 'https://files.pythonhosted.org']);
    expect(PYTHON_RUNNER_CSP).not.toContain("'unsafe-eval'");
    expect(PYTHON_RUNNER_CSP).not.toContain("'unsafe-inline'");
  });
});

interface Posted {
  message: Record<string, unknown>;
  target: string;
}

/** runner のスクリプトを偽の window で動かす。`origin` は runner の文書の origin (sandbox なら 'null') */
function startRunner(opts: { isolated?: boolean; origin?: string; topLevel?: boolean } = {}) {
  const script = buildPythonRunnerScript('WORKER');
  const toParent: Posted[] = [];
  const toWorker: Record<string, unknown>[] = [];
  const workers: { source: string; posted: Record<string, unknown>[] }[] = [];
  let parentListener: ((e: { source: unknown; origin: string; data: unknown }) => void) | null = null;
  const parentWindow = {
    postMessage: (message: Record<string, unknown>, target: string) => toParent.push({ message, target }),
  };
  const port1: { onmessage: ((e: { data: unknown }) => void) | null; postMessage(m: Record<string, unknown>): void } = {
    onmessage: null,
    postMessage: (m) => toWorker.push(m),
  };
  class FakeWorker {
    posted: Record<string, unknown>[] = [];
    onerror: unknown = null;
    constructor(public url: string) {
      workers.push({ source: blobs.get(url) as string, posted: this.posted });
    }
    postMessage(m: Record<string, unknown>) {
      this.posted.push(m);
    }
  }
  const blobs = new Map<string, string>();
  const context = vm.createContext({
    crossOriginIsolated: opts.isolated ?? true,
    parent: parentWindow,
    addEventListener: (type: string, fn: typeof parentListener) => {
      if (type === 'message') parentListener = fn;
    },
    Blob: class {
      constructor(public parts: string[]) {}
    },
    URL: class extends URL {
      static override createObjectURL(blob: Blob | MediaSource): string {
        const url = `blob:${blobs.size}`;
        // 偽の Blob (上の class) は部品を parts に持つ
        blobs.set(url, (blob as unknown as { parts: string[] }).parts.join(''));
        return url;
      }
    },
    origin: opts.origin ?? 'null',
    location: { href: `${PARENT}/runner/python/?v=1` },
    Worker: FakeWorker,
    MessageChannel: class {
      port1 = port1;
      port2 = { name: 'port2' };
    },
    SharedArrayBuffer: opts.isolated === false ? undefined : SharedArrayBuffer,
    Int32Array,
    Uint8Array,
    Atomics,
    TextEncoder,
  });
  vm.runInContext(`globalThis.self = globalThis;${opts.topLevel ? ' globalThis.parent = globalThis;' : ''}`, context);
  vm.runInContext(script, context);

  const fromParent = (data: Record<string, unknown>, e: { source?: unknown; origin?: string } = {}) =>
    (parentListener as ((e: { source: unknown; origin: string; data: unknown }) => void) | null)?.({
      source: e.source ?? parentWindow,
      origin: e.origin ?? PARENT,
      data: { runnerId: RUNNER_ID, ...data },
    });
  const fromWorker = (data: Record<string, unknown>) => port1.onmessage?.({ data });
  /** 親の最初の要求 (runnerId を渡して Worker を起こす) */
  const bind = () => fromParent({ type: 'init' });
  return { toParent, toWorker, workers, fromParent, fromWorker, bind, hasListener: () => parentListener !== null };
}

describe('Python runner script', () => {
  it('says whether it is isolated to the origin it is served from, without a runner ID, and waits for the parent', () => {
    const r = startRunner();
    expect(r.toParent).toEqual([{ message: { type: 'runner-ready', crossOriginIsolated: true }, target: PARENT }]);
    expect(r.workers).toEqual([]);
  });

  it('takes the runner ID from the first parent request, then starts the worker from the bundled source', () => {
    const r = startRunner();
    r.bind();
    expect(r.workers.map((w) => w.source)).toEqual(['WORKER']);
    expect(r.workers[0]?.posted[0]).toMatchObject({ type: 'connect', indexURL: PYODIDE_CDN_URL });
    expect(r.toWorker).toEqual([{ type: 'init' }]);
  });

  it('does nothing outside an opaque-origin frame (no sandbox, or opened as a top-level page)', () => {
    for (const r of [startRunner({ origin: PARENT }), startRunner({ topLevel: true })]) {
      expect(r.hasListener()).toBe(false);
      expect(r.toParent).toEqual([]);
    }
  });

  it('fails closed without cross-origin isolation: starts no worker and reports that it is not isolated', () => {
    const r = startRunner({ isolated: false });
    expect(r.toParent.map((p) => p.message)).toEqual([{ type: 'runner-ready', crossOriginIsolated: false }]);
    r.bind();
    expect(r.workers).toEqual([]);
    expect(r.toWorker).toEqual([]);
  });

  it('accepts a request only from the parent window, from the parent origin and, once bound, for this runner', () => {
    const r = startRunner();
    r.fromParent({ type: 'init' }, { source: {} });
    r.fromParent({ type: 'init' }, { origin: 'https://evil.example' });
    r.fromParent({ type: 'init', runnerId: '' });
    expect(r.workers).toEqual([]);
    r.bind();
    r.fromParent({ type: 'init', runnerId: 'runner-2' });
    r.fromParent({ type: 'eval', code: '1' });
    expect(r.toWorker).toEqual([{ type: 'init' }]);
  });

  it('starts a run with a fresh stdin buffer shared with the worker and rejects a malformed run', () => {
    const r = startRunner();
    r.bind();
    r.fromParent({ type: 'run', runId: 1, code: 1, packages: [], outputBudgetChars: 10 });
    r.fromParent({ type: 'run', runId: 1, code: 'x', packages: [1], outputBudgetChars: 10 });
    expect(r.toWorker).toEqual([{ type: 'init' }]);
    r.fromParent({ type: 'run', runId: 1, code: 'print(1)', packages: ['numpy'], outputBudgetChars: 10 });
    expect(r.toWorker.at(-1)).toEqual({
      type: 'run',
      runId: 1,
      code: 'print(1)',
      packages: ['numpy'],
      outputBudgetChars: 10,
      stdinBuffer: expect.any(SharedArrayBuffer),
    });
  });

  it('relays worker messages to the parent origin with the runner ID', () => {
    const r = startRunner();
    r.bind();
    r.fromWorker({ type: 'stdout', runId: 1, text: 'hi' });
    expect(r.toParent.at(-1)).toEqual({
      message: { type: 'stdout', runId: 1, text: 'hi', runnerId: RUNNER_ID },
      target: PARENT,
    });
  });

  it('hands buffered input to the waiting worker itself and asks the parent only when it has none', () => {
    const r = startRunner();
    r.bind();
    r.fromParent({ type: 'run', runId: 1, code: 'input()', packages: [], outputBudgetChars: 10 });
    const sab = r.toWorker.at(-1)?.stdinBuffer as SharedArrayBuffer;
    const state = new Int32Array(sab, 0, 2);

    r.fromParent({ type: 'stdin', runId: 1, text: 'あ\n' });
    expect(Atomics.load(state, 0)).toBe(1);
    expect(new TextDecoder().decode(new Uint8Array(sab, 8, Atomics.load(state, 1)))).toBe('あ\n');
    Atomics.store(state, 0, 0); // Worker が読んだ

    const before = r.toParent.length;
    r.fromWorker({ type: 'stdin-request', runId: 1 });
    expect(r.toParent.slice(before).map((p) => p.message)).toEqual([
      { type: 'stdin-request', runId: 1, received: 1, runnerId: RUNNER_ID },
    ]);
  });

  it('writes EOF as an empty chunk once the parent closes stdin, and ignores stdin of another run', () => {
    const r = startRunner();
    r.bind();
    r.fromParent({ type: 'run', runId: 2, code: 'input()', packages: [], outputBudgetChars: 10 });
    const sab = r.toWorker.at(-1)?.stdinBuffer as SharedArrayBuffer;
    const state = new Int32Array(sab, 0, 2);
    r.fromParent({ type: 'stdin', runId: 1, text: 'old\n' });
    expect(Atomics.load(state, 0)).toBe(0);
    r.fromParent({ type: 'stdin-eof', runId: 2 });
    expect([Atomics.load(state, 0), Atomics.load(state, 1)]).toEqual([1, 0]);
  });
});
