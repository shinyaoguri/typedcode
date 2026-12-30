/**
 * CExecutor の @wasmer/sdk 0.19 API への載せ替え (#364) を、SDK を偽物に差し替えて確かめる。
 * 実際の clang / wasm の実行はブラウザでしか動かないので、ここでは CExecutor が SDK を
 * どう呼び、結果をどう ExecutionResult / callbacks に写すかだけを見る。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WritableBytes } from '@wasmer/sdk';
import { checkInputFiles } from '../../files/executionFiles.js';
import type {
  ExecutionCallbacks,
  InitializationProgress,
  InteractiveStdin,
} from '../../interfaces/ILanguageExecutor.js';
import { CLANG_BUNDLE_SIZE } from '../../../origins.js';
import { ClangFetchError } from '../errors.js';
import {
  BAD_FLAG_DRIVER_OUTPUT,
  C_DRIVER_OUTPUT,
  CPP_DRIVER_OUTPUT,
  fakeClangBundle,
  MISSING_INPUT_DRIVER_OUTPUT,
  SEVERAL_SOURCES_DRIVER_OUTPUT,
} from './clangFixtures.js';
import { ALLOCATION_FAILED_NOTICE, MAX_MEMORY_MIB, MEMORY_LINK_ARG } from '../memoryLimits.js';

/** 偽 SDK の状態。各テストが振る舞いを差し替える */
const sdk = vi.hoisted(() => {
  /**
   * 止めて待ち合わせられる段階 (#711)。`holds` に入れた段階は、そこに着いた時点で止まり、
   * テストが `reached(stage)` で受け取った release を呼ぶまで進まない (固定の sleep に頼らない)。
   * release に数を渡すとその段階の終了コード (driver / cc1 / link / program)、Error を渡すとその段階を reject する。
   * コンパイルはドライバの代行 (#573 / ADR-0067) の 3 段: `driver` (`-###`)・`cc1` (入力ごとに 1 回)・`link` (wasm-ld)
   */
  type Stage = 'ready' | 'sandbox' | 'driver' | 'cc1' | 'link' | 'install' | 'program' | 'collect';
  type Release = (value?: number | Error) => void;
  /** 子プロセス 1 つの結果 (省略は exit 0・出力なし) */
  type ToolResult = { exitCode?: number; stdout?: string; stderr?: string };
  const arrivals = new Map<Stage, Release[]>();
  const waiters = new Map<Stage, ((release: Release) => void)[]>();

  const state = {
    /**
     * `-###` の結果。stderr が null なら、ドライバの名前 (`clang` / `clang++`) の fixture (実物の clang 22 の出力) を返す
     */
    driver: { exitCode: 0, stdout: '', stderr: null as string | null },
    /** ドライバの名前 → `-###` の出力 (テストのファイルが fixture から入れる) */
    driverFixtures: {} as Record<string, string>,
    /** cc1 は入力のファイル名 (`main.c` など)、リンクは `wasm-ld` を鍵にした結果 */
    jobs: {} as Record<string, ToolResult>,
    stdoutChunks: [] as Uint8Array[],
    stderrChunks: [] as Uint8Array[],
    runExitCode: 0,
    holds: new Set<Stage>(),
    /** kill() が効かない SDK を真似る (プロセスは release されるまで終わらない) */
    killIgnored: false,
    sandboxFiles: [] as Record<string, string | Uint8Array>[],
    commands: [] as { selector: unknown; args: readonly string[] | undefined }[],
    /** command() に渡された引数そのもの (渡さなかった options を見分ける。#992) */
    commandParams: [] as unknown[][],
    /** プログラムが `/workspace/` に書いたことにするファイル (#992 / #1306。名前は `/workspace/` からの相対パス) */
    outputs: {} as Record<string, string>,
    /** sandbox のファイルの口と close の呼び出しの順 (コンパイル結果の読み出しは除く。#992) */
    fsLog: [] as string[],
    /** mkdir と子プロセスの起動の順 (`mkdir <path>` / `spawn <tool> <最初の引数>`) */
    timeline: [] as string[],
    /** 利用者プログラム (コンパイル結果) を spawn した回数 */
    programSpawns: 0,
    /** run が入った段階の順 (後続の段階へ進んでいないかを見る) */
    entered: [] as string[],
    sandboxClosed: 0,
    clientsClosed: 0,
    /** `packages.create` に渡された定義 */
    created: [] as unknown[],
    /** `packages.create` を失敗させる (展開した bundle を Wasmer がパッケージにできない。#1069) */
    createError: null as Error | null,
    killed: 0,
    stdinStreams: [] as WritableStream<Uint8Array>[],
    /** 利用者プログラムの stdin への書き込みと close の順 (非対話の実行 #802) */
    stdinLog: [] as string[],
    /** 段階に着いたら止まる (holds に無ければそのまま進む) */
    arrive(stage: Stage): Promise<number | undefined> {
      if (!state.holds.has(stage)) return Promise.resolve(undefined);
      return new Promise((resolve, reject) => {
        const release: Release = (value) => (value instanceof Error ? reject(value) : resolve(value));
        const waiter = waiters.get(stage)?.shift();
        if (waiter) waiter(release);
        else arrivals.set(stage, [...(arrivals.get(stage) ?? []), release]);
      });
    },
    /** 次にその段階へ着いた run の release を返す (着くまで待つ) */
    reached(stage: Stage): Promise<Release> {
      const release = arrivals.get(stage)?.shift();
      if (release) return Promise.resolve(release);
      return new Promise((resolve) => waiters.set(stage, [...(waiters.get(stage) ?? []), resolve]));
    },
    reset() {
      state.createError = null;
      state.created = [];
      state.driver = { exitCode: 0, stdout: '', stderr: null };
      state.jobs = {};
      state.stdoutChunks = [];
      state.stderrChunks = [];
      state.runExitCode = 0;
      state.holds = new Set();
      state.killIgnored = false;
      state.sandboxFiles = [];
      state.commands = [];
      state.commandParams = [];
      state.outputs = {};
      state.fsLog = [];
      state.timeline = [];
      state.programSpawns = 0;
      state.entered = [];
      state.sandboxClosed = 0;
      state.clientsClosed = 0;
      state.killed = 0;
      state.stdinStreams = [];
      state.stdinLog = [];
      arrivals.clear();
      waiters.clear();
    },
  };
  return state;
});

vi.mock('@wasmer/sdk', () => {
  const captured = (text: string) => ({ bytes: new TextEncoder().encode(text), truncated: false, text: () => text });
  const readable = (chunks: Uint8Array[]) => ({
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  });

  /**
   * wait() が段階の release か kill() で終わるプロセス。段階に「着く」のは呼び出し側が
   * spawn の結果を受け取って wait() を呼んだ時点 (= プロセスを手にして待っている間)
   */
  function fakeProcess(stage: 'driver' | 'cc1' | 'link' | 'program', defaultExitCode: () => number) {
    let onKill: (code: number) => void = () => {};
    const killed = new Promise<number>((resolve) => {
      onKill = resolve;
    });
    let exited: Promise<number> | null = null;
    return {
      get exited() {
        exited ??= Promise.race([sdk.arrive(stage).then((code) => code ?? defaultExitCode()), killed]);
        return exited;
      },
      kill: async () => {
        sdk.killed++;
        if (!sdk.killIgnored) onKill(137);
      },
    };
  }

  /** `Package.command(name)` が返す CommandRef */
  class CommandRef {
    constructor(
      readonly pkg: FakePackage,
      readonly name: string
    ) {}
  }

  class FakePackage {
    readonly id = 'clang';
    command(name: string) {
      return new CommandRef(this, name);
    }
  }

  /** ドライバ (`-###`)・cc1・wasm-ld のプロセス。出力は capture で、wait() がまとめて返す */
  function spawnTool(name: string, args: readonly string[]) {
    const isDriver = args[0] === '-###';
    const stage = isDriver ? 'driver' : name === 'wasm-ld' ? 'link' : 'cc1';
    sdk.entered.push(stage);
    sdk.timeline.push(`spawn ${name} ${args[0] ?? ''}`);
    const result: Required<ToolResultShape> = isDriver
      ? {
          exitCode: sdk.driver.exitCode,
          stdout: sdk.driver.stdout,
          stderr: sdk.driver.stderr ?? sdk.driverFixtures[name] ?? '',
        }
      : {
          exitCode: 0,
          stdout: '',
          stderr: '',
          ...sdk.jobs[stage === 'link' ? 'wasm-ld' : ((args.at(-1) ?? '').split('/').pop() ?? '')],
        };
    const tool = fakeProcess(stage, () => result.exitCode);
    return {
      stdin: null,
      stdout: null,
      stderr: null,
      wait: async () => ({
        exitCode: await tool.exited,
        reason: 'exited',
        stdout: captured(result.stdout),
        stderr: captured(result.stderr),
      }),
      kill: tool.kill,
    };
  }
  type ToolResultShape = { exitCode?: number; stdout?: string; stderr?: string };

  /** プログラムが終わった後の `/workspace/` の中 (渡したファイルに、書いたことにするファイルを重ねる) */
  const written = (): Map<string, Uint8Array> => {
    const encode = (content: string | Uint8Array) =>
      typeof content === 'string' ? new TextEncoder().encode(content) : content;
    const placed = Object.entries(sdk.sandboxFiles.at(-1) ?? {}).map(
      ([path, content]) => [path.slice('/workspace/'.length), encode(content as string | Uint8Array)] as const
    );
    return new Map([...placed, ...Object.entries(sdk.outputs).map(([path, text]) => [path, encode(text)] as const)]);
  };

  class FakeSandbox {
    fs = {
      readFile: async (path: string) => {
        const file = written().get(path.slice('/workspace/'.length));
        if (file) {
          sdk.fsLog.push(`readFile ${path}`);
          return file;
        }
        sdk.entered.push('readFile');
        return new Uint8Array([0, 0x61, 0x73, 0x6d]);
      },
      mkdir: async (path: string) => {
        sdk.fsLog.push(`mkdir ${path}`);
        sdk.timeline.push(`mkdir ${path}`);
      },
      remove: async (path: string) => {
        sdk.timeline.push(`remove ${path}`);
      },
      stat: async (path: string) => {
        sdk.fsLog.push(`stat ${path}`);
        if (path !== '/workspace/output') {
          const file = written().get(path.slice('/workspace/'.length));
          if (!file) throw new Error('entry not found');
          return { kind: 'file', size: file.length };
        }
        // 回収の入口。ここを止めたり失敗させたりする
        await sdk.arrive('collect');
        return { kind: 'directory', size: 0 };
      },
      readDir: async (path: string) => {
        sdk.fsLog.push(`readDir ${path}`);
        const under = path === '/workspace' ? '' : `${path.slice('/workspace/'.length)}/`;
        const names = new Map<string, 'file' | 'directory'>(under === '' ? [['output', 'directory']] : []);
        for (const file of written().keys()) {
          if (!file.startsWith(under)) continue;
          const [name, ...rest] = file.slice(under.length).split('/');
          names.set(name!, rest.length > 0 ? 'directory' : 'file');
        }
        return [...names].map(([name, kind]) => ({ name, kind }));
      },
    };
    async installPackage() {
      sdk.entered.push('install');
      await sdk.arrive('install');
      return { id: 'program', command: (name: string) => ({ id: 'program', name }) };
    }
    command(...params: [CommandRef | { id: string }, (readonly string[])?, object?]) {
      const [selector, args] = params;
      sdk.commands.push({ selector, args });
      sdk.commandParams.push(params);
      return {
        run: async () => {
          throw new Error('every process must be spawned so that it can be killed (#711)');
        },
        spawn: async () => {
          if (selector instanceof CommandRef) return spawnTool(selector.name, args ?? []);
          sdk.programSpawns++;
          sdk.entered.push('program');
          const program = fakeProcess('program', () => sdk.runExitCode);
          const stdin = new WritableStream<Uint8Array>();
          return {
            stdin: {
              toWritableStream: () => {
                sdk.stdinStreams.push(stdin);
                return stdin;
              },
              write: async (data: string) => {
                sdk.stdinLog.push(`write:${data}`);
              },
              close: async () => {
                sdk.stdinLog.push('close');
              },
            },
            stdout: readable(sdk.stdoutChunks),
            stderr: readable(sdk.stderrChunks),
            wait: async () => ({ exitCode: await program.exited, reason: 'exited' }),
            kill: program.kill,
          };
        },
      };
    }
    async close() {
      sdk.sandboxClosed++;
      sdk.fsLog.push('close');
    }
  }

  class Wasmer {
    packages = {
      load: async () => {
        throw new Error('the clang bundle is not a webc: it must be turned into a package with packages.create');
      },
      create: async (definition: unknown) => {
        sdk.created.push(definition);
        if (sdk.createError) throw sdk.createError;
        return new FakePackage();
      },
    };
    sandboxes = {
      create: async (options: { files: Record<string, string | Uint8Array> }) => {
        sdk.sandboxFiles.push(options.files);
        sdk.entered.push('sandbox');
        await sdk.arrive('sandbox');
        return new FakeSandbox();
      },
    };
    async ready() {
      await sdk.arrive('ready');
      return this;
    }
    async close() {
      sdk.clientsClosed++;
    }
  }

  return { Wasmer, CommandRef };
});

const { CExecutor, C_COMPILE_FLAGS, STDOUT_SUPPORT_SOURCE, buildClangArgs, pipeInteractiveStdin } = await import(
  '../CExecutor.js'
);
const { CppExecutor } = await import('../../cpp/CppExecutor.js');
const { C_EXECUTOR_CONFIG, CPP_EXECUTOR_CONFIG } = await import('../LazyClangExecutor.js');

sdk.driverFixtures = { clang: C_DRIVER_OUTPUT, 'clang++': CPP_DRIVER_OUTPUT };

/** clang の子プロセスの中間ファイルを置くフォルダ (#573) */
const TEMP_DIR = '/workspace/.typedcode-clang';

/** ドライバ (`-###`) に渡した引数 (`-###` を除く)。最初の command がドライバであることも確かめる */
function driverArgs(): readonly string[] {
  const first = sdk.commands[0];
  expect((first?.selector as { name?: string } | undefined)?.name).toMatch(/^clang(\+\+)?$/);
  expect(first?.args?.[0]).toBe('-###');
  return first?.args?.slice(1) ?? [];
}

/** ドライバの後に起こした子プロセス (`[ツール名, ...引数]`) */
function jobCalls(): string[][] {
  return sdk.commands
    .filter((c) => (c.selector as { name?: string }).name !== undefined && c.args?.[0] !== '-###')
    .map((c) => [(c.selector as { name: string }).name, ...(c.args ?? [])]);
}

function collectCallbacks() {
  const out = { stdout: '', stderr: '', stdin: null as InteractiveStdin | null };
  const callbacks: ExecutionCallbacks = {
    onStdout: (text) => {
      out.stdout += text;
    },
    onStderr: (text) => {
      out.stderr += text;
    },
    onStdinReady: (stream) => {
      out.stdin = stream;
    },
  };
  return { out, callbacks };
}

/** 取得する bundle (形の正しい小さな tar) */
const BUNDLE = fakeClangBundle();
const fetchMock = vi.fn(async () => new Response(BUNDLE.slice()));

beforeEach(() => {
  sdk.reset();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function readyExecutor() {
  const executor = new CExecutor();
  await executor.initialize();
  return executor;
}

describe('CExecutor on @wasmer/sdk 0.19', () => {
  it('asks the clang driver for /workspace/<source> as a wasm32-wasip1 program, with the clock() macro and library (#714)', async () => {
    const executor = await readyExecutor();
    const { callbacks } = collectCallbacks();

    await executor.run('int main(){return 0;}', callbacks);

    expect((sdk.commands[0]?.selector as { name?: string } | undefined)?.name).toBe('clang');
    expect(driverArgs()).toEqual([
      '/workspace/main.c',
      '/workspace/__typedcode_stdout.c',
      '-o',
      '/workspace/main.wasm',
      '-target',
      'wasm32-wasip1',
      '-D_WASI_EMULATED_PROCESS_CLOCKS',
      ...C_COMPILE_FLAGS,
      '-lwasi-emulated-process-clocks',
      '-Wl,-z,stack-size=8388608,--max-memory=1073741824,--wrap=malloc,--wrap=calloc,--wrap=realloc',
    ]);
  });

  it('reports a compile failure with clang stderr and does not run the program', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    sdk.jobs['main.c'] = { exitCode: 1, stderr: 'main.c:3:5: error: boom' };

    const result = await executor.run('bad', callbacks);

    expect(result).toEqual({
      success: false,
      exitCode: 1,
      stdout: '',
      stderr: 'main.c:3:5: error: boom',
      error: 'Compilation failed',
    });
    expect(out.stderr).toBe('main.c:3:5: error: boom');
    expect(sdk.programSpawns).toBe(0);
  });

  it('streams program output decoding UTF-8 sequences split across chunks', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    const bytes = new TextEncoder().encode('こんにちは\n');
    sdk.stdoutChunks = [bytes.slice(0, 4), bytes.slice(4)];
    sdk.stderrChunks = [new TextEncoder().encode('warn\n')];

    await executor.run('x', callbacks);

    expect(out.stdout).toBe('こんにちは\n');
    expect(out.stderr).toBe('warn\n');
  });

  it('returns the exit code of the program and hands its stdin to the caller', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    sdk.runExitCode = 3;

    const result = await executor.run('x', callbacks);

    expect(result).toEqual({ success: false, exitCode: 3, stdout: '', stderr: '' });
    expect(out.stdin).not.toBeNull();
  });

  it('closes the per-run sandbox whether compilation succeeds or fails', async () => {
    const executor = await readyExecutor();
    await executor.run('ok', collectCallbacks().callbacks);
    sdk.jobs['main.c'] = { exitCode: 1, stderr: 'err' };
    await executor.run('bad', collectCallbacks().callbacks);

    expect(sdk.sandboxClosed).toBe(2);
  });

  it('kills the running process on abort and marks the runtime for reset', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    sdk.holds.add('program');

    const running = executor.run('while(1);', callbacks);
    await sdk.reached('program');
    executor.abort();
    const result = await running;

    expect(sdk.killed).toBe(1);
    expect(out.stderr).toContain('[System] Program stopped.');
    expect(executor.isRuntimeCorrupted()).toBe(true);
    expect(result.exitCode).toBe(137);
  });

  it('closes the Wasmer client on reset and reinitializes without downloading clang again', async () => {
    const executor = await readyExecutor();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await executor.resetRuntime();
    expect(sdk.clientsClosed).toBe(1);

    await executor.initialize();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('exposes the clang bundle it downloaded and initializes from a handed-over bundle without downloading (#711)', async () => {
    const executor = await readyExecutor();
    expect(executor.clangBundle).toEqual(BUNDLE);

    const next = new CExecutor();
    next.useClangBundle(fakeClangBundle());
    await next.initialize();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(next.isInitialized).toBe(true);
  });

  it('releases the Wasmer client of a failed clang download and downloads again on the next initialize (#617)', async () => {
    const executor = new CExecutor();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503, statusText: 'Service Unavailable' }));

    const error = await executor.initialize().catch((e: unknown) => e);
    // 取得の失敗は種類を持ったまま返す (#1069。汎用の Error に包むと、画面が再試行を選ばせられない)
    expect(error).toBeInstanceOf(ClangFetchError);
    expect((error as ClangFetchError).failure).toEqual({ kind: 'http', status: 503 });
    expect(executor.isInitialized).toBe(false);
    expect(sdk.clientsClosed).toBe(1);

    await executor.initialize();
    expect(executor.isInitialized).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('the progress of the first download (#1069)', () => {
  function collect() {
    const progress: InitializationProgress[] = [];
    return { progress, onProgress: (p: InitializationProgress) => progress.push(p) };
  }

  it('reports the download in uncompressed bytes against the uncompressed size, then loads it as a separate stage', async () => {
    const executor = new CExecutor();
    const { progress, onProgress } = collect();
    await executor.initialize(onProgress);

    expect(progress.map((p) => [p.stage, p.download ?? null])).toEqual([
      ['sdk', null],
      ['compiler', { receivedBytes: 0, totalBytes: CLANG_BUNDLE_SIZE }],
      ['compiler', { receivedBytes: BUNDLE.byteLength, totalBytes: CLANG_BUNDLE_SIZE }],
      ['runtime', null],
      ['ready', null],
    ]);
  });

  it('reports no download stage and no download progress when it initializes from a clang bundle it already has', async () => {
    const executor = new CExecutor();
    executor.useClangBundle(fakeClangBundle());
    const { progress, onProgress } = collect();
    await executor.initialize(onProgress);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(progress.map((p) => p.stage)).toEqual(['sdk', 'runtime', 'ready']);
    expect(progress.some((p) => p.download !== undefined || p.percentage !== undefined)).toBe(false);
  });

  it('keeps none of a download that broke off midway and downloads it again from the start on the next initialize', async () => {
    const executor = new CExecutor();
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([5, 5]));
        controller.error(new TypeError('network error'));
      },
    });
    fetchMock.mockResolvedValueOnce(new Response(broken));

    const error = await executor.initialize().catch((e: unknown) => e);
    expect((error as ClangFetchError).failure).toEqual({ kind: 'interrupted' });
    expect(executor.clangBundle).toBeNull();

    await executor.initialize();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(executor.clangBundle).toEqual(BUNDLE);
  });

  it('does not report a fetch failure for a downloaded bundle that Wasmer cannot turn into a package', async () => {
    const executor = new CExecutor();
    sdk.createError = new Error('invalid module');

    const error = await executor.initialize().catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(ClangFetchError);
    expect(String(error)).toContain('Failed to initialize C compiler');
  });

  it('fails the initialization, not the fetch, for a downloaded bundle that is not a clang bundle, without making a package', async () => {
    const executor = new CExecutor();
    fetchMock.mockResolvedValueOnce(new Response(new Uint8Array(1024)));

    const error = await executor.initialize().catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(ClangFetchError);
    expect(String(error)).toMatch(/Failed to initialize C compiler: .*llvm\.wasm/);
    expect(sdk.created).toEqual([]);
    expect(executor.isInitialized).toBe(false);
  });
});

describe('the check of a compiler that was just downloaded (#1531)', () => {
  /** 確認を求めた executor を初期化し、進み具合の段階と失敗を返す */
  async function initializeChecked(executor: InstanceType<typeof CExecutor>) {
    const stages: string[] = [];
    executor.requireSelfCheck();
    const error = await executor
      .initialize((p) => stages.push(p.stage))
      .then(
        () => null,
        (e: unknown) => e
      );
    return { stages: stages.filter((stage, i) => stage !== stages[i - 1]), error };
  }

  it.each([
    ['C', () => new CExecutor()],
    ['C++', () => new CppExecutor()],
  ])('compiles and runs a small C program as its own stage before the %s compiler is ready', async (_name, create) => {
    const executor = create();
    const { stages, error } = await initializeChecked(executor);

    expect(error).toBeNull();
    expect(stages).toEqual(['sdk', 'compiler', 'runtime', 'check', 'ready']);
    expect((sdk.commands[0]?.selector as { name?: string } | undefined)?.name).toBe('clang');
    expect(driverArgs()).toContain('/workspace/main.c');
    expect(sdk.programSpawns).toBe(1);
    expect(sdk.sandboxClosed).toBe(1);
    expect(executor.isInitialized).toBe(true);
  });

  it('is not ready until the checked program has ended', async () => {
    const executor = new CExecutor();
    sdk.holds.add('program');
    const initializing = initializeChecked(executor);
    const release = await sdk.reached('program');
    expect(executor.isInitialized).toBe(false);

    release(0);
    expect((await initializing).error).toBeNull();
    expect(executor.isInitialized).toBe(true);
  });

  it('does not check a compiler handed over from an earlier download, nor one it was not asked to check', async () => {
    const handedOver = new CExecutor();
    handedOver.useClangBundle(fakeClangBundle());
    expect((await initializeChecked(handedOver)).stages).toEqual(['sdk', 'runtime', 'ready']);
    await readyExecutor();
    expect(sdk.programSpawns).toBe(0);
  });

  it.each([
    ['cannot compile', () => (sdk.jobs['main.c'] = { exitCode: 1, stderr: 'broken sysroot' }), /broken sysroot/],
    ['builds programs that do not run', () => (sdk.runExitCode = 7), /exit code 7/],
  ])(
    'fails the initialization, not the fetch, when the compiler %s, and downloads and checks it again next time',
    async (_name, breakIt, reason) => {
      const executor = new CExecutor();
      breakIt();
      const { stages, error } = await initializeChecked(executor);

      expect(stages.at(-1)).toBe('check');
      expect(error).not.toBeInstanceOf(ClangFetchError);
      expect(String(error)).toMatch(/Failed to initialize C compiler/);
      expect(String(error)).toMatch(reason);
      expect(executor.isInitialized).toBe(false);
      expect(executor.clangBundle).toBeNull();

      sdk.jobs = {};
      sdk.runExitCode = 0;
      expect((await initializeChecked(executor)).stages).toEqual(['sdk', 'compiler', 'runtime', 'check', 'ready']);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    }
  );
});

describe('the clang package made from the bundle (#573 / ADR-0067)', () => {
  it('makes one package of the LLVM module and the /usr sysroot, with clang, clang++ and wasm-ld as commands of that module', async () => {
    await readyExecutor();

    expect(sdk.created).toEqual([
      {
        modules: { llvm: new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]) },
        commands: { clang: { module: 'llvm' }, 'clang++': { module: 'llvm' }, 'wasm-ld': { module: 'llvm' } },
        entrypoint: 'clang',
        files: {
          '/usr/include/stdio.h': new TextEncoder().encode('/* stdio */\n'),
          '/usr/lib/wasm32-wasip1/libc.a': new TextEncoder().encode('!<arch>\n'),
        },
      },
    ]);
  });
});

describe('the lazy C / C++ entry (#617)', () => {
  it('carries the same config as the executors it loads', () => {
    expect(C_EXECUTOR_CONFIG).toEqual(new CExecutor().config);
    expect(CPP_EXECUTOR_CONFIG).toEqual(new CppExecutor().config);
  });
});

const encode = (text: string) => new TextEncoder().encode(text);

describe.each([
  ['C', () => new CExecutor()],
  ['C++', () => new CppExecutor()],
])('stopping a %s run before the program starts (#711)', (_language, create) => {
  async function ready() {
    const executor = create();
    await executor.initialize();
    return executor;
  }

  it.each(['sandbox', 'driver', 'cc1', 'link', 'install'] as const)(
    'does not enter any later stage, nor start the user program, when stopped while %s is pending',
    async (stage) => {
      const executor = await ready();
      const { out, callbacks } = collectCallbacks();
      sdk.holds.add(stage);
      // SDK がコンパイラを殺せない場合でも、停止した run が後続の段階へ進まないことを見る
      sdk.killIgnored = true;

      const running = executor.run('int main(void){ return 0; }', callbacks);
      const release = await sdk.reached(stage);
      executor.abort();
      release(0);
      const result = await running;

      expect(sdk.entered.at(-1)).toBe(stage);
      expect(sdk.programSpawns).toBe(0);
      expect(result).toMatchObject({ success: false, outcome: 'aborted' });
      expect(out.stdout).toBe('');
      expect(sdk.sandboxClosed).toBe(1);
    }
  );

  it.each(['driver', 'cc1', 'link'] as const)(
    'kills the %s process when stopped during compilation and starts no later process',
    async (stage) => {
      const executor = await ready();
      sdk.holds.add(stage);

      const running = executor.run('int main(void){ return 0; }', collectCallbacks().callbacks);
      await sdk.reached(stage);
      executor.abort();
      const result = await running;

      expect(sdk.killed).toBe(1);
      expect(sdk.entered.at(-1)).toBe(stage);
      expect(sdk.programSpawns).toBe(0);
      expect(result).toMatchObject({ success: false, outcome: 'aborted' });
    }
  );

  it('does not start the user program when stopped while the runtime is being re-initialized', async () => {
    const executor = await ready();
    // 実行中のプログラムを止めると、次の run は runtime を作り直してから始まる
    sdk.holds.add('program');
    const stopped = executor.run('while(1);', collectCallbacks().callbacks);
    await sdk.reached('program');
    executor.abort();
    await stopped;
    expect(executor.isRuntimeCorrupted()).toBe(true);
    sdk.holds = new Set(['ready']);

    const running = executor.run('int main(void){ return 0; }', collectCallbacks().callbacks);
    const release = await sdk.reached('ready');
    executor.abort();
    release();
    const result = await running;

    expect(sdk.programSpawns).toBe(1);
    expect(sdk.sandboxFiles).toHaveLength(1);
    expect(result).toMatchObject({ success: false, outcome: 'aborted' });
  });
});

describe('run ownership across a stop and an immediate re-run (#711)', () => {
  /** 1 本目をコンパイル中 (ドライバ) に止め (SDK はコンパイラを殺せない)、2 本目をプログラムの実行中まで進める */
  async function stopFirstThenStartSecond() {
    const executor = await readyExecutor();
    const first = collectCallbacks();
    const second = collectCallbacks();
    sdk.holds.add('driver');
    sdk.killIgnored = true;

    const firstRun = executor.run('int main(void){ return 0; }', first.callbacks);
    const releaseFirstCompile = await sdk.reached('driver');
    executor.abort();

    sdk.stdoutChunks = [encode('second\n')];
    sdk.holds.add('program');
    const secondRun = executor.run('int main(void){ puts("second"); }', second.callbacks);
    (await sdk.reached('driver'))(0);
    const releaseSecondProgram = await sdk.reached('program');
    sdk.killIgnored = false;

    return { executor, first, second, firstRun, secondRun, releaseFirstCompile, releaseSecondProgram };
  }

  it('lets the re-run succeed while the stopped run finishes late without starting its program', async () => {
    const { first, second, firstRun, secondRun, releaseFirstCompile, releaseSecondProgram } =
      await stopFirstThenStartSecond();

    releaseFirstCompile(0);
    const firstResult = await firstRun;
    releaseSecondProgram(0);
    const secondResult = await secondRun;

    expect(firstResult).toMatchObject({ success: false, outcome: 'aborted' });
    expect(secondResult).toEqual({ success: true, exitCode: 0, stdout: '', stderr: '' });
    expect(sdk.programSpawns).toBe(1);
    expect(first.out.stdout).toBe('');
    expect(second.out.stdout).toBe('second\n');
  });

  it('keeps the re-run stoppable after the stopped run releases its own resources', async () => {
    const { executor, secondRun, firstRun, releaseFirstCompile } = await stopFirstThenStartSecond();

    releaseFirstCompile(0);
    await firstRun;
    executor.abort();
    const secondResult = await secondRun;

    expect(sdk.killed).toBe(2);
    expect(secondResult.exitCode).toBe(137);
  });

  it('does not let a late runtime error of the stopped run mark the re-run runtime as corrupted', async () => {
    const { executor, first, second, firstRun, secondRun, releaseFirstCompile, releaseSecondProgram } =
      await stopFirstThenStartSecond();

    releaseFirstCompile(new Error('RuntimeError: unreachable'));
    const firstResult = await firstRun;
    releaseSecondProgram(0);
    await secondRun;

    expect(firstResult).toMatchObject({ success: false, outcome: 'aborted' });
    expect(executor.isRuntimeCorrupted()).toBe(false);
    expect(first.out.stderr).toBe('');
    expect(second.out.stderr).toBe('');
  });

  it('reports a stopped program as aborted even if it still exits with 0 afterwards', async () => {
    const executor = await readyExecutor();
    sdk.holds.add('program');
    sdk.killIgnored = true;

    const running = executor.run('int main(void){ return 0; }', collectCallbacks().callbacks);
    const release = await sdk.reached('program');
    executor.abort();
    release(0);
    const result = await running;

    expect(result).toMatchObject({ success: false, outcome: 'aborted' });
  });
});

describe('compiling through the clang driver commands (#573 / ADR-0067)', () => {
  it('runs the cc1 and wasm-ld commands of `-###` in order, after making the folder their intermediate files move to', async () => {
    const executor = await readyExecutor();

    const result = await executor.run('int main(void){return 0;}', collectCallbacks().callbacks);

    expect(sdk.timeline).toEqual([
      'spawn clang -###',
      `mkdir ${TEMP_DIR}`,
      'spawn clang -cc1',
      'spawn clang -cc1',
      'spawn wasm-ld -m',
    ]);
    expect(result).toEqual({ success: true, exitCode: 0, stdout: '', stderr: '' });
  });

  it('moves the /tmp/ objects of the driver commands into the workspace folder, so that wasm-ld reads what cc1 wrote', async () => {
    const executor = await readyExecutor();

    await executor.run('int main(void){return 0;}', collectCallbacks().callbacks);

    const [mainCc1, supportCc1, link] = jobCalls();
    expect(
      jobCalls()
        .flat()
        .filter((arg) => arg.startsWith('/tmp/'))
    ).toEqual([]);
    expect(mainCc1?.slice(-5)).toEqual(['-o', `${TEMP_DIR}/main-4a2173.o`, '-x', 'c', '/workspace/main.c']);
    expect(supportCc1?.at(-1)).toBe('/workspace/__typedcode_stdout.c');
    expect(link?.filter((arg) => arg.startsWith(`${TEMP_DIR}/`))).toEqual([
      `${TEMP_DIR}/main-4a2173.o`,
      `${TEMP_DIR}/__typedcode_stdout-c544f9.o`,
    ]);
  });

  it('starts every command as a command of the clang package, by the tool name the driver gave', async () => {
    const executor = new CppExecutor();
    await executor.initialize();

    await executor.run('int main(){return 0;}', collectCallbacks().callbacks);

    const tools = sdk.commands.slice(0, 4).map((c) => c.selector as { pkg: { id: string }; name: string });
    expect(tools.map((t) => [t.pkg.id, t.name])).toEqual([
      ['clang', 'clang++'],
      ['clang', 'clang++'],
      ['clang', 'clang++'],
      ['clang', 'wasm-ld'],
    ]);
    expect(jobCalls()[2]).toEqual(expect.arrayContaining(['-lc++', '-lc++abi']));
  });

  it('stops at the first command that fails, returns its exit code and its diagnostics, and does not link', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    sdk.jobs['main.c'] = { exitCode: 3, stderr: FATAL_ERROR };

    const result = await executor.run('#include "student.h"', callbacks);

    expect(jobCalls().map((job) => job[0])).toEqual(['clang']);
    expect(sdk.programSpawns).toBe(0);
    expect(result).toEqual({
      success: false,
      exitCode: 3,
      stdout: '',
      stderr: FATAL_ERROR,
      error: 'Compilation failed',
    });
    expect(out.stderr).toBe(FATAL_ERROR);
  });

  it('fails a link error after both translation units compiled, with the diagnostics of every command in order', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    const onStderr = vi.spyOn(callbacks, 'onStderr');
    const linkError = 'wasm-ld: error: /workspace/.typedcode-clang/main-4a2173.o: undefined symbol: square\n';
    sdk.jobs['main.c'] = { stderr: FORMAT_WARNING };
    sdk.jobs['wasm-ld'] = { exitCode: 1, stderr: linkError };

    const result = await executor.run('int main(void){}', callbacks);

    expect(jobCalls().map((job) => job[0])).toEqual(['clang', 'clang', 'wasm-ld']);
    expect(onStderr).toHaveBeenCalledTimes(1);
    expect(out.stderr).toBe(FORMAT_WARNING + linkError);
    expect(result).toMatchObject({ success: false, exitCode: 1, error: 'Compilation failed' });
  });

  it('forwards the driver diagnostics before those of the commands, once, and still runs a successful compile', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    const onStderr = vi.spyOn(callbacks, 'onStderr');
    const driverWarning =
      "clang: warning: argument unused during compilation: '-pthread' [-Wunused-command-line-argument]\n";
    sdk.driver.stderr = driverWarning + C_DRIVER_OUTPUT;
    sdk.jobs['main.c'] = { stderr: FORMAT_WARNING };

    const result = await executor.run('int main(void){}', callbacks);

    expect(onStderr).toHaveBeenCalledTimes(1);
    expect(out.stderr).toBe(driverWarning + FORMAT_WARNING);
    expect(result).toMatchObject({ success: true, exitCode: 0 });
  });

  it('also reads the commands the driver printed to stdout', async () => {
    const executor = await readyExecutor();
    sdk.driver = { exitCode: 0, stdout: C_DRIVER_OUTPUT, stderr: '' };

    const result = await executor.run('int main(void){}', collectCallbacks().callbacks);

    expect(jobCalls()).toHaveLength(3);
    expect(result).toMatchObject({ success: true });
  });

  it('fails with only the driver diagnostics, starting no command, when the driver rejects the arguments', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    const onStderr = vi.spyOn(callbacks, 'onStderr');
    sdk.driver = { exitCode: 1, stdout: '', stderr: BAD_FLAG_DRIVER_OUTPUT };

    const result = await executor.run('int main(void){}', callbacks);

    expect(result).toEqual({
      success: false,
      exitCode: 1,
      stdout: '',
      stderr: "clang: error: unknown argument: '-fno-such-flag'\n",
      error: 'Compilation failed',
    });
    expect(onStderr).toHaveBeenCalledTimes(1);
    expect(out.stderr).toBe(result.stderr);
    expect(sdk.timeline).toEqual(['spawn clang -###']);
  });

  it('runs none of the commands the driver printed when the driver itself failed', async () => {
    const executor = await readyExecutor();
    sdk.driver = { exitCode: 1, stdout: '', stderr: MISSING_INPUT_DRIVER_OUTPUT };

    const result = await executor.run('int main(void){}', collectCallbacks().callbacks);

    expect(jobCalls()).toEqual([]);
    expect(result).toMatchObject({ success: false, exitCode: 1, error: 'Compilation failed' });
    expect(result.stderr).toContain("clang: error: no such file or directory: '/workspace/main.c'");
  });

  it('fails, with a message of its own, a driver that exits 0 without any command', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    sdk.driver = { exitCode: 0, stdout: '', stderr: 'clang version 22.1.6\nTarget: wasm32-unknown-wasip1\n' };

    const result = await executor.run('int main(void){}', callbacks);

    expect(jobCalls()).toEqual([]);
    expect(result).toMatchObject({ success: false, exitCode: 1, error: 'Compilation failed' });
    expect(out.stderr).toMatch(/^clang: error: .+\n$/);
  });

  it('starts no command when one of them names a tool other than clang, clang++ or wasm-ld', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    sdk.driver.stderr = `${C_DRIVER_OUTPUT} "sh" "-c" "echo hi"\n`;

    const result = await executor.run('int main(void){}', callbacks);

    expect(sdk.timeline).toEqual(['spawn clang -###']);
    expect(result).toMatchObject({ success: false, exitCode: 1, error: 'Compilation failed' });
    expect(out.stderr).toContain('"sh"');
  });
});

describe('the working directory of the user program (#573 / #992)', () => {
  it('changes to /workspace from a constructor of the support code, because wasip1 ignores the host working directory', () => {
    expect(STDOUT_SUPPORT_SOURCE).toContain('#include <unistd.h>');
    expect(STDOUT_SUPPORT_SOURCE).toMatch(
      /__attribute__\(\(constructor\)\)\s*static void \w+\(void\) \{\s*\(void\)chdir\("\/workspace"\);\s*\}/
    );
  });
});

describe('stdout support in a separate translation unit (#709)', () => {
  it('passes the user source to clang byte-for-byte, so line numbers, __LINE__ and missing includes stay as written (#489)', async () => {
    for (const [Executor, source] of [
      [CExecutor, '/workspace/main.c'],
      [CppExecutor, '/workspace/main.cpp'],
    ] as const) {
      sdk.reset();
      const executor = new Executor();
      await executor.initialize();
      const code = 'int main(){\n  printf("%d", __LINE__);\n  return 0;\n}\n';
      await executor.run(code, collectCallbacks().callbacks);

      expect(sdk.sandboxFiles[0]?.[source]).toBe(code);
    }
  });

  it('compiles and links the unbuffered-stdout support as a second input with the same extension as the user source', async () => {
    for (const [Executor, source, support] of [
      [CExecutor, '/workspace/main.c', '/workspace/__typedcode_stdout.c'],
      [CppExecutor, '/workspace/main.cpp', '/workspace/__typedcode_stdout.cpp'],
    ] as const) {
      sdk.reset();
      const executor = new Executor();
      await executor.initialize();
      await executor.run('int main(){return 0;}', collectCallbacks().callbacks);

      expect(Object.keys(sdk.sandboxFiles[0] ?? {})).toEqual([source, support]);
      expect(sdk.sandboxFiles[0]?.[support]).toBe(STDOUT_SUPPORT_SOURCE);
      expect(driverArgs().slice(0, 2)).toEqual([source, support]);
    }
  });

  it('makes stdout unbuffered from a constructor that runs before main, leaving the user free to call setvbuf later', () => {
    expect(STDOUT_SUPPORT_SOURCE).toMatch(
      /__attribute__\(\(constructor\)\)\s*static void \w+\(void\) \{\s*setvbuf\(stdout, \(char \*\)0, _IONBF, 0\);\s*\}/
    );
  });

  it('says once on stderr why an allocation failed, from the allocators that the linker wraps (#1479)', () => {
    expect(MEMORY_LINK_ARG).toContain(`--max-memory=${MAX_MEMORY_MIB * 1024 * 1024}`);
    for (const name of ['malloc', 'calloc', 'realloc']) {
      expect(MEMORY_LINK_ARG.split(',')).toContain(`--wrap=${name}`);
      expect(STDOUT_SUPPORT_SOURCE).toContain(`void *__wrap_${name}(`);
    }
    expect(ALLOCATION_FAILED_NOTICE).toContain(`${MAX_MEMORY_MIB} MiB`);
    // C の文字列リテラルの中の改行は `\\n` のまま (実際の改行だとコンパイルエラーになる)
    expect(STDOUT_SUPPORT_SOURCE).toContain(`"${ALLOCATION_FAILED_NOTICE}\\n";`);
  });

  it('does not turn diagnostics from the support translation unit into markers on the user source', () => {
    const executor = new CExecutor();
    const stderr = [
      '/workspace/__typedcode_stdout.cpp:4:1: warning: something in the support code',
      "/workspace/main.cpp:2:3: error: use of undeclared identifier 'printf'",
    ].join('\n');

    expect(executor.parseErrors(stderr)).toEqual([
      { line: 2, column: 3, severity: 'error', message: "use of undeclared identifier 'printf'", file: 'main.cpp' },
    ]);
  });
});

describe('compile error line numbers (#489)', () => {
  it('reads line 1 from a clang message that points at the first user line', () => {
    const executor = new CExecutor();

    expect(executor.parseErrors("main.c:1:19: error: use of undeclared identifier 'undefined_var'")).toEqual([
      {
        line: 1,
        column: 19,
        severity: 'error',
        message: "use of undeclared identifier 'undefined_var'",
        file: 'main.c',
      },
    ]);
    expect(executor.parseErrors('main.cpp:1:5: warning: unused variable')[0]?.line).toBe(1);
  });
});

/**
 * コンパイラの診断 (#708)。文言は Issue に実測として書かれた Clang 16 の出力に合わせる。
 * clang は `/workspace/main.c` を渡されるので、実際の行頭はパス付きになる。
 */
const FORMAT_WARNING = `/workspace/main.c:3:24: warning: format specifies type 'int' but the argument has type 'char *' [-Wformat]
    if (0) printf("%d", "oops");
                  ~~    ^~~~~~
                  %s
1 warning generated.
`;
const FATAL_ERROR = `/workspace/main.c:2:10: fatal error: 'student.h' file not found
#include "student.h"
         ^~~~~~~~~~~
1 error generated.
`;

describe('fixed C compile flags (#710)', () => {
  it('fixes the C standard, warnings and optimization to the values adopted for classes', () => {
    expect(C_COMPILE_FLAGS).toEqual([
      '-std=c17',
      '-Wall',
      '-Wextra',
      '-Wpedantic',
      '-Werror=implicit-function-declaration',
      '-O0',
    ]);
  });

  it('passes exactly the fixed C flags to clang, after the target and the clock() macro and before the link arguments, with no other optimization level', async () => {
    const executor = await readyExecutor();

    await executor.run('int main(void){return 0;}', collectCallbacks().callbacks);

    const args = driverArgs();
    const target = args.indexOf('-target');
    expect(args.slice(target)).toEqual([
      '-target',
      'wasm32-wasip1',
      '-D_WASI_EMULATED_PROCESS_CLOCKS',
      ...C_COMPILE_FLAGS,
      '-lwasi-emulated-process-clocks',
      '-Wl,-z,stack-size=8388608,--max-memory=1073741824,--wrap=malloc,--wrap=calloc,--wrap=realloc',
    ]);
    expect(args.filter((arg) => /^-O/.test(arg))).toEqual(['-O0']);
  });

  it('gives the C++ driver its own compile arguments and mixes none of the C-only flags into them', async () => {
    const executor = new CppExecutor();
    await executor.initialize();

    await executor.run('int main(){return 0;}', collectCallbacks().callbacks);

    const args = driverArgs();
    expect((sdk.commands[0]?.selector as { name?: string } | undefined)?.name).toBe('clang++');
    expect(args).toEqual([
      '/workspace/main.cpp',
      '/workspace/__typedcode_stdout.cpp',
      '-o',
      '/workspace/main.wasm',
      '-target',
      'wasm32-wasip1',
      '-D_WASI_EMULATED_PROCESS_CLOCKS',
      '-O2',
      '-std=c++17',
      '-fno-exceptions',
      '-lwasi-emulated-process-clocks',
      '-Wl,-z,stack-size=8388608,--max-memory=1073741824,--wrap=malloc,--wrap=calloc,--wrap=realloc',
    ]);
    expect(args.filter((arg) => C_COMPILE_FLAGS.includes(arg))).toEqual([]);
  });
});

describe('C++ compile arguments (#871 / #573)', () => {
  async function cppCompileArgs(): Promise<readonly string[]> {
    const executor = new CppExecutor();
    await executor.initialize();
    await executor.run('int main(){return 0;}', collectCallbacks().callbacks);
    return driverArgs();
  }

  it('disables exceptions, which the bundled libc++abi cannot link, and keeps C++17', async () => {
    const args = await cppCompileArgs();

    expect(args).toContain('-fno-exceptions');
    expect(args).toContain('-std=c++17');
  });

  it('passes no -x language option and force-includes nothing, leaving the language to the .cpp extension', async () => {
    const args = await cppCompileArgs();

    expect(args.filter((arg) => arg.startsWith('-x') || arg === '-include')).toEqual([]);
    expect(Object.keys(sdk.sandboxFiles[0] ?? {})).toEqual([
      '/workspace/main.cpp',
      '/workspace/__typedcode_stdout.cpp',
    ]);
  });
});

describe('compiler diagnostics (#708)', () => {
  it('forwards compiler warnings once on a successful compile and still reports the run as a success', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    const onStderr = vi.spyOn(callbacks, 'onStderr');
    sdk.jobs['main.c'] = { stderr: FORMAT_WARNING };
    sdk.stdoutChunks = [new TextEncoder().encode('ran despite warning\n')];

    const result = await executor.run('int main(void){}', callbacks);

    expect(onStderr).toHaveBeenCalledTimes(1);
    expect(out.stderr).toBe(FORMAT_WARNING);
    expect(out.stdout).toBe('ran despite warning\n');
    expect(result).toMatchObject({ success: true, exitCode: 0 });
    expect(sdk.programSpawns).toBe(1);
  });

  it('forwards the diagnostics of a failed compile to the terminal exactly once', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    const onStderr = vi.spyOn(callbacks, 'onStderr');
    sdk.jobs['main.c'] = { exitCode: 1, stderr: FATAL_ERROR };

    const result = await executor.run('#include "student.h"', callbacks);

    expect(onStderr).toHaveBeenCalledTimes(1);
    expect(out.stderr).toBe(FATAL_ERROR);
    expect(result).toMatchObject({ success: false, exitCode: 1, stderr: FATAL_ERROR, error: 'Compilation failed' });
  });

  it('does not write to the terminal when a successful compile prints nothing', async () => {
    const executor = await readyExecutor();
    const { callbacks } = collectCallbacks();
    const onStderr = vi.spyOn(callbacks, 'onStderr');

    await executor.run('int main(void){return 0;}', callbacks);

    expect(onStderr).not.toHaveBeenCalled();
  });

  it('marks a fatal error as an error at its line and column', () => {
    expect(new CExecutor().parseErrors(FATAL_ERROR)).toEqual([
      { line: 2, column: 10, severity: 'error', message: "'student.h' file not found", file: 'main.c' },
    ]);
  });

  it('keeps parsing error, warning and note diagnostics alongside a fatal error in one output', () => {
    const stderr = [
      "main.c:4:5: error: use of undeclared identifier 'x'",
      "main.c:3:24: warning: format specifies type 'int' but the argument has type 'char *' [-Wformat]",
      'main.c:1:5: note: previous definition is here',
      "main.c:2:10: fatal error: 'student.h' file not found",
    ].join('\n');

    expect(new CExecutor().parseErrors(stderr).map((e) => [e.severity, e.line, e.column])).toEqual([
      ['error', 4, 5],
      ['warning', 3, 24],
      ['note', 1, 5],
      ['error', 2, 10],
    ]);
  });

  it('reads the warning of a successful compile at its user-source line', () => {
    expect(new CExecutor().parseErrors(FORMAT_WARNING)).toEqual([
      {
        line: 3,
        column: 24,
        severity: 'warning',
        message: "format specifies type 'int' but the argument has type 'char *' [-Wformat]",
        file: 'main.c',
      },
    ]);
  });

  it('forwards and parses C++ diagnostics from main.cpp the same way', async () => {
    const executor = new CppExecutor();
    await executor.initialize();
    const { out, callbacks } = collectCallbacks();
    const onStderr = vi.spyOn(callbacks, 'onStderr');
    const cppWarning =
      "/workspace/main.cpp:2:9: warning: unused variable 'n' [-Wunused-variable]\n1 warning generated.\n";
    const cppFatal = "/workspace/main.cpp:1:10: fatal error: 'student.hpp' file not found\n";
    sdk.jobs['main.cpp'] = { stderr: cppWarning };

    const result = await executor.run('int main(){ int n; }', callbacks);

    expect(onStderr).toHaveBeenCalledTimes(1);
    expect(out.stderr).toBe(cppWarning);
    expect(result).toMatchObject({ success: true, exitCode: 0 });
    expect(executor.parseErrors(cppWarning)).toEqual([
      { line: 2, column: 9, severity: 'warning', message: "unused variable 'n' [-Wunused-variable]", file: 'main.cpp' },
    ]);
    expect(executor.parseErrors(cppFatal)).toEqual([
      { line: 1, column: 10, severity: 'error', message: "'student.hpp' file not found", file: 'main.cpp' },
    ]);
  });

  it('does not forward the diagnostics of a run stopped during compilation, even if the compiler finishes with warnings (#711)', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    sdk.jobs['main.c'] = { stderr: FORMAT_WARNING };
    sdk.holds.add('cc1');
    // SDK がコンパイラを殺せず、警告付きで完了まで走る場合
    sdk.killIgnored = true;

    const running = executor.run('int main(void){}', callbacks);
    const release = await sdk.reached('cc1');
    executor.abort();
    release(0);
    const result = await running;

    expect(out.stderr).toBe('');
    expect(result).toMatchObject({ success: false, outcome: 'aborted' });
  });
});

describe.each([
  ['C', () => new CExecutor()],
  ['C++', () => new CppExecutor()],
])('non-interactive %s run (#802)', (_language, create) => {
  async function ready() {
    const executor = create();
    await executor.initialize();
    return executor;
  }

  it('writes the whole stdin to the program and then closes it to send EOF', async () => {
    const executor = await ready();

    await executor.run('int main(void){}', collectCallbacks().callbacks, { stdin: '3\n1 8 4\n' });

    await vi.waitFor(() => expect(sdk.stdinLog).toEqual(['write:3\n1 8 4\n', 'close']));
  });

  it('does not hand the stdin stream to the caller when stdin is given', async () => {
    const executor = await ready();
    const { out, callbacks } = collectCallbacks();

    await executor.run('int main(void){}', callbacks, { stdin: '' });

    expect(out.stdin).toBeNull();
  });

  it('starts the program with the given arguments as argv[1..], verbatim (#712)', async () => {
    const executor = await ready();

    await executor.run('int main(void){}', collectCallbacks().callbacks, { args: ['hello world', '日本語', ''] });

    expect(sdk.commands.find((c) => (c.selector as { id: string }).id === 'program')?.args).toEqual([
      'hello world',
      '日本語',
      '',
    ]);
  });

  it('starts the program with no arguments when none are given (#712)', async () => {
    const executor = await ready();

    await executor.run('int main(void){}', collectCallbacks().callbacks);

    expect(sdk.commands.find((c) => (c.selector as { id: string }).id === 'program')?.args).toEqual([]);
  });

  it('reports the start of the user program once, after it has been spawned', async () => {
    const executor = await ready();
    const starts: string[] = [];
    const { callbacks } = collectCallbacks();

    await executor.run('int main(void){}', { ...callbacks, onProgramStart: () => starts.push(sdk.entered.join(',')) });

    expect(starts).toEqual(['sandbox,driver,cc1,cc1,link,readFile,install,program']);
  });
});

describe.each([
  ['C', () => new CExecutor()],
  ['C++', () => new CppExecutor()],
])('interactive %s stdin (#707)', (_language, create) => {
  it('passes the committed lines to the program pipe in order and sends EOF on close, ignoring lines after it', async () => {
    const executor = create();
    await executor.initialize();
    sdk.holds.add('program');
    const { out, callbacks } = collectCallbacks();
    const running = executor.run('int main(void){}', callbacks);
    const release = await sdk.reached('program');

    out.stdin?.writeLine('13\n');
    out.stdin?.writeLine('日本\n');
    out.stdin?.close();
    out.stdin?.writeLine('late\n');
    out.stdin?.close();

    await vi.waitFor(() => expect(sdk.stdinLog).toEqual(['write:13\n', 'write:日本\n', 'close']));
    release(0);
    expect(await running).toMatchObject({ success: true });
  });
});

describe('pipeInteractiveStdin (#707)', () => {
  /** write が手で解決されるまで終わらない stdin (遅い pipe) */
  function slowPipe() {
    const log: string[] = [];
    const pending: (() => void)[] = [];
    const stdin = {
      write: (data: string) =>
        new Promise<void>((resolve) => {
          pending.push(() => {
            log.push(`write:${data}`);
            resolve();
          });
        }),
      close: async () => {
        log.push('close');
      },
    };
    return { stdin: stdin as unknown as WritableBytes, log, finishNextWrite: () => pending.shift()?.() };
  }

  it('closes the pipe only after the lines written before close have been delivered', async () => {
    const pipe = slowPipe();
    const stdin = pipeInteractiveStdin(pipe.stdin);

    stdin.writeLine('a\n');
    stdin.close();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // 書き込みが終わるまで close しない (先に閉じると、プログラムが行を読む前に EOF になる)
    expect(pipe.log).toEqual([]);

    pipe.finishNextWrite();
    await vi.waitFor(() => expect(pipe.log).toEqual(['write:a\n', 'close']));
  });

  it('keeps delivering later lines after a write fails because the program stopped reading', async () => {
    const log: string[] = [];
    let failNext = true;
    const stdin = pipeInteractiveStdin({
      write: async (data: string) => {
        if (failNext) {
          failNext = false;
          throw new Error('broken pipe');
        }
        log.push(`write:${data}`);
      },
      close: async () => {
        log.push('close');
      },
    } as unknown as WritableBytes);

    stdin.writeLine('lost\n');
    stdin.writeLine('kept\n');
    stdin.close();

    await vi.waitFor(() => expect(log).toEqual(['write:kept\n', 'close']));
  });
});

describe.each([
  ['C', () => new CExecutor()],
  ['C++', () => new CppExecutor()],
])('files of a %s run (#992)', (language, create) => {
  async function ready() {
    const executor = create();
    await executor.initialize();
    return executor;
  }
  const file = (path: string, text: string) => ({ path, bytes: encode(text) });
  const programParams = () => sdk.commandParams.find((params) => (params[0] as { id: string }).id === 'program');

  it('places the input files under /workspace before compiling and starts the program there, with output/ ready', async () => {
    const executor = await ready();

    await executor.run('x', collectCallbacks().callbacks, {
      args: ['a'],
      inputFiles: [file('input.txt', '10\n'), file('data/ガ.txt'.normalize('NFD'), 'x')],
    });

    expect(sdk.sandboxFiles[0]).toMatchObject({
      '/workspace/input.txt': encode('10\n'),
      // 打ったコードの `fopen("data/ガ.txt")` と同じ形 (NFC) で置く
      ['/workspace/data/ガ.txt'.normalize('NFC')]: encode('x'),
    });
    expect(sdk.fsLog[0]).toBe('mkdir /workspace/output');
    expect(programParams()?.slice(1)).toEqual([['a'], { cwd: '/workspace' }]);
  });

  it('returns what the program wrote under output/, read before the sandbox is closed', async () => {
    const executor = await ready();
    sdk.outputs = { 'output/result.txt': 'sum=60\n' };

    const result = await executor.run('x', collectCallbacks().callbacks, { inputFiles: [file('input.txt', '10')] });

    expect(result).toStrictEqual({
      success: true,
      exitCode: 0,
      stdout: '',
      stderr: '',
      outputFiles: [file('output/result.txt', 'sum=60\n')],
      outputIssues: [],
      removedInputs: [],
    });
    expect(sdk.fsLog.slice(-2)).toEqual(['readFile /workspace/output/result.txt', 'close']);
  });

  it('returns the files written next to the source, an input it rewrote, and nothing the runtime placed itself', async () => {
    const executor = await ready();
    sdk.outputs = { 'result.txt': 'r', 'data/log.txt': 'l', 'input.txt': '11' };

    const result = await executor.run('x', collectCallbacks().callbacks, {
      inputFiles: [file('input.txt', '10'), file('untouched.txt', 'u')],
    });

    expect(result.outputFiles?.map(({ path }) => path)).toEqual(['input.txt', 'result.txt', 'data/log.txt']);
  });

  it('takes the files an earlier run left under output/, without creating the folder again', async () => {
    const executor = await ready();

    const result = await executor.run('x', collectCallbacks().callbacks, {
      inputFiles: [file('output/result.txt', 'sum=60\n')],
    });

    expect(sdk.sandboxFiles[0]).toMatchObject({ '/workspace/output/result.txt': encode('sum=60\n') });
    expect(sdk.fsLog).not.toContain('mkdir /workspace/output');
    expect([result.success, result.outputFiles]).toEqual([true, []]);
  });

  it('collects the output of a run that was given an empty list of input files', async () => {
    const executor = await ready();
    sdk.outputs = { 'output/only.txt': 'x' };

    const result = await executor.run('x', collectCallbacks().callbacks, { inputFiles: [] });

    expect(result.outputFiles?.map((f) => f.path)).toEqual(['output/only.txt']);
  });

  it('keeps the calls to the sandbox and the shape of the result as they were when no input files are passed', async () => {
    const executor = await ready();
    sdk.outputs = { 'output/result.txt': 'x' };
    const { callbacks } = collectCallbacks();

    const result = await executor.run('x', callbacks, { args: ['a'] });

    expect(result).toStrictEqual({ success: true, exitCode: 0, stdout: '', stderr: '' });
    expect(programParams()?.slice(1)).toEqual([['a']]);
    // コンパイルの中間ファイルのフォルダ (#573) は入力ファイルの有無によらず作る
    expect(sdk.fsLog).toEqual([`mkdir ${TEMP_DIR}`, 'close']);
    expect(Object.keys(sdk.sandboxFiles[0] ?? {}).filter((path) => !isInternal(path))).toEqual([]);
  });

  it('returns the files of a program that exits with a non-zero code, with exitCode and success unchanged', async () => {
    const executor = await ready();
    sdk.runExitCode = 7;
    sdk.outputs = { 'output/partial.txt': 'partial' };

    const result = await executor.run('x', collectCallbacks().callbacks, { inputFiles: [] });

    expect(result).toMatchObject({
      success: false,
      exitCode: 7,
      outputFiles: [file('output/partial.txt', 'partial')],
      outputIssues: [],
    });
  });

  it('returns the files of a program that crashed, reporting the crash as before', async () => {
    const executor = await ready();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sdk.holds.add('program');
    sdk.outputs = { 'output/partial.txt': 'partial' };
    const { out, callbacks } = collectCallbacks();

    const running = executor.run('x', callbacks, { inputFiles: [] });
    (await sdk.reached('program'))(new Error('RuntimeError: memory access out of bounds'));
    const result = await running;

    expect(result).toMatchObject({
      success: false,
      exitCode: 1,
      error: 'RuntimeError: memory access out of bounds',
      outputFiles: [file('output/partial.txt', 'partial')],
    });
    expect(out.stderr).toContain('Runtime Error: Memory access out of bounds');
    expect(sdk.fsLog.at(-1)).toBe('close');
  });

  it('keeps the exit code, reports the reason and closes the sandbox when the collection fails', async () => {
    const executor = await ready();
    sdk.holds.add('collect');
    const { out, callbacks } = collectCallbacks();

    const running = executor.run('x', callbacks, { inputFiles: [] });
    (await sdk.reached('collect'))(new Error('the filesystem is gone'));
    const result = await running;

    expect(result).toStrictEqual({
      success: true,
      exitCode: 0,
      stdout: '',
      stderr: '',
      outputFiles: [],
      outputIssues: [{ code: 'output-dir-unavailable' }],
      removedInputs: [],
    });
    expect(out.stderr).toBe('');
    expect(sdk.sandboxClosed).toBe(1);
  });

  it('collects nothing from a run that failed to compile', async () => {
    const executor = await ready();
    sdk.jobs[language === 'C' ? 'main.c' : 'main.cpp'] = { exitCode: 1, stderr: 'boom' };

    const result = await executor.run('x', collectCallbacks().callbacks, { inputFiles: [] });

    expect(result).toStrictEqual({
      success: false,
      exitCode: 1,
      stdout: '',
      stderr: 'boom',
      error: 'Compilation failed',
    });
    expect(sdk.fsLog).toEqual(['mkdir /workspace/output', `mkdir ${TEMP_DIR}`, 'close']);
  });

  it('collects nothing from a stopped program, even if it still exits with 0 afterwards', async () => {
    const executor = await ready();
    sdk.holds.add('program');
    sdk.killIgnored = true;
    sdk.outputs = { 'output/result.txt': 'x' };

    const running = executor.run('x', collectCallbacks().callbacks, { inputFiles: [] });
    const release = await sdk.reached('program');
    executor.abort();
    release(0);
    const result = await running;

    expect(result).toStrictEqual({ success: false, exitCode: 0, stdout: '', stderr: '', outcome: 'aborted' });
    expect(sdk.fsLog).toEqual(['mkdir /workspace/output', `mkdir ${TEMP_DIR}`, 'close']);
  });

  it('settles as aborted without files, and closes the sandbox, when stopped during the collection', async () => {
    const executor = await ready();
    sdk.holds.add('collect');
    sdk.outputs = { 'output/result.txt': 'x' };

    const running = executor.run('x', collectCallbacks().callbacks, { inputFiles: [] });
    const release = await sdk.reached('collect');
    executor.abort();
    release();
    const result = await running;

    expect(result).toStrictEqual({ success: false, exitCode: 0, stdout: '', stderr: '', outcome: 'aborted' });
    expect(sdk.fsLog.slice(-2)).toEqual(['stat /workspace/output', 'close']);
  });

  it('refuses invalid input files with their reasons before it creates the sandbox', async () => {
    const executor = await ready();

    const result = await executor.run('x', collectCallbacks().callbacks, {
      inputFiles: [file('ok.txt', 'x'), file('../evil\u001b', 'x'), file('../x', 'x'), file('main.c', 'x')],
    });

    expect(sdk.entered).toEqual([]);
    expect(result).toStrictEqual({
      success: false,
      exitCode: 1,
      stdout: '',
      stderr: '',
      outcome: 'error',
      // ターミナルに出る文字列に、断った名前 (制御文字を含みうる) は入らない
      error: 'Input files were rejected (invalid-character, dot-segment, reserved-name)',
      inputIssues: [
        { code: 'invalid-character', path: '../evil\u001b' },
        { code: 'dot-segment', path: '../x' },
        { code: 'reserved-name', path: 'main.c' },
      ],
    });
  });

  it('refuses an input file named like any file the runtime places or makes next to the source', async () => {
    const executor = await ready();

    await executor.run('x', collectCallbacks().callbacks);

    // 置くファイル・ドライバに渡すパス・中間ファイルのフォルダ・子プロセスが書くファイル (`-o` の値)
    const jobOutputs = jobCalls().map((job) => job[job.indexOf('-o') + 1] ?? '');
    const own = new Set([
      ...Object.keys(sdk.sandboxFiles[0] ?? {}),
      ...driverArgs().filter((arg) => arg.startsWith('/workspace/')),
      TEMP_DIR,
      ...jobOutputs,
    ]);
    expect(jobOutputs.filter((path) => path.startsWith(`${TEMP_DIR}/`))).toHaveLength(2);
    expect(own.size).toBeGreaterThanOrEqual(5);
    for (const path of own) expect(isInternal(path), path).toBe(true);
  });
});

describe('a C program of several sources (#713)', () => {
  const program = {
    entryPath: 'main.c',
    files: [
      { path: 'add.c', code: 'int add(int a, int b) { return a + b; }\n' },
      { path: 'add.h', code: 'int add(int a, int b);\n' },
      { path: 'sub.c', code: 'int sub(int a, int b) { return a - b; }\n' },
    ],
  };
  const ENTRY = '#include "add.h"\nint main(void) { return add(2, 3) - 5; }\n';
  const userFiles = () => Object.keys(sdk.sandboxFiles[0] ?? {}).filter((path) => !path.includes('__typedcode_stdout'));

  it('lists each translation unit under /workspace/ in order, then one stdout support unit named after the first', () => {
    expect(buildClangArgs(['main.c', 'add.c'], ['-O0']).slice(0, 5)).toEqual([
      '/workspace/main.c',
      '/workspace/add.c',
      '/workspace/__typedcode_stdout.c',
      '-o',
      '/workspace/main.wasm',
    ]);
  });

  it('builds the same arguments as before from a single source name', () => {
    expect(buildClangArgs('main.cpp', ['-O2'])).toEqual([
      '/workspace/main.cpp',
      '/workspace/__typedcode_stdout.cpp',
      '-o',
      '/workspace/main.wasm',
      '-target',
      'wasm32-wasip1',
      '-D_WASI_EMULATED_PROCESS_CLOCKS',
      '-O2',
      '-lwasi-emulated-process-clocks',
      '-Wl,-z,stack-size=8388608,--max-memory=1073741824,--wrap=malloc,--wrap=calloc,--wrap=realloc',
    ]);
  });

  it('places the entry and every chosen file under their own names, and no main.c of its own', async () => {
    const executor = await readyExecutor();

    await executor.run(ENTRY, collectCallbacks().callbacks, { program: { ...program, entryPath: 'calc.c' } });

    expect(sdk.sandboxFiles[0]).toMatchObject({
      '/workspace/calc.c': ENTRY,
      '/workspace/add.c': program.files[0]?.code,
      '/workspace/add.h': program.files[1]?.code,
      '/workspace/sub.c': program.files[2]?.code,
    });
    expect(userFiles()).not.toContain('/workspace/main.c');
  });

  it('asks the driver to compile the entry and the chosen .c files as translation units, leaving the headers to #include', async () => {
    const executor = await readyExecutor();

    await executor.run(ENTRY, collectCallbacks().callbacks, { program });

    const args = driverArgs();
    expect(args.slice(0, args.indexOf('-o'))).toEqual([
      '/workspace/main.c',
      '/workspace/add.c',
      '/workspace/sub.c',
      '/workspace/__typedcode_stdout.c',
    ]);
  });

  it('places every user file, headers included, in the sandbox before the driver checks that its inputs exist (#573)', async () => {
    const executor = await readyExecutor();

    await executor.run(ENTRY, collectCallbacks().callbacks, { program });

    expect([sdk.entered.slice(0, 2), userFiles()]).toEqual([
      ['sandbox', 'driver'],
      ['/workspace/main.c', '/workspace/add.c', '/workspace/add.h', '/workspace/sub.c'],
    ]);
  });

  it('runs one cc1 command per translation unit on its absolute path, then links every object (#573)', async () => {
    const executor = await readyExecutor();
    sdk.driver.stderr = SEVERAL_SOURCES_DRIVER_OUTPUT;

    const result = await executor.run(ENTRY, collectCallbacks().callbacks, { program });

    const jobs = jobCalls();
    // cc1 は入力の絶対パスを受け取るので、`#include "add.h"` はソースと同じフォルダから引ける
    expect(jobs.filter(([, first]) => first === '-cc1').map((job) => job.at(-1))).toEqual([
      '/workspace/main.c',
      '/workspace/add.c',
      '/workspace/sub.c',
      '/workspace/__typedcode_stdout.c',
    ]);
    expect(jobs.at(-1)?.filter((arg) => arg.startsWith(`${TEMP_DIR}/`))).toEqual([
      `${TEMP_DIR}/main-4a2173.o`,
      `${TEMP_DIR}/add-7d3e91.o`,
      `${TEMP_DIR}/sub-b20c58.o`,
      `${TEMP_DIR}/__typedcode_stdout-c544f9.o`,
    ]);
    expect(result).toEqual({ success: true, exitCode: 0, stdout: '', stderr: '' });
  });

  it('stops at the translation unit that fails, without compiling the later ones or linking', async () => {
    const executor = await readyExecutor();
    sdk.driver.stderr = SEVERAL_SOURCES_DRIVER_OUTPUT;
    sdk.jobs['add.c'] = { exitCode: 1, stderr: "add.c:1:5: error: redefinition of 'add'\n" };

    const result = await executor.run(ENTRY, collectCallbacks().callbacks, { program });

    expect([jobCalls().map((job) => job.at(-1)), result]).toEqual([
      ['/workspace/main.c', '/workspace/add.c'],
      {
        success: false,
        exitCode: 1,
        stdout: '',
        stderr: "add.c:1:5: error: redefinition of 'add'\n",
        error: 'Compilation failed',
      },
    ]);
  });

  it('keeps the fixed C compile flags for a program of several sources (#710)', async () => {
    const executor = await readyExecutor();

    await executor.run(ENTRY, collectCallbacks().callbacks, { program });

    const args = driverArgs();
    expect(args.slice(args.indexOf('-target'))).toEqual([
      '-target',
      'wasm32-wasip1',
      '-D_WASI_EMULATED_PROCESS_CLOCKS',
      ...C_COMPILE_FLAGS,
      '-lwasi-emulated-process-clocks',
      '-Wl,-z,stack-size=8388608,--max-memory=1073741824,--wrap=malloc,--wrap=calloc,--wrap=realloc',
    ]);
  });

  it('does not return the sources as files the program wrote (#1306)', async () => {
    const executor = await readyExecutor();
    sdk.outputs = { 'result.txt': 'r' };

    const result = await executor.run(ENTRY, collectCallbacks().callbacks, { program, inputFiles: [] });

    expect(result.outputFiles?.map(({ path }) => path)).toEqual(['result.txt']);
  });

  it('refuses invalid source names with their reasons before it creates the sandbox', async () => {
    const executor = await readyExecutor();

    const result = await executor.run(ENTRY, collectCallbacks().callbacks, {
      program: {
        entryPath: 'main.c',
        files: [
          { path: 'notes.txt', code: '' },
          { path: 'evil\u001b.h', code: '' },
          { path: 'MAIN.c', code: '' },
        ],
      },
    });

    expect(sdk.entered).toEqual([]);
    expect(result).toStrictEqual({
      success: false,
      exitCode: 1,
      stdout: '',
      stderr: '',
      outcome: 'error',
      // ターミナルに出る文字列に、断った名前 (制御文字を含みうる) は入らない
      error: 'Program sources were rejected (bad-extension, invalid-name, duplicate-path)',
      programIssues: [
        { code: 'bad-extension', path: 'notes.txt' },
        { code: 'invalid-name', path: 'evil\u001b.h' },
        { code: 'duplicate-path', path: 'MAIN.c' },
      ],
    });
  });

  it('refuses a source named like an input file of the same run', async () => {
    const executor = await readyExecutor();

    const result = await executor.run(ENTRY, collectCallbacks().callbacks, {
      program,
      inputFiles: [{ path: 'add.h', bytes: encode('x') }],
    });

    expect([sdk.entered, result.programIssues]).toEqual([[], [{ code: 'input-conflict', path: 'add.h' }]]);
  });

  it('places main.c and compiles it alone, as before, when no program is passed', async () => {
    const executor = await readyExecutor();

    const result = await executor.run(ENTRY, collectCallbacks().callbacks);

    expect([userFiles(), driverArgs().slice(0, 2), result]).toEqual([
      ['/workspace/main.c'],
      ['/workspace/main.c', '/workspace/__typedcode_stdout.c'],
      { success: true, exitCode: 0, stdout: '', stderr: '' },
    ]);
  });

  it('ignores a program passed to C++, compiling main.cpp alone as before', async () => {
    const executor = new CppExecutor();
    await executor.initialize();

    await executor.run('int main(){return 0;}', collectCallbacks().callbacks, {
      program: { entryPath: 'main.cpp', files: [{ path: 'notes.txt', code: '' }] },
    });

    expect([userFiles(), driverArgs().slice(0, 2)]).toEqual([
      ['/workspace/main.cpp'],
      ['/workspace/main.cpp', '/workspace/__typedcode_stdout.cpp'],
    ]);
  });
});

/** 実行系が使う名前として断られるパスか */
function isInternal(guestPath: string): boolean {
  return checkInputFiles([{ path: guestPath.slice('/workspace/'.length), size: 0 }])[0]?.code === 'reserved-name';
}

describe('compiling and running in separate steps, for the terminal commands (#1619)', () => {
  const file = (path: string, text: string) => ({ path, bytes: encode(text) });
  /** ドライバ (`-###`) に渡した引数を、起こした順に返す */
  const drivers = () => sdk.commands.filter(({ args }) => args?.[0] === '-###').map(({ args }) => args?.slice(1) ?? []);

  it('compiles the typed arguments with the support code linked in, and returns the program without running it', async () => {
    const executor = await readyExecutor();
    const { callbacks } = collectCallbacks();

    const result = await executor.run('', callbacks, {
      build: { args: ['-g', 'main.c', '-o', 'main'], files: [file('main.c', 'int main(){}'), file('add.h', '')] },
    });

    expect(result).toMatchObject({ success: true, exitCode: 0 });
    expect(result.builtFiles).toEqual([{ path: 'main.wasm', bytes: expect.any(Uint8Array), executable: true }]);
    expect(sdk.programSpawns).toBe(0);
    expect(Object.keys(sdk.sandboxFiles[0]!)).toEqual([
      '/workspace/main.c',
      '/workspace/add.h',
      '/workspace/__typedcode_stdout.c',
    ]);
    const [support, typed] = drivers();
    expect(support).toEqual([
      '/workspace/__typedcode_stdout.c',
      '-c',
      '-o',
      '/workspace/__typedcode_stdout.o',
      '-target',
      'wasm32-wasip1',
      '-D_WASI_EMULATED_PROCESS_CLOCKS',
    ]);
    // 打ったものを先頭に、打っていない警告や最適化の指定は足さない
    expect(typed?.slice(0, 5)).toEqual(['-g', '/workspace/main.c', '-o', '/workspace/main', support![3]]);
    for (const flag of C_COMPILE_FLAGS) expect(typed).not.toContain(flag);
    expect(typed).toContain(MEMORY_LINK_ARG);
  });

  it('links nothing for gcc -c, and returns the object file with the typed names in the messages', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    sdk.driver.stderr = ' "" "clang" "-cc1" "-o" "main.o" "-x" "c" "/workspace/main.c"\n';
    sdk.jobs['main.c'] = { stderr: '/workspace/main.c:1:1: warning: w\n' };

    const result = await executor.run('', callbacks, {
      build: { args: ['-c', 'main.c'], files: [file('main.c', '')] },
    });

    expect(result.builtFiles).toEqual([{ path: 'main.o', bytes: expect.any(Uint8Array), executable: false }]);
    expect(drivers()).toHaveLength(1);
    expect(drivers()[0]).not.toContain(MEMORY_LINK_ARG);
    expect(out.stderr).toBe('main.c:1:1: warning: w\n');
  });

  it('fails with the messages of the compiler and no program', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    sdk.driver.stderr = ' "" "clang" "-cc1" "-o" "/tmp/main-1.o" "-x" "c" "/workspace/main.c"\n';
    sdk.jobs['main.c'] = { exitCode: 1, stderr: '/workspace/main.c:2:3: error: e\n' };

    const result = await executor.run('', callbacks, {
      build: { args: ['-S', 'main.c'], files: [file('main.c', '')] },
    });

    expect(result).toMatchObject({ success: false, exitCode: 1, builtFiles: [] });
    expect(out.stderr).toBe('main.c:2:3: error: e\n');
  });

  it('reports a missing main as a link error, as gcc does, instead of leaving it to the run', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    sdk.outputs = { 'main.wasm': '\0asm undefined_weak:main' };

    const result = await executor.run('', callbacks, { build: { args: ['add.c'], files: [file('add.c', '')] } });

    expect(result).toMatchObject({ success: false, exitCode: 1, builtFiles: [] });
    expect(out.stderr).toBe('wasm-ld: error: undefined symbol: main\n');
  });

  it('answers gcc without files, and lets clang answer --version itself', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    expect(await executor.run('', callbacks, { build: { args: ['-Wall'], files: [] } })).toMatchObject({ exitCode: 1 });
    expect(out.stderr).toBe('clang: error: no input files\n');
    expect(sdk.commands).toEqual([]);

    sdk.jobs['wasm32-wasip1'] = { stdout: 'clang version\n' };
    expect(await executor.run('', callbacks, { build: { args: ['--version'], files: [] } })).toMatchObject({
      success: true,
    });
    expect(out.stdout).toBe('clang version\n');
    expect(drivers()).toEqual([]);
  });

  it('returns no files from a compile that was stopped', async () => {
    const executor = await readyExecutor();
    const { callbacks } = collectCallbacks();
    sdk.holds.add('cc1');
    const running = executor.run('', callbacks, { build: { args: ['main.c'], files: [file('main.c', '')] } });
    await sdk.reached('cc1');
    executor.abort();
    const result = await running;
    expect(result).toMatchObject({ success: false, outcome: 'aborted' });
    expect(result.builtFiles).toBeUndefined();
  });

  it('runs a program that was already compiled, under its own name, without compiling', async () => {
    const executor = await readyExecutor();
    const { callbacks } = collectCallbacks();
    sdk.runExitCode = 3;
    sdk.outputs = { 'main.c': 'overwritten', 'log.txt': 'log' };
    const bytes = encode('\0asm');

    const result = await executor.run('', callbacks, {
      binary: { name: 'a.out', bytes, sources: [file('main.c', 'int main(){}')] },
      args: ['x'],
      inputFiles: [file('in.txt', '1')],
    });

    expect(result.exitCode).toBe(3);
    expect(sdk.entered).not.toContain('driver');
    expect(sdk.created.at(-1)).toEqual({
      modules: { program: bytes },
      commands: { 'a.out': { module: 'program' } },
      entrypoint: 'a.out',
    });
    expect(sdk.commands).toEqual([{ selector: { id: 'program', name: 'a.out' }, args: ['x'] }]);
    expect(Object.keys(sdk.sandboxFiles[0]!)).toEqual(['/workspace/in.txt', '/workspace/main.c']);
    // プログラムがソースを書き換えても、生成物として返さない
    expect(result.outputFiles?.map(({ path }) => path)).toEqual(['log.txt']);
  });

  it.each(['課題1', '..'])('runs a program named %s, which cannot be a command name, as main', async (name) => {
    const executor = await readyExecutor();
    const { callbacks } = collectCallbacks();
    const packages = sdk.created.length;
    expect(await executor.run('', callbacks, { binary: { name, bytes: encode('x'), sources: [] } })).toMatchObject({
      success: true,
    });
    expect(sdk.created).toHaveLength(packages);
  });
});
