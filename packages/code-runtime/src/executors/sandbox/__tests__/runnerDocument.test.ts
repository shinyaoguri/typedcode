/**
 * JS / TS の runner のスクリプト (runner のページが読む classic script。#290 / #897)。
 * CSP と、スクリプトの振る舞い (opaque origin の iframe の中でだけ動く・親と同じ origin の `run` を 1 回だけ受ける・
 * 受け取った runId を以後のメッセージに付ける) を確かめる。スクリプトは node の vm で評価し、window・Worker・
 * MessageChannel を偽物にする。
 */

import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { buildSandboxRunnerScript, SANDBOX_RUNNER_CSP, scriptLiteral } from '../runnerDocument.js';
import { ScriptUrls } from './scriptUrls.js';

const APP = 'https://typedcode.example';

function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp.split(';').map((d) => {
      const [name, ...values] = d.trim().split(/\s+/);
      return [name as string, values];
    })
  );
}

describe('SANDBOX_RUNNER_CSP', () => {
  it("allows only the runner's own script, eval and its own blob: and data: workers, and no network or inline script", () => {
    const csp = directives(SANDBOX_RUNNER_CSP);
    expect(csp.get('default-src')).toEqual(["'none'"]);
    expect(csp.get('script-src')).toEqual(["'self'", "'unsafe-eval'", 'blob:', 'data:']);
    expect(csp.get('worker-src')).toEqual(['blob:', 'data:']);
    expect(csp.get('connect-src')).toEqual(["'none'"]);
  });
});

interface Posted {
  message: Record<string, unknown>;
  target: string;
}

/**
 * runner のスクリプトを偽の window で動かす。`origin` は runner の文書の origin (sandbox なら 'null')、`blobWorkers` は
 * `blob:` の Worker が応答の前に失敗するか (macOS 27 の WebKit。#1574)、応答しないままか
 */
function startRunner(opts: { origin?: string; topLevel?: boolean; blobWorkers?: 'fail' | 'silent' } = {}) {
  const toParent: Posted[] = [];
  const workers: { source: string; scheme: string; posted: Record<string, unknown>[] }[] = [];
  /** 検出のために起こした Worker の URL の種類 */
  const probes: string[] = [];
  const urls = new ScriptUrls();
  let listener: ((e: { source: unknown; origin: string; data: unknown }) => void) | null = null;
  const parentWindow = {
    postMessage: (message: Record<string, unknown>, target: string) => toParent.push({ message, target }),
  };
  const port1: { onmessage: ((e: { data: unknown }) => void) | null } = { onmessage: null };
  class FakeWorker {
    posted: Record<string, unknown>[] = [];
    onerror: ((e: unknown) => void) | null = null;
    private messageHandler: ((e: unknown) => void) | null = null;
    private readonly scheme: string;
    constructor(url: string) {
      this.scheme = new URL(url).protocol;
      const source = urls.read(url);
      if (source === 'WORKER') workers.push({ source, scheme: this.scheme, posted: this.posted });
      else probes.push(this.scheme);
    }
    // 偽物なので、受け手が付いたところで結果を同期で返す
    set onmessage(fn: (e: unknown) => void) {
      this.messageHandler = fn;
      if (opts.blobWorkers === undefined) this.messageHandler({ data: 1 });
      else if (opts.blobWorkers === 'fail') queueMicrotask(() => this.onerror?.({}));
    }
    terminate() {}
    postMessage(m: Record<string, unknown>) {
      this.posted.push(m);
    }
  }
  const context = vm.createContext({
    origin: opts.origin ?? 'null',
    location: { href: `${APP}/runner/js/?v=1` },
    addEventListener: (type: string, fn: typeof listener) => {
      if (type === 'message') listener = fn;
    },
    ...urls.globals,
    TextEncoder,
    Uint8Array,
    btoa,
    setTimeout: () => 0,
    clearTimeout: () => {},
    Worker: FakeWorker,
    MessageChannel: class {
      port1 = port1;
      port2 = { name: 'port2' };
    },
  });
  context.parent = parentWindow;
  vm.runInContext(`globalThis.self = globalThis;${opts.topLevel ? ' globalThis.parent = globalThis;' : ''}`, context);
  vm.runInContext(buildSandboxRunnerScript('WORKER'), context);

  const fromParent = (data: Record<string, unknown>, e: { source?: unknown; origin?: string } = {}) =>
    listener?.({ source: e.source ?? parentWindow, origin: e.origin ?? APP, data });
  const fromWorker = (data: Record<string, unknown>) => port1.onmessage?.({ data });
  const run = { type: 'run', runId: 'run-1', code: 'console.log(1)', outputBudgetChars: 10 };
  return { toParent, workers, probes, fromParent, fromWorker, hasListener: () => listener !== null, run };
}

describe('JS runner script', () => {
  it('says it is ready without a run id, before the parent has sent one', () => {
    const r = startRunner();
    expect(r.toParent).toEqual([{ message: { type: 'ready' }, target: '*' }]);
  });

  it('does nothing outside an opaque-origin frame (no sandbox, or opened as a top-level page)', () => {
    for (const r of [startRunner({ origin: APP }), startRunner({ topLevel: true })]) {
      expect(r.hasListener()).toBe(false);
      expect(r.toParent).toEqual([]);
    }
  });

  it('accepts a run only from the parent window and from the origin the runner page is served from', () => {
    const r = startRunner();
    r.fromParent(r.run, { source: {} });
    r.fromParent(r.run, { origin: 'https://evil.example' });
    r.fromParent({ ...r.run, runId: '' });
    r.fromParent({ ...r.run, code: 1 });
    r.fromParent({ ...r.run, type: 'eval' });
    expect(r.workers).toEqual([]);
    r.fromParent(r.run);
    expect(r.workers.map((w) => w.source)).toEqual(['WORKER']);
    expect(r.workers[0]?.posted[0]).toMatchObject({ code: 'console.log(1)', outputBudgetChars: 10 });
  });

  it('starts only one worker per page and tags everything it relays with the run id it was given', () => {
    const r = startRunner();
    r.fromParent(r.run);
    r.fromParent({ ...r.run, runId: 'run-2' });
    expect(r.workers).toHaveLength(1);
    r.fromWorker({ type: 'stdout', text: 'hi' });
    r.fromWorker({ type: 'done', outcome: 'success' });
    r.fromWorker({ type: 'eval', text: 'x' });
    expect(r.toParent.slice(1).map((p) => p.message)).toEqual([
      { type: 'stdout', text: 'hi', runId: 'run-1' },
      { type: 'done', outcome: 'success', exitCode: 0, runId: 'run-1' },
    ]);
  });
});

describe('JS runner script and the kind of worker it starts (#1574)', () => {
  it('starts no data URL worker where blob: workers run', () => {
    const r = startRunner();
    r.fromParent(r.run);
    expect(r.probes).toEqual(['blob:']);
    expect(r.workers.map((w) => w.scheme)).toEqual(['blob:']);
  });

  it('runs the code in a data URL worker when a blob: worker fails before it answers', async () => {
    const r = startRunner({ blobWorkers: 'fail' });
    await Promise.resolve();
    expect(r.toParent.map((p) => p.message)).toEqual([{ type: 'ready' }]);
    r.fromParent(r.run);
    expect(r.workers.map((w) => [w.scheme, w.source])).toEqual([['data:', 'WORKER']]);
    expect(r.workers[0]?.posted[0]).toMatchObject({ code: 'console.log(1)' });
  });

  it('says it is ready only after the worker kind is known', () => {
    expect(startRunner({ blobWorkers: 'silent' }).toParent).toEqual([]);
  });
});

describe('buildSandboxRunnerScript', () => {
  it('embeds the worker source as a string literal and is the same for every run', () => {
    const script = buildSandboxRunnerScript('console.log("</script>")');
    expect(script).toContain(scriptLiteral('console.log("</script>")'));
    expect(buildSandboxRunnerScript()).toBe(buildSandboxRunnerScript());
  });
});

describe('scriptLiteral', () => {
  it('round-trips the value through a JavaScript string literal', () => {
    const value = `</script>  "'\\\n`;
    expect(vm.runInNewContext(scriptLiteral(value))).toBe(value);
    expect(scriptLiteral(value)).not.toContain('<');
  });
});
