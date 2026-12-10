/**
 * JS / TS の runner のスクリプト (runner のページが読む classic script。#290 / #897)。
 * CSP と、スクリプトの振る舞い (opaque origin の iframe の中でだけ動く・親と同じ origin の `run` を 1 回だけ受ける・
 * 受け取った runId を以後のメッセージに付ける) を確かめる。スクリプトは node の vm で評価し、window・Worker・
 * MessageChannel を偽物にする。
 */

import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { buildSandboxRunnerScript, SANDBOX_RUNNER_CSP, scriptLiteral } from '../runnerDocument.js';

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
  it("allows only the runner's own script, eval and blob workers, and no network or inline script", () => {
    const csp = directives(SANDBOX_RUNNER_CSP);
    expect(csp.get('default-src')).toEqual(["'none'"]);
    expect(csp.get('script-src')).toEqual(["'self'", "'unsafe-eval'", 'blob:']);
    expect(csp.get('worker-src')).toEqual(['blob:']);
    expect(csp.get('connect-src')).toEqual(["'none'"]);
  });
});

interface Posted {
  message: Record<string, unknown>;
  target: string;
}

/** runner のスクリプトを偽の window で動かす。`origin` は runner の文書の origin (sandbox なら 'null') */
function startRunner(opts: { origin?: string; topLevel?: boolean } = {}) {
  const toParent: Posted[] = [];
  const workers: { source: string; posted: Record<string, unknown>[] }[] = [];
  const blobs = new Map<string, string>();
  let listener: ((e: { source: unknown; origin: string; data: unknown }) => void) | null = null;
  const parentWindow = {
    postMessage: (message: Record<string, unknown>, target: string) => toParent.push({ message, target }),
  };
  const port1: { onmessage: ((e: { data: unknown }) => void) | null } = { onmessage: null };
  class FakeWorker {
    posted: Record<string, unknown>[] = [];
    onerror: unknown = null;
    constructor(url: string) {
      workers.push({ source: blobs.get(url) as string, posted: this.posted });
    }
    postMessage(m: Record<string, unknown>) {
      this.posted.push(m);
    }
  }
  class FakeURL extends URL {
    static override createObjectURL(blob: Blob | MediaSource): string {
      const url = `blob:${blobs.size}`;
      // 偽の Blob (上の class) は部品を parts に持つ
      blobs.set(url, (blob as unknown as { parts: string[] }).parts.join(''));
      return url;
    }
  }
  const context = vm.createContext({
    origin: opts.origin ?? 'null',
    location: { href: `${APP}/runner/js/?v=1` },
    addEventListener: (type: string, fn: typeof listener) => {
      if (type === 'message') listener = fn;
    },
    Blob: class {
      constructor(public parts: string[]) {}
    },
    URL: FakeURL,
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
  return { toParent, workers, fromParent, fromWorker, hasListener: () => listener !== null, run };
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
