/**
 * Python の runner のスクリプト (runner のページが読む classic script。#719 / #897 / #1050)。CSP と、スクリプトの振る舞い
 * (opaque origin の iframe の中でだけ動く・受け取りの検査・runnerId の受け取り・検査用の Worker による判定と fail closed・
 * 中継・stdin の受け渡し) を確かめる。スクリプトは node の vm で評価し、window・Worker・MessageChannel を偽物にする。
 * Pyodide の本体を読む `fetch` も偽物で、返事はテストが決める。検査用の Worker と stdin の書き手の Worker は、本物のソースを別の vm で動かす (Pyodide の Worker だけは偽物)。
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
  it('declares a CSP without eval or inline script that loads scripts only from itself and connects only to itself, the Pyodide package CDN and PyPI (#1414)', () => {
    const csp = directives(PYTHON_RUNNER_CSP);
    expect(csp.get('default-src')).toEqual(["'none'"]);
    expect(csp.get('script-src')).toEqual(["'self'", "'wasm-unsafe-eval'", 'blob:']);
    expect(csp.get('worker-src')).toEqual(['blob:']);
    expect(csp.get('connect-src')).toEqual([
      "'self'",
      PYODIDE_CDN_URL,
      'https://pypi.org',
      'https://files.pythonhosted.org',
    ]);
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
  /** runner の文書の origin (sandbox なら 'null') */
  origin?: string;
  topLevel?: boolean;
  /** Pyodide の本体の 1 ファイルへの返事 (既定は、名前を中身にした 200) */
  respond?: (name: string) => Promise<Response>;
}

/** runner のページの下の Pyodide の本体の場所 (版は startRunner が渡すもの) */
const INDEX_URL = `${PARENT}/runner/python/pyodide-9.8.7/`;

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
function startProbe(mode: ProbeMode, reply: (data: unknown) => void): (data: { role: string }) => void {
  let deliver: (data: { role: string }) => void = () => {};
  deliver = (data) => {
    const isolated =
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
      SharedArrayBuffer,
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
  const workers: { source: string; posted: Msg[]; crash(message: string): void }[] = [];
  const probes: { role?: string; terminated: boolean }[] = [];
  const revoked: string[] = [];
  /** runner の文書が取りに行った URL と、そのときまでに親へ送った最後のメッセージ */
  const fetched: { url: string; after: Msg | undefined }[] = [];
  const respond = opts.respond ?? (async (name: string) => new Response(`body of ${name}`));
  let parentListener: ((e: { source: unknown; origin: string; data: unknown }) => void) | null = null;
  const parentWindow = {
    postMessage: (message: Msg, target: string) => toParent.push({ message, target }),
  };
  const blobs = new Map<string, string>();

  class FakeWorker {
    posted: Msg[] = [];
    onerror: ((e: { preventDefault(): void; message: string }) => void) | null = null;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onmessageerror: ((e: unknown) => void) | null = null;
    terminated = false;
    private readonly probe: { role?: string; terminated: boolean } | null = null;
    private readonly deliver: ((data: never) => void) | null = null;
    constructor(public url: string) {
      const source = blobs.get(url) as string;
      if (source === PYTHON_ISOLATION_PROBE_SOURCE) {
        if (env.probe === 'construct-error') throw new Error('blocked by CSP');
        this.probe = { terminated: false };
        probes.push(this.probe);
        if (VM_PROBES.has(env.probe)) {
          // 偽物なので返事は同期で返す (runner は postMessage の前に受け手を付けている)。止めた後の返事は捨てる
          this.deliver = startProbe(env.probe, (data) => {
            if (!this.terminated) this.onmessage?.({ data });
          });
        }
        return;
      }
      workers.push({
        source,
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
        if (env.probe === 'error') {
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
      static override revokeObjectURL(url: string): void {
        revoked.push(url);
      }
    },
    origin: opts.origin ?? 'null',
    location: { href: `${PARENT}/runner/python/?v=1` },
    Worker: FakeWorker,
    fetch: (url: string) => {
      fetched.push({ url, after: toParent.at(-1)?.message });
      return respond(url.replace(INDEX_URL, ''));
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
  const bind = () => fromParent({ type: 'init' });
  /** Pyodide の本体を読み終えて、`count` 回目の init が Worker に届くまで待つ */
  const loaded = (count = 1) =>
    expect
      .poll(
        () =>
          pyodide()
            .received()
            .filter((m) => m.type === 'init').length
      )
      .toBe(count);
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
    revoked,
    fetched,
    fromParent,
    bind,
    loaded,
    pyodide,
    hasListener: () => parentListener !== null,
  };
}

/** Pyodide の Worker に届く init (読み終えた本体を持つ) */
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

  it('runs in the WebKit shape: the document is not isolated and cannot post a SharedArrayBuffer, but workers can share one (#1050)', async () => {
    const r = startRunner({ webkit: true });
    expect(r.toParent.map((p) => p.message)).toEqual([{ type: 'runner-ready', crossOriginIsolated: true }]);
    r.bind();
    expect(r.workers.map((w) => w.source)).toEqual(['WORKER', STDIN_WRITER_WORKER_SOURCE]);
    const py = r.pyodide();
    await r.loaded();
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

  it('takes the runner ID from the first parent request, then starts the Pyodide worker and the stdin writer and connects them', async () => {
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
    await r.loaded();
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

  it('accepts a request only from the parent window, from the parent origin and, once bound, for this runner', async () => {
    const r = startRunner();
    r.fromParent({ type: 'init' }, { source: {} });
    r.fromParent({ type: 'init' }, { origin: 'https://evil.example' });
    r.fromParent({ type: 'init', runnerId: '' });
    expect(r.workers).toEqual([]);
    r.bind();
    r.fromParent({ type: 'init', runnerId: 'runner-2' });
    r.fromParent({ type: 'eval', code: '1' });
    await r.loaded();
    expect(r.pyodide().received()).toEqual([INIT]);
  });

  it('starts a run without handing the worker any stdin buffer and rejects a malformed run', async () => {
    const r = startRunner();
    r.bind();
    r.fromParent({ type: 'run', runId: 1, code: 1, packages: [], outputBudgetChars: 10 });
    r.fromParent({ type: 'run', runId: 1, code: 'x', packages: [1], outputBudgetChars: 10 });
    r.fromParent({ type: 'run', runId: 1, code: 'x', packages: [], outputBudgetChars: 0 });
    const py = r.pyodide();
    await r.loaded();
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

  it('reads nothing of Pyodide until the first init, then says it is loading before it asks for the files (#1499)', async () => {
    const r = startRunner();
    expect(r.fetched).toEqual([]);
    r.bind();
    expect(r.fetched.map((f) => f.url)).toEqual(PYODIDE_FILE_NAMES.map((name) => INDEX_URL + name));
    expect(r.fetched[0]?.after).toMatchObject({ type: 'progress', stage: 'sdk', runnerId: RUNNER_ID });
    await r.loaded();
  });

  it('hands every Pyodide file to the worker by transferring its buffer (#1499)', async () => {
    const r = startRunner();
    r.bind();
    await r.loaded();
    const files = r.pyodide().received()[0]?.files as Record<string, ArrayBuffer>;
    const bodies = Object.entries(files).map(([name, body]) => [name, new TextDecoder().decode(body)]);
    expect(bodies).toEqual(PYODIDE_FILE_NAMES.map((name) => [name, `body of ${name}`]));
    expect(r.pyodide().transferred()).toEqual([Object.values(files)]);
  });

  it.each<[string, () => Promise<Response>, string]>([
    ['is missing', async () => new Response('', { status: 404 }), 'HTTP 404'],
    [
      'cannot be fetched',
      () => Promise.reject(new TypeError('A network error occurred.')),
      'A network error occurred.',
    ],
  ])(
    'reports one init-error with the name and the reason when a Pyodide file %s, and does not start the worker on it',
    async (_, fail, reason) => {
      const r = startRunner({
        respond: (name) => (name === 'pyodide.asm.wasm' ? fail() : Promise.resolve(new Response(name))),
      });
      r.bind();
      const errors = () => r.toParent.map((p) => p.message).filter((m) => m.type === 'init-error');
      await expect
        .poll(errors)
        .toEqual([{ type: 'init-error', error: `Failed to load pyodide.asm.wasm: ${reason}`, runnerId: RUNNER_ID }]);
      expect(r.pyodide().received()).toEqual([]);
    }
  );

  it('reads the files again for a second init', async () => {
    const r = startRunner();
    r.bind();
    r.bind();
    await r.loaded(2);
    expect(r.workers).toHaveLength(2);
    expect(r.fetched).toHaveLength(PYODIDE_FILE_NAMES.length * 2);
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
