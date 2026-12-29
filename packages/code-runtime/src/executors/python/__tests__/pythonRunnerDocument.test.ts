/**
 * Python の runner のスクリプト (runner のページが読む classic script。#719 / #897 / #1050)。CSP と、スクリプトの振る舞い
 * (opaque origin の iframe の中でだけ動く・受け取りの検査・runnerId の受け取り・検査用の Worker による判定と fail closed・
 * 中継・stdin の受け渡し) を確かめる。スクリプトは node の vm で評価し、window・Worker・MessageChannel を偽物にする。
 * Pyodide の本体は親が `init` で渡すもの (#1499) を偽物で渡し、runner の文書が外へ出す要求は偽の `fetch` に残す。検査用の Worker と stdin の書き手の Worker は、本物のソースを別の vm で動かす (Pyodide の Worker だけは偽物)。
 */

import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import {
  buildPythonRunnerScript,
  ISOLATION_PROBE_WAIT_MS,
  PYTHON_ISOLATION_PROBE_SOURCE,
  PYTHON_RUNNER_CSP,
  STDIN_CAPACITY_BYTES,
} from '../pythonRunnerDocument.js';
import { PYODIDE_FILE_NAMES } from '../pyodideLibrary.js';
import { PYODIDE_CDN_URL } from '../pythonRunnerProtocol.js';
import { ScriptUrls } from '../../sandbox/__tests__/scriptUrls.js';
import { RUNNER_READY_TIMEOUT_MS } from '../../sandbox/limits.js';
import { STDIN_CHANNEL_SOURCE } from '../stdinChannelSource.js';
import { STDIN_WRITER_WORKER_SOURCE } from '../stdinWriterWorkerSource.js';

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
  it('declares a CSP without eval or inline script that loads scripts only from itself, blob: and data:, and connects only to the Pyodide package CDN and PyPI, not to its own origin (#1499)', () => {
    const csp = directives(PYTHON_RUNNER_CSP);
    expect(csp.get('default-src')).toEqual(["'none'"]);
    expect(csp.get('script-src')).toEqual(["'self'", "'wasm-unsafe-eval'", 'blob:', 'data:']);
    expect(csp.get('worker-src')).toEqual(['blob:', 'data:']);
    expect(csp.get('connect-src')).toEqual([PYODIDE_CDN_URL, 'https://pypi.org', 'https://files.pythonhosted.org']);
    expect(PYTHON_RUNNER_CSP).not.toContain("'unsafe-eval'");
    expect(PYTHON_RUNNER_CSP).not.toContain("'unsafe-inline'");
  });
});

type Msg = Record<string, unknown>;

interface Posted {
  message: Msg;
  target: string;
}

/**
 * 検査用の Worker の振る舞い。`ok` と `*-not-isolated` / `copy` / `no-wait` / `clone-error` / `messageerror` は、本物の
 * ソースを vm で動かし、Worker の環境 (自分の crossOriginIsolated・Worker 同士の受け渡し・Atomics.wait) を変える
 * - `reader-not-isolated` / `writer-not-isolated`: その Worker の `crossOriginIsolated` が false
 * - `no-sab`: 検査用の Worker に SharedArrayBuffer が無い (Chromium の data URL の Worker)
 * - `copy`: Worker 同士で SharedArrayBuffer が共有されず、中身の写しが届く
 * - `no-wait`: 読み手の Worker で `Atomics.wait` が使えない (呼ぶと投げる)
 * - `clone-error`: Worker 同士の `postMessage` が SharedArrayBuffer で DataCloneError を投げる
 * - `messageerror`: 書き手が SharedArrayBuffer を受け取れない (messageerror)
 * - `writer-fails-first`: 書き手の Worker が isolated でなく、読み手の Worker は領域を渡すが返事をしない
 *   (読み手の待ちの上限を待たずに、書き手の失敗だけで止まるか)
 * - `error`: 検査用の Worker が error を出す / `construct-error`: Worker を作れない / `silent`: 返事が来ない
 */
type ProbeMode =
  | 'ok'
  | 'reader-not-isolated'
  | 'writer-not-isolated'
  | 'no-sab'
  | 'copy'
  | 'no-wait'
  | 'clone-error'
  | 'messageerror'
  | 'writer-fails-first'
  | 'error'
  | 'construct-error'
  | 'silent';

/** 本物の検査用のソースを vm で動かす振る舞い */
const VM_PROBES = new Set<ProbeMode>([
  'ok',
  'reader-not-isolated',
  'writer-not-isolated',
  'no-sab',
  'copy',
  'no-wait',
  'clone-error',
  'messageerror',
  'writer-fails-first',
]);

interface RunnerOptions {
  /**
   * WebKit の形にする: 文書の `crossOriginIsolated` が false で、文書から Worker へ SharedArrayBuffer を
   * `postMessage` すると DataCloneError になる (#1050 の実測。Worker 同士なら渡せる)
   */
  webkit?: boolean;
  /** runner の文書に SharedArrayBuffer があるか */
  sharedArrayBuffer?: boolean;
  probe?: ProbeMode;
  /**
   * `blob:` の検査用の Worker が、返事の前に失敗する (macOS 27 の WebKit。#1574)。`error`: error が届く /
   * `construct-error`: Worker を作れない。data URL の Worker は `probe` のとおりに動く
   */
  blobWorkers?: 'error' | 'construct-error';
  /** runner の文書の origin (sandbox なら 'null') */
  origin?: string;
  topLevel?: boolean;
}

/** 親が読んで `init` で渡す Pyodide の本体 (中身は名前にする) */
function pyodideFiles(): Record<string, ArrayBuffer> {
  return Object.fromEntries(
    PYODIDE_FILE_NAMES.map((name) => [name, new TextEncoder().encode(`body of ${name}`).buffer as ArrayBuffer])
  );
}

function hasSharedArrayBuffer(value: unknown): boolean {
  if (value instanceof SharedArrayBuffer) return true;
  if (typeof value !== 'object' || value === null) return false;
  return Object.values(value).some((v) => v instanceof SharedArrayBuffer);
}

/** 偽の MessagePort。`inWorker` は Worker へ渡された (Worker の側で使われる) か */
class FakePort {
  other: FakePort | null = null;
  inWorker = false;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onmessageerror: ((e: unknown) => void) | null = null;
  received: unknown[] = [];
  /** 送ったときに所有権ごと渡したもの (送った順) */
  transferred: unknown[][] = [];
  constructor(private readonly env: { webkit: boolean; probe: ProbeMode }) {}
  postMessage(data: unknown, transfer: unknown[] = []): void {
    this.transferred.push(transfer);
    const sab = hasSharedArrayBuffer(data);
    if (sab && !this.inWorker && this.env.webkit) throw new Error('DataCloneError: The object can not be cloned.');
    if (sab && this.inWorker && this.env.probe === 'clone-error') throw new Error('DataCloneError');
    const target = this.other;
    if (!target) return;
    if (sab && this.inWorker && this.env.probe === 'messageerror') {
      target.onmessageerror?.({});
      return;
    }
    let delivered = data;
    if (data instanceof SharedArrayBuffer && this.env.probe === 'copy') {
      const copy = new SharedArrayBuffer(data.byteLength);
      new Uint8Array(copy).set(new Uint8Array(data));
      delivered = copy;
    }
    if (target.onmessage) target.onmessage({ data: delivered });
    else target.received.push(delivered);
  }
}

/** 検査用の Worker のソースを、Worker の中に見立てた vm の context で動かす。返り値は起動メッセージを渡す関数 */
function startProbe(mode: ProbeMode, scheme: string, reply: (data: unknown) => void): (data: { role: string }) => void {
  let deliver: (data: { role: string }) => void = () => {};
  deliver = (data) => {
    const isolated =
      // data URL の Worker は、親が isolated でも false になる (SharedArrayBuffer があるかは別。#1574 の実測)
      scheme === 'blob:' &&
      !(mode === 'reader-not-isolated' && data.role === 'reader') &&
      !((mode === 'writer-not-isolated' || mode === 'writer-fails-first') && data.role === 'writer');
    // 偽物の受け渡しは同期なので、読み手が待つ時間は短くしてよい (待つ前に書き手が書き終えている)
    const atomics = Object.create(Atomics, {
      wait: {
        value: (a: Int32Array, i: number, v: number, t: number) => {
          if (mode === 'no-wait') throw new TypeError('Atomics.wait cannot be called in this context');
          return Atomics.wait(a, i, v, Math.min(t, 5));
        },
      },
    });
    const scope = vm.createContext({
      crossOriginIsolated: isolated,
      SharedArrayBuffer: mode === 'no-sab' ? undefined : SharedArrayBuffer,
      Int32Array,
      Atomics: atomics,
      postMessage: mode === 'writer-fails-first' && data.role === 'reader' ? () => {} : reply,
    });
    vm.runInContext('globalThis.self = globalThis;', scope);
    vm.runInContext(PYTHON_ISOLATION_PROBE_SOURCE, scope);
    (scope as { onmessage?: (e: { data: unknown }) => void }).onmessage?.({ data });
  };
  return deliver;
}

/** stdin の書き手の Worker の本物のソースを vm で動かす。返り値は起動メッセージを渡す関数 */
function startStdinWriter(): (data: unknown) => void {
  const listeners = new Map<string, (e: unknown) => void>();
  const scope = vm.createContext({
    SharedArrayBuffer,
    Int32Array,
    Uint8Array,
    Atomics,
    TextEncoder,
    addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
  });
  vm.runInContext('globalThis.self = globalThis;', scope);
  vm.runInContext(STDIN_WRITER_WORKER_SOURCE, scope);
  return (data) => listeners.get('message')?.({ data });
}

/** 本物の読み手 (tcStdinRead) で、書かれた分を 1 回読む。待たせない (書かれていなければ null) */
function readOnce(sab: SharedArrayBuffer): string | null {
  if (Atomics.load(new Int32Array(sab, 0, 2), 0) !== 1) return null;
  const context = vm.createContext({ Int32Array, Uint8Array, Atomics });
  vm.runInContext(STDIN_CHANNEL_SOURCE, context);
  const read = vm.runInContext('tcStdinRead', context) as (b: SharedArrayBuffer) => Uint8Array;
  return new TextDecoder().decode(read(sab));
}

/** runner のスクリプトを偽の window で動かす */
function startRunner(opts: RunnerOptions = {}) {
  const env = { webkit: opts.webkit ?? false, probe: opts.probe ?? 'ok' };
  const script = buildPythonRunnerScript('9.8.7', 'WORKER');
  const toParent: Posted[] = [];
  /** Pyodide の Worker と stdin の書き手の Worker (検査用の Worker は probes) */
  const workers: { source: string; scheme: string; posted: Msg[]; crash(message: string): void }[] = [];
  const probes: { role?: string; scheme: string; terminated: boolean }[] = [];
  const urls = new ScriptUrls();
  /** runner の文書が取りに行った URL */
  const fetched: string[] = [];
  let parentListener: ((e: { source: unknown; origin: string; data: unknown }) => void) | null = null;
  const parentWindow = {
    postMessage: (message: Msg, target: string) => toParent.push({ message, target }),
  };

  class FakeWorker {
    posted: Msg[] = [];
    onerror: ((e: { preventDefault(): void; message: string }) => void) | null = null;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onmessageerror: ((e: unknown) => void) | null = null;
    terminated = false;
    private readonly probe: { role?: string; scheme: string; terminated: boolean } | null = null;
    /** この検査用の Worker の失敗のしかた (失敗しないなら null) */
    private readonly failure: 'error' | 'construct-error' | null = null;
    private readonly deliver: ((data: never) => void) | null = null;
    constructor(public url: string) {
      const source = urls.read(url);
      const scheme = new URL(url).protocol;
      if (source === PYTHON_ISOLATION_PROBE_SOURCE) {
        if (scheme === 'blob:' && opts.blobWorkers) this.failure = opts.blobWorkers;
        else if (env.probe === 'error' || env.probe === 'construct-error') this.failure = env.probe;
        if (this.failure === 'construct-error') throw new Error('blocked by CSP');
        this.probe = { scheme, terminated: false };
        probes.push(this.probe);
        if (!this.failure && VM_PROBES.has(env.probe)) {
          // 偽物なので返事は同期で返す (runner は postMessage の前に受け手を付けている)。止めた後の返事は捨てる
          this.deliver = startProbe(env.probe, scheme, (data) => {
            if (!this.terminated) this.onmessage?.({ data });
          });
        }
        return;
      }
      workers.push({
        source,
        scheme,
        posted: this.posted,
        crash: (message) => this.onerror?.({ preventDefault() {}, message }),
      });
      if (source === STDIN_WRITER_WORKER_SOURCE) this.deliver = startStdinWriter();
    }
    postMessage(m: Msg, transfer: FakePort[] = []) {
      if (env.webkit && hasSharedArrayBuffer(m)) throw new Error('DataCloneError: The object can not be cloned.');
      for (const port of transfer) port.inWorker = true;
      this.posted.push(m);
      if (this.probe) {
        this.probe.role = m.role as string;
        if (this.failure === 'error') {
          this.onerror?.({ preventDefault() {}, message: 'probe crashed' });
          return;
        }
      }
      this.deliver?.(m as never);
    }
    terminate() {
      this.terminated = true;
      if (this.probe) this.probe.terminated = true;
    }
  }

  const context = vm.createContext({
    crossOriginIsolated: !env.webkit,
    parent: parentWindow,
    addEventListener: (type: string, fn: typeof parentListener) => {
      if (type === 'message') parentListener = fn;
    },
    ...urls.globals,
    btoa,
    origin: opts.origin ?? 'null',
    location: { href: `${PARENT}/runner/python/?v=1` },
    Worker: FakeWorker,
    ArrayBuffer,
    fetch: (url: string) => {
      fetched.push(url);
      return Promise.resolve(new Response('from the network'));
    },
    MessageChannel: class {
      port1 = new FakePort(env);
      port2 = new FakePort(env);
      constructor() {
        this.port1.other = this.port2;
        this.port2.other = this.port1;
      }
    },
    SharedArrayBuffer: opts.sharedArrayBuffer === false ? undefined : SharedArrayBuffer,
    Int32Array,
    Uint8Array,
    Atomics,
    TextEncoder,
  });
  vm.runInContext(`globalThis.self = globalThis;${opts.topLevel ? ' globalThis.parent = globalThis;' : ''}`, context);
  vm.runInContext(script, context);

  const fromParent = (data: Msg, e: { source?: unknown; origin?: string } = {}) =>
    (parentListener as ((e: { source: unknown; origin: string; data: unknown }) => void) | null)?.({
      source: e.source ?? parentWindow,
      origin: e.origin ?? PARENT,
      data: { runnerId: RUNNER_ID, ...data },
    });
  /** 親の最初の要求 (runnerId を渡して Worker を起こす) */
  const bind = () => fromParent({ type: 'init', files: pyodideFiles() });
  /** Pyodide の Worker の側 (起動メッセージで受け取った port) */
  const pyodide = () => {
    const connect = workers.find((w) => w.source === 'WORKER')?.posted[0] as
      | { port: FakePort; stdinPort: FakePort }
      | undefined;
    if (!connect) throw new Error('the Pyodide worker has not started');
    return {
      connect: connect as unknown as Msg,
      /** runner から Pyodide の Worker へ届いたもの */
      received: () => connect.port.received as Msg[],
      /** runner が Pyodide の Worker へ送るときに、所有権ごと渡したもの */
      transferred: () => connect.port.other?.transferred ?? [],
      /** Pyodide の Worker から runner へ送る */
      send: (data: Msg) => connect.port.postMessage(data),
      /** run の stdin の領域を作って書き手へ渡す (Pyodide の Worker がすること) */
      handBuffer: (runId: number) => {
        const buffer = new SharedArrayBuffer(8 + 64);
        connect.stdinPort.postMessage({ type: 'buffer', runId, buffer });
        return buffer;
      },
    };
  };
  return {
    toParent,
    workers,
    probes,
    revoked: urls.revoked,
    fetched,
    fromParent,
    bind,
    pyodide,
    hasListener: () => parentListener !== null,
  };
}

/** Pyodide の Worker に届く init (親が渡した本体を持つ) */
const INIT = { type: 'init', files: expect.anything() };

describe('Python runner script', () => {
  it('says whether it is isolated to the origin it is served from, without a runner ID, and waits for the parent', () => {
    const r = startRunner();
    expect(r.toParent).toEqual([{ message: { type: 'runner-ready', crossOriginIsolated: true }, target: PARENT }]);
    expect(r.workers).toEqual([]);
  });

  it('checks isolation with a reader and a writer probe worker joined by a channel, then stops them (#1050)', () => {
    const r = startRunner();
    expect(r.probes.map((p) => p.role)).toEqual(['writer', 'reader']);
    expect(r.probes.every((p) => p.terminated)).toBe(true);
    expect(r.revoked).toHaveLength(2);
  });

  it('runs in the WebKit shape: the document is not isolated and cannot post a SharedArrayBuffer, but workers can share one (#1050)', () => {
    const r = startRunner({ webkit: true });
    expect(r.toParent.map((p) => p.message)).toEqual([{ type: 'runner-ready', crossOriginIsolated: true }]);
    r.bind();
    expect(r.workers.map((w) => w.source)).toEqual(['WORKER', STDIN_WRITER_WORKER_SOURCE]);
    const py = r.pyodide();
    expect(py.received()).toEqual([INIT]);

    // run → 親の入力の行 → 書き手が Worker 同士で共有した領域に書く。runner は SharedArrayBuffer に触れない
    r.fromParent({ type: 'run', runId: 1, code: 'input()', packages: [], outputBudgetChars: 10 });
    const sab = py.handBuffer(1);
    r.fromParent({ type: 'stdin', runId: 1, text: 'あ\n' });
    expect(readOnce(sab)).toBe('あ\n');

    // 入力を求められ、書き手に貯めが無いときだけ、親に入力を求める
    py.send({ type: 'stdin-request', runId: 1 });
    expect(r.toParent.at(-1)?.message).toEqual({ type: 'stdin-request', runId: 1, received: 1, runnerId: RUNNER_ID });
  });

  it('takes the runner ID from the first parent request, then starts the Pyodide worker and the stdin writer and connects them', () => {
    const r = startRunner();
    r.bind();
    expect(r.workers.map((w) => w.source)).toEqual(['WORKER', STDIN_WRITER_WORKER_SOURCE]);
    const py = r.pyodide();
    expect(py.connect).toMatchObject({
      type: 'connect',
      indexURL: `${PARENT}/runner/python/pyodide-9.8.7/`,
      stdinCapacity: STDIN_CAPACITY_BYTES,
      port: expect.any(FakePort),
      stdinPort: expect.any(FakePort),
    });
    expect(r.workers[1]?.posted[0]).toMatchObject({ type: 'connect', runner: expect.any(FakePort) });
    expect(py.received()).toEqual([INIT]);
  });

  it('does nothing outside an opaque-origin frame (no sandbox, or opened as a top-level page)', () => {
    for (const r of [startRunner({ origin: PARENT }), startRunner({ topLevel: true })]) {
      expect(r.hasListener()).toBe(false);
      expect(r.toParent).toEqual([]);
      expect(r.probes).toEqual([]);
    }
  });

  it('fails closed without SharedArrayBuffer: starts no probe or worker and reports that it is not isolated', () => {
    const r = startRunner({ sharedArrayBuffer: false });
    expect(r.toParent.map((p) => p.message)).toEqual([{ type: 'runner-ready', crossOriginIsolated: false }]);
    expect(r.probes).toEqual([]);
    r.bind();
    expect(r.workers).toEqual([]);
  });

  it.each<[ProbeMode, string]>([
    ['reader-not-isolated', 'the reader worker is not cross-origin isolated'],
    ['writer-not-isolated', 'the writer worker is not cross-origin isolated'],
    ['copy', 'the buffer reaches the other worker as a copy, not shared'],
    ['no-wait', 'Atomics.wait is not usable in the worker'],
    ['clone-error', 'a worker cannot post the buffer (DataCloneError)'],
    ['messageerror', 'the other worker cannot deserialize the buffer'],
    ['writer-fails-first', 'the writer fails while the reader has not answered'],
    ['error', 'a probe worker fails'],
    ['construct-error', 'a probe worker cannot be created'],
  ])('fails closed when %s (%s): reports that it is not isolated and ignores the parent', (probe) => {
    const r = startRunner({ probe });
    expect(r.toParent.map((p) => p.message)).toEqual([{ type: 'runner-ready', crossOriginIsolated: false }]);
    expect(r.probes.every((p) => p.terminated)).toBe(true);
    r.bind();
    expect(r.workers).toEqual([]);
  });

  it('starts no data URL worker where the blob: probe workers answer and share a buffer (#1574)', () => {
    const r = startRunner();
    r.bind();
    expect([...r.probes, ...r.workers].map((w) => w.scheme)).toEqual(['blob:', 'blob:', 'blob:', 'blob:']);
  });

  it.each(['error', 'construct-error'] as const)(
    'runs every worker from a data URL when the blob: probe workers fail before they answer (%s, #1574)',
    (blobWorkers) => {
      const r = startRunner({ webkit: true, blobWorkers });
      expect(r.toParent.map((p) => p.message)).toEqual([{ type: 'runner-ready', crossOriginIsolated: true }]);
      expect(r.probes.filter((p) => p.scheme === 'data:').map((p) => p.role)).toEqual(['writer', 'reader']);
      expect(r.probes.every((p) => p.terminated)).toBe(true);
      r.bind();
      expect(r.workers.map((w) => [w.scheme, w.source])).toEqual([
        ['data:', 'WORKER'],
        ['data:', STDIN_WRITER_WORKER_SOURCE],
      ]);

      // stdin も data URL の Worker 同士で届く
      r.fromParent({ type: 'run', runId: 1, code: 'input()', packages: [], outputBudgetChars: 10 });
      const sab = r.pyodide().handBuffer(1);
      r.fromParent({ type: 'stdin', runId: 1, text: 'あ\n' });
      expect(readOnce(sab)).toBe('あ\n');
    }
  );

  it.each<ProbeMode>(['reader-not-isolated', 'writer-not-isolated', 'copy', 'no-wait', 'clone-error', 'messageerror'])(
    'does not retry with data URLs when a blob: probe worker answered that it cannot share a buffer (%s, #1574)',
    (probe) => {
      const r = startRunner({ probe });
      expect(r.toParent.map((p) => p.message)).toEqual([{ type: 'runner-ready', crossOriginIsolated: false }]);
      expect(new Set(r.probes.map((p) => p.scheme))).toEqual(new Set(['blob:']));
    }
  );

  it.each<ProbeMode>(['no-sab', 'copy', 'no-wait', 'clone-error', 'messageerror', 'error', 'construct-error'])(
    'fails closed when blob: workers do not start and data URL workers cannot share a buffer either (%s, #1574)',
    (probe) => {
      const r = startRunner({ blobWorkers: 'error', probe });
      expect(r.toParent.map((p) => p.message)).toEqual([{ type: 'runner-ready', crossOriginIsolated: false }]);
      expect(r.probes.every((p) => p.terminated)).toBe(true);
      r.bind();
      expect(r.workers).toEqual([]);
    }
  );

  it('sends no ready reply and ignores the parent while the probe workers do not answer', () => {
    const r = startRunner({ probe: 'silent' });
    expect(r.toParent).toEqual([]);
    r.bind();
    expect(r.workers).toEqual([]);
  });

  it('lets the reader wait for the writer no longer than the probe limit, below the parent ready timeout', () => {
    expect(ISOLATION_PROBE_WAIT_MS).toBeLessThan(RUNNER_READY_TIMEOUT_MS);
    const r = startRunner();
    expect(r.probes).toHaveLength(2);
    expect(buildPythonRunnerScript('9.8.7', 'WORKER')).toContain(`var PROBE_WAIT_MS = ${ISOLATION_PROBE_WAIT_MS};`);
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
    expect(r.pyodide().received()).toEqual([INIT]);
  });

  it('starts a run without handing the worker any stdin buffer and rejects a malformed run', () => {
    const r = startRunner();
    r.bind();
    r.fromParent({ type: 'run', runId: 1, code: 1, packages: [], outputBudgetChars: 10 });
    r.fromParent({ type: 'run', runId: 1, code: 'x', packages: [1], outputBudgetChars: 10 });
    r.fromParent({ type: 'run', runId: 1, code: 'x', packages: [], outputBudgetChars: 0 });
    const py = r.pyodide();
    expect(py.received()).toEqual([INIT]);
    r.fromParent({ type: 'run', runId: 1, code: 'print(1)', packages: ['numpy'], outputBudgetChars: 10 });
    expect(py.received().at(-1)).toEqual({
      type: 'run',
      runId: 1,
      code: 'print(1)',
      packages: ['numpy'],
      outputBudgetChars: 10,
    });
  });

  it('passes the Pyodide files from the parent on to the worker by transferring them and reads nothing itself (#1499)', () => {
    const r = startRunner();
    const files = pyodideFiles();
    r.fromParent({ type: 'init', files });
    expect(r.pyodide().received()).toEqual([{ type: 'init', files }]);
    expect(r.pyodide().transferred()).toEqual([Object.values(files)]);
    expect(r.fetched).toEqual([]);
  });

  it.each<[string, () => unknown]>([
    ['one is missing', () => ({ ...pyodideFiles(), 'pyodide.asm.wasm': undefined })],
    ['one is not a buffer', () => ({ ...pyodideFiles(), 'pyodide.asm.wasm': 'https://evil.example/x.wasm' })],
    ['there are none', () => undefined],
  ])('reports an init-error instead of starting the worker on incomplete Pyodide files when %s', (_, files) => {
    const r = startRunner();
    r.fromParent({ type: 'init', files: files() });
    expect(r.toParent.at(-1)?.message).toEqual({
      type: 'init-error',
      error: expect.stringMatching(/^The runner did not receive pyodide\.(js|asm\.wasm)$/),
      runnerId: RUNNER_ID,
    });
    expect(r.pyodide().received()).toEqual([]);
  });

  it('relays worker messages to the parent origin with the runner ID', () => {
    const r = startRunner();
    r.bind();
    r.pyodide().send({ type: 'stdout', runId: 1, text: 'hi' });
    expect(r.toParent.at(-1)).toEqual({
      message: { type: 'stdout', runId: 1, text: 'hi', runnerId: RUNNER_ID },
      target: PARENT,
    });
  });

  it('lets the stdin writer hand buffered input to the waiting worker and asks the parent only when it has none', () => {
    const r = startRunner();
    r.bind();
    const py = r.pyodide();
    r.fromParent({ type: 'run', runId: 1, code: 'input()', packages: [], outputBudgetChars: 10 });
    const sab = py.handBuffer(1);
    r.fromParent({ type: 'stdin', runId: 1, text: 'one\n' });
    r.fromParent({ type: 'stdin', runId: 1, text: 'two\n' });
    expect(readOnce(sab)).toBe('one\n');

    // 2 行目は書き手の貯めにあるので、親には入力を求めない
    const before = r.toParent.length;
    py.send({ type: 'stdin-request', runId: 1 });
    expect(readOnce(sab)).toBe('two\n');
    expect(r.toParent.length).toBe(before);

    py.send({ type: 'stdin-request', runId: 1 });
    expect(r.toParent.slice(before).map((p) => p.message)).toEqual([
      { type: 'stdin-request', runId: 1, received: 2, runnerId: RUNNER_ID },
    ]);
  });

  it('writes EOF as an empty chunk once the parent closes stdin, and ignores stdin and requests of another run', () => {
    const r = startRunner();
    r.bind();
    const py = r.pyodide();
    r.fromParent({ type: 'run', runId: 2, code: 'input()', packages: [], outputBudgetChars: 10 });
    const sab = py.handBuffer(2);
    r.fromParent({ type: 'stdin', runId: 1, text: 'old\n' });
    expect(readOnce(sab)).toBeNull();
    const before = r.toParent.length;
    py.send({ type: 'stdin-request', runId: 1 });
    expect(r.toParent.length).toBe(before);
    r.fromParent({ type: 'stdin-eof', runId: 2 });
    expect(readOnce(sab)).toBe('');
  });

  it('reports a crash of either worker as fatal with the runner ID', () => {
    const r = startRunner();
    r.bind();
    const [pyodide, writer] = r.workers;
    pyodide?.crash('out of memory');
    writer?.crash('boom');
    expect(r.toParent.slice(-2).map((p) => p.message)).toEqual([
      { type: 'fatal', message: 'The Python runner crashed: out of memory', runnerId: RUNNER_ID },
      { type: 'fatal', message: 'The Python stdin channel crashed: boom', runnerId: RUNNER_ID },
    ]);
  });
});
