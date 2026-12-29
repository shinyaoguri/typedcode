/**
 * Python の runner の Worker のソース (文字列定数) を node の vm で評価して確かめる (#719)。
 *
 * vm のコンテキストを Worker のグローバル (self) に見立て、`importScripts` が偽の `loadPyodide` を
 * 定義する。Pyodide の本体は、親が読んで `init` で渡すもの (#1499) を偽物で渡す。偽の Pyodide は `runPythonAsync` に渡されたコードを、テストが用意した関数に置き換えて
 * 走らせる (stdout / stderr / stdin の書き手と読み手は本物の Worker のものを使う)。
 */

import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { ScriptUrls } from '../../sandbox/__tests__/scriptUrls.js';
import { PYODIDE_FILE_NAMES } from '../pyodideLibrary.js';
import { MAX_RUNNER_TEXT_CHARS, OUTPUT_CHUNK_CHARS } from '../pythonRunnerProtocol.js';
import { PYTHON_RUNNER_WORKER_SOURCE } from '../pythonRunnerWorkerSource.js';

type Msg = Record<string, unknown> & { type: string };

interface FakePy {
  write(stream: 'stdout' | 'stderr', text: string): void;
  read(): string;
}

/** 偽の Pyodide。`programs[code]` が利用者のコードの代わりに走る */
function fakePyodide(programs: Record<string, (py: FakePy) => unknown | Promise<unknown>>) {
  let stdout: { write(b: Uint8Array): number } | null = null;
  let stderr: { write(b: Uint8Array): number } | null = null;
  let stdin: { read(b: Uint8Array): number } | null = null;
  const api: FakePy = {
    write: (stream, text) => {
      (stream === 'stdout' ? stdout : stderr)?.write(new TextEncoder().encode(text));
    },
    read: () => {
      const bytes: number[] = [];
      const buf = new Uint8Array(4);
      for (;;) {
        const n = stdin?.read(buf) ?? 0;
        if (n === 0) break;
        bytes.push(...buf.subarray(0, n));
        if (buf[n - 1] === 10) break;
      }
      return new TextDecoder().decode(new Uint8Array(bytes));
    },
  };
  return {
    setStdout: (o: { write(b: Uint8Array): number }) => {
      stdout = o;
    },
    setStderr: (o: { write(b: Uint8Array): number }) => {
      stderr = o;
    },
    setStdin: (o: { read(b: Uint8Array): number }) => {
      stdin = o;
    },
    loadPackage: async () => {},
    runPython: () => undefined,
    runPythonAsync: async (code: string) => {
      const program = programs[code];
      if (!program) throw new Error(`no program for ${code}`);
      return program(api);
    },
  };
}

const INDEX_URL = 'https://app.example/runner/python/pyodide-9.8.7/';

/** 親が読んで渡す Pyodide の本体 (中身は名前にする) */
function pyodideFiles(): Record<string, ArrayBuffer> {
  return Object.fromEntries(
    PYODIDE_FILE_NAMES.map((name) => [name, new TextEncoder().encode(`body of ${name}`).buffer as ArrayBuffer])
  );
}

type FetchInput = string | URL | { url: string };
type FetchLike = (input: FetchInput) => Promise<Response>;

function startWorker(options: {
  programs?: Record<string, (py: FakePy) => unknown | Promise<unknown>>;
  importFails?: boolean;
  /** Worker を起こした URL の種類 (`location.protocol`) */
  protocol?: 'blob:' | 'data:';
  /** 偽の `loadPyodide` の中身 (Worker の `fetch` を渡す)。既定は何も読まずに終わる */
  loading?: (fetch: FetchLike) => Promise<void>;
  /** Worker の元の fetch が拒否する理由 (既定は成功する) */
  fetchFailure?: unknown;
}) {
  const listeners = new Map<string, (e: unknown) => void>();
  /** importScripts に渡された URL と、その中身 */
  const imported: { url: string; source: string }[] = [];
  const urls = new ScriptUrls();
  /** Worker の元の fetch (差し替えられずに外へ出た要求) */
  const outside: string[] = [];
  const nativeFetch: FetchLike = async (input) => {
    outside.push(String(input));
    if ('fetchFailure' in options) throw options.fetchFailure;
    return new Response('from the network');
  };
  const context = vm.createContext({
    setTimeout,
    clearTimeout,
    performance,
    TextDecoder,
    TextEncoder,
    SharedArrayBuffer,
    Int32Array,
    Uint8Array,
    Atomics,
    addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
    Response,
    ...urls.globals,
    btoa,
    location: { protocol: options.protocol ?? 'blob:' },
    fetch: nativeFetch,
    importScripts: (url: string) => {
      imported.push({ url, source: urls.read(url) });
      if (options.importFails) throw new Error(`The script at '${url}' failed to load.`);
      (context as { loadPyodide?: unknown }).loadPyodide = async () => {
        await options.loading?.((input) => (context as unknown as { fetch: FetchLike }).fetch(input));
        return fakePyodide(options.programs ?? {});
      };
    },
  });
  vm.runInContext('globalThis.self = globalThis;', context);
  vm.runInContext(PYTHON_RUNNER_WORKER_SOURCE, context);
  /** 利用者の Python が使う fetch (Pyodide を読み込む間の差し替えの前) */
  const pythonFetch = (context as unknown as { fetch: FetchLike }).fetch;

  const messages: Msg[] = [];
  const waiters: { type: string; resolve: (m: Msg) => void }[] = [];
  const port = {
    onmessage: null as ((e: { data: unknown }) => void) | null,
    postMessage(m: Msg) {
      messages.push(m);
      for (const w of waiters.splice(0)) {
        if (w.type === m.type) w.resolve(m);
        else waiters.push(w);
      }
    },
  };
  // stdin の書き手の Worker への port (Worker は run ごとに作った領域をここへ渡す)
  const toWriter: Msg[] = [];
  const stdinPort = { postMessage: (m: Msg) => toWriter.push(m) };
  listeners.get('message')?.({
    data: { type: 'connect', port, stdinPort, indexURL: INDEX_URL, stdinCapacity: 64 },
  });
  const request = (data: Record<string, unknown>) => port.onmessage?.({ data });
  /** Pyodide の本体を渡して初期化させる */
  const init = () => request({ type: 'init', files: pyodideFiles() });
  const next = (type: string) =>
    new Promise<Msg>((resolve) => {
      const found = messages.find((m) => m.type === type);
      if (found) resolve(found);
      else waiters.push({ type, resolve });
    });
  const text = (stream: string) =>
    messages
      .filter((m) => m.type === stream)
      .map((m) => m.text as string)
      .join('');
  return {
    context: context as { fetch: FetchLike },
    messages,
    toWriter,
    imported,
    revoked: urls.revoked,
    outside,
    pythonFetch,
    request,
    init,
    next,
    text,
    hasListener: () => listeners.has('message'),
  };
}

async function ready(programs: Record<string, (py: FakePy) => unknown | Promise<unknown>>) {
  const w = startWorker({ programs });
  w.init();
  await w.next('ready');
  return w;
}

/** run を始め、Worker が書き手へ渡した stdin の領域を返す */
function run(w: ReturnType<typeof startWorker>, code: string, extra: Record<string, unknown> = {}) {
  const runId = (extra.runId as number | undefined) ?? 1;
  w.request({ type: 'run', runId, code, packages: [], outputBudgetChars: 1_000_000, ...extra });
  const handed = w.toWriter.filter((m) => m.type === 'buffer' && m.runId === runId).at(-1);
  return handed?.buffer as SharedArrayBuffer;
}

describe('Python runner worker', () => {
  it('imports the Pyodide scripts only from blob URLs of the files it was handed, in order, and revokes them (#1499)', async () => {
    const w = await ready({});
    expect(w.imported.map((i) => i.source)).toEqual(['body of pyodide.js', 'body of pyodide.asm.js']);
    expect(w.imported.every((i) => i.url.startsWith('blob:'))).toBe(true);
    expect(w.revoked).toEqual(w.imported.map((i) => i.url));
  });

  it('imports the Pyodide scripts, non-ASCII included, from data URLs when it was itself started from one (#1574)', async () => {
    const w = startWorker({ protocol: 'data:' });
    const files = pyodideFiles();
    files['pyodide.asm.js'] = new TextEncoder().encode('/* 日本語 */').buffer as ArrayBuffer;
    w.request({ type: 'init', files });
    await w.next('ready');
    expect(w.imported.map((i) => i.source)).toEqual(['body of pyodide.js', '/* 日本語 */']);
    expect(w.imported.every((i) => i.url.startsWith('data:'))).toBe(true);
  });

  it('keeps the body of a data URL script out of load errors and tracebacks (#1574)', async () => {
    const broken = startWorker({ protocol: 'data:', importFails: true });
    broken.init();
    expect((await broken.next('init-error')).error).toBe("The script at 'runner.js' failed to load.");

    const w = startWorker({
      protocol: 'data:',
      programs: {
        bad: () => {
          throw new Error(`File "${w.imported[1]?.url}", line 10, in call\nJsException: boom`);
        },
      },
    });
    w.init();
    await w.next('ready');
    run(w, 'bad');
    expect((await w.next('done')).error).toBe('File "runner.js", line 10, in call\nJsException: boom');
  });

  it('reports the interpreter stage, the finished stage and ready once it has the files', async () => {
    const w = await ready({});
    expect(w.messages.map((m) => [m.type, m.stage])).toEqual([
      ['progress', 'compiler'],
      ['progress', 'ready'],
      ['ready', undefined],
    ]);
  });

  it('answers every request for its own files while Pyodide loads without going to its own origin (#1499)', async () => {
    const seen: [string, string | null, string][] = [];
    const w = startWorker({
      loading: async (fetch) => {
        // Pyodide は文字列と URL の両方で読む。同じファイルを 2 回読んでも答える
        for (const input of [
          `${INDEX_URL}pyodide-lock.json`,
          new URL(`${INDEX_URL}python_stdlib.zip`),
          { url: `${INDEX_URL}pyodide.asm.wasm` },
          `${INDEX_URL}pyodide.asm.wasm`,
        ]) {
          const response = await fetch(input);
          seen.push([typeof input, response.headers.get('Content-Type'), await response.text()]);
        }
      },
    });
    w.init();
    await w.next('ready');
    expect(seen).toEqual([
      ['string', 'application/json; charset=utf-8', 'body of pyodide-lock.json'],
      ['object', 'application/zip', 'body of python_stdlib.zip'],
      ['object', 'application/wasm', 'body of pyodide.asm.wasm'],
      ['string', 'application/wasm', 'body of pyodide.asm.wasm'],
    ]);
    expect(w.outside).toEqual([]);
  });

  it('passes a request for any other URL to the original fetch while Pyodide loads', async () => {
    const others = ['https://cdn.example/numpy.whl', `${INDEX_URL}other.txt`, `${INDEX_URL}pyodide-lock.json?x`];
    const w = startWorker({
      loading: async (fetch) => {
        for (const url of others) expect(await (await fetch(url)).text()).toBe('from the network');
      },
    });
    w.init();
    await w.next('ready');
    expect(w.outside).toEqual(others);
  });

  it.each([
    ['loads', async () => {}, 'ready'],
    ['fails to load', async () => Promise.reject(new Error('bad wasm')), 'init-error'],
  ])('puts the original fetch back and lets go of the files once Pyodide %s', async (_, outcome, message) => {
    let replaced: FetchLike | undefined;
    const w: ReturnType<typeof startWorker> = startWorker({
      loading: async () => {
        replaced = w.context.fetch;
        await outcome();
      },
    });
    w.init();
    await w.next(message);
    expect(replaced).not.toBe(w.pythonFetch);
    expect(w.context.fetch).toBe(w.pythonFetch);
    // 差し替えた関数を持ち続けた相手にも、渡した中身は返さない
    await replaced?.(`${INDEX_URL}pyodide.asm.wasm`);
    expect(w.outside).toEqual([`${INDEX_URL}pyodide.asm.wasm`]);
  });

  it('handles a second init after the first, so that the original fetch is back at the end', async () => {
    let loadings = 0;
    const w = startWorker({
      loading: async (fetch) => {
        loadings++;
        await fetch(`${INDEX_URL}pyodide-lock.json`);
      },
    });
    w.init();
    w.init();
    await expect.poll(() => w.messages.filter((m) => m.type === 'ready').length).toBe(2);
    expect(loadings).toBe(2);
    expect(w.context.fetch).toBe(w.pythonFetch);
    expect(w.outside).toEqual([]);
  });

  it('gives a stack to a fetch error that has none, as in WebKit, and rejects with the same error (#1583)', async () => {
    const error = new TypeError('Load failed');
    Reflect.deleteProperty(error, 'stack');
    const w = startWorker({ fetchFailure: error });
    await expect(w.pythonFetch('https://example.com/')).rejects.toBe(error);
    expect(error.stack).toBe('TypeError: Load failed');
  });

  it.each([
    ['an error that has a stack', Object.assign(new TypeError('Failed to fetch'), { stack: 'original stack' })],
    ['a reason that is not an object', 'aborted'],
  ])('rejects with %s as it is', async (_name, reason) => {
    const w = startWorker({ fetchFailure: reason });
    await expect(w.pythonFetch('https://example.com/')).rejects.toBe(reason);
    if (typeof reason === 'object') expect(reason.stack).toBe('original stack');
  });

  it('passes a successful response through', async () => {
    const w = startWorker({});
    expect(await (await w.pythonFetch('https://example.com/')).text()).toBe('from the network');
    expect(w.outside).toEqual(['https://example.com/']);
  });

  it('reports init-error when Pyodide cannot be loaded', async () => {
    const w = startWorker({ importFails: true });
    w.init();
    expect(await w.next('init-error')).toMatchObject({ error: "The script at 'blob:null/0' failed to load." });
  });

  it('keeps the port and other state out of the global scope that Python sees as js', async () => {
    const w = await ready({});
    expect(vm.runInContext('typeof port + typeof send + typeof py', w.context as vm.Context)).toBe(
      'undefinedundefinedundefined'
    );
  });

  it('streams stdout and stderr of a run and ends with done and the value of the last expression', async () => {
    const w = await ready({
      main: (py) => {
        py.write('stdout', 'こんにちは\n');
        py.write('stderr', 'warn\n');
        return 42;
      },
    });
    run(w, 'main');
    expect(await w.next('done')).toEqual({ type: 'done', runId: 1, success: true, result: '42' });
    expect([w.text('stdout'), w.text('stderr')]).toEqual(['こんにちは\n', 'warn\n']);
    expect(w.messages.map((m) => m.type).indexOf('started')).toBeGreaterThan(-1);
  });

  it('sends a large output in chunks no longer than the chunk size', async () => {
    const big = 'x'.repeat(OUTPUT_CHUNK_CHARS * 2 + 10);
    const w = await ready({ main: (py) => py.write('stdout', big) });
    run(w, 'main');
    await w.next('done');
    const chunks = w.messages.filter((m) => m.type === 'stdout').map((m) => (m.text as string).length);
    expect(Math.max(...chunks)).toBeLessThanOrEqual(OUTPUT_CHUNK_CHARS);
    expect(w.text('stdout')).toBe(big);
  });

  it('stops sending output one character past the budget', async () => {
    const w = await ready({
      main: (py) => {
        py.write('stdout', '0123456789');
        py.write('stdout', 'more');
      },
    });
    run(w, 'main', { outputBudgetChars: 5 });
    await w.next('done');
    expect(w.text('stdout')).toBe('012345');
  });

  it('creates a fresh stdin buffer for each run and hands it to the stdin writer worker (#1050)', async () => {
    const w = await ready({ main: () => null });
    const first = run(w, 'main', { runId: 1 });
    await w.next('done');
    const second = run(w, 'main', { runId: 2 });
    expect(w.toWriter).toEqual([
      { type: 'buffer', runId: 1, buffer: expect.any(SharedArrayBuffer) },
      { type: 'buffer', runId: 2, buffer: expect.any(SharedArrayBuffer) },
    ]);
    expect(first.byteLength).toBe(8 + 64);
    expect(second).not.toBe(first);
  });

  it('ignores a connect message without the stdin port or capacity', () => {
    const listeners = new Map<string, (e: unknown) => void>();
    const context = vm.createContext({
      setTimeout,
      performance,
      addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
      removeEventListener: (type: string) => listeners.delete(type),
    });
    vm.runInContext('globalThis.self = globalThis;', context);
    vm.runInContext(PYTHON_RUNNER_WORKER_SOURCE, context);
    const port = { postMessage() {}, onmessage: null };
    listeners.get('message')?.({ data: { type: 'connect', port, indexURL: 'x', stdinCapacity: 64 } });
    listeners.get('message')?.({ data: { type: 'connect', port, stdinPort: port, indexURL: 'x', stdinCapacity: 0 } });
    expect(port.onmessage).toBeNull();
    expect(listeners.has('message')).toBe(true);
  });

  it('reads the line the stdin writer wrote to the shared stdin buffer', async () => {
    // 領域を受け取れたのを確かめてから読ませる (受け取れないまま読むと Atomics.wait でテストの thread ごと止まる)
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const w = await ready({
      main: async (py) => {
        py.write('stdout', 'name: ');
        await gate;
        return py.read();
      },
    });
    // 書き手を真似る: 入力を求められる前に 1 行を書いておく (Worker は待たずに読む)
    const stdinBuffer = run(w, 'main');
    expect(stdinBuffer).toBeInstanceOf(SharedArrayBuffer);
    const state = new Int32Array(stdinBuffer, 0, 2);
    new Uint8Array(stdinBuffer, 8).set(new TextEncoder().encode('Taro\n'));
    Atomics.store(state, 1, 5);
    Atomics.store(state, 0, 1);
    release();
    expect(await w.next('done')).toMatchObject({ success: true, result: 'Taro\n' });
    expect(w.text('stdout')).toBe('name: ');
  });

  it('truncates a very long error or result to the message limit', async () => {
    const w = await ready({
      main: () => {
        throw new Error('e'.repeat(MAX_RUNNER_TEXT_CHARS + 100));
      },
    });
    run(w, 'main');
    const done = await w.next('done');
    expect(done.success).toBe(false);
    expect((done.error as string).length).toBe(MAX_RUNNER_TEXT_CHARS);
    expect(done.error as string).toMatch(/\(truncated\)$/);
  });
});
