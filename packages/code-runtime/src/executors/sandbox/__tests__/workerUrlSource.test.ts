/**
 * Worker を起こす URL の作り方と、`blob:` の Worker が起きるかの検出 (runner に埋め込む文字列。#1574)。node の vm で評価する。
 */

import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { RUNNER_READY_TIMEOUT_MS } from '../limits.js';
import { SCRIPT_URL_SOURCE, WORKER_KIND_DETECT_MS, WORKER_KIND_SOURCE } from '../workerUrlSource.js';
import { ScriptUrls } from './scriptUrls.js';

type ProbeWorker = {
  url: string;
  terminated: boolean;
  onmessage: ((e: unknown) => void) | null;
  onerror: ((e: unknown) => void) | null;
};

function load(options: { constructorFails?: boolean } = {}) {
  const urls = new ScriptUrls();
  const workers: ProbeWorker[] = [];
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const context = vm.createContext({
    ...urls.globals,
    TextEncoder,
    Uint8Array,
    btoa,
    setTimeout: (fn: () => void, ms: number) => timers.push({ fn, ms, cleared: false }) - 1,
    clearTimeout: (id: number) => {
      (timers[id] as { cleared: boolean }).cleared = true;
    },
    Worker: class {
      terminated = false;
      onmessage = null;
      onerror = null;
      constructor(public url: string) {
        if (options.constructorFails) throw new Error('blocked');
        workers.push(this);
      }
      terminate() {
        this.terminated = true;
      }
    },
  });
  vm.runInContext(SCRIPT_URL_SOURCE + WORKER_KIND_SOURCE, context);
  const scriptUrl = vm.runInContext('tcScriptUrl', context) as (body: string | ArrayBuffer, kind: string) => string;
  const detect = () => {
    const reported: string[] = [];
    (vm.runInContext('tcDetectWorkerKind', context) as (report: (kind: string) => void) => void)((kind) =>
      reported.push(kind)
    );
    return reported;
  };
  return { urls, workers, timers, scriptUrl, detect };
}

describe('tcScriptUrl', () => {
  it.each(['blob', 'data'])('makes a %s: URL that reads back the same script, non-ASCII included', (kind) => {
    const { urls, scriptUrl } = load();
    const script = 'console.log("日本語 𠮷 %41 #?");\n';
    for (const body of [script, new TextEncoder().encode(script).buffer as ArrayBuffer]) {
      const url = scriptUrl(body, kind);
      expect(url.startsWith(`${kind}:`)).toBe(true);
      expect(urls.read(url)).toBe(script);
    }
  });

  it('makes a data URL of a script as large as pyodide.asm.js', () => {
    const { urls, scriptUrl } = load();
    const script = `/* ${'あx'.repeat(500_000)} */`;
    expect(urls.read(scriptUrl(new TextEncoder().encode(script).buffer as ArrayBuffer, 'data')) === script).toBe(true);
  });
});

describe('tcDetectWorkerKind', () => {
  it('keeps blob: workers once one of them answers, and cleans the probe up', () => {
    const t = load();
    const reported = t.detect();
    expect(reported).toEqual([]);
    expect(t.workers.map((w) => w.url.startsWith('blob:'))).toEqual([true]);
    t.workers[0]?.onmessage?.({ data: 1 });
    expect(reported).toEqual(['blob']);
    expect(t.workers[0]?.terminated).toBe(true);
    expect(t.urls.revoked).toEqual([t.workers[0]?.url]);
    expect(t.timers[0]?.cleared).toBe(true);
  });

  it('switches to data URLs when the blob: worker fails before it answers, even without an error message', () => {
    const t = load();
    const reported = t.detect();
    t.workers[0]?.onerror?.({});
    expect(reported).toEqual(['data']);
    expect(t.workers[0]?.terminated).toBe(true);
  });

  it('switches to data URLs when the blob: worker cannot be created', () => {
    expect(load({ constructorFails: true }).detect()).toEqual(['data']);
  });

  it('keeps blob: workers when nothing comes back within a limit shorter than the parent ready timeout', () => {
    const t = load();
    const reported = t.detect();
    expect(t.timers.map((timer) => timer.ms)).toEqual([WORKER_KIND_DETECT_MS]);
    expect(WORKER_KIND_DETECT_MS).toBeLessThan(RUNNER_READY_TIMEOUT_MS);
    t.timers[0]?.fn();
    // 時間切れの後に届いた失敗では変えない
    t.workers[0]?.onerror?.({});
    expect(reported).toEqual(['blob']);
  });
});
