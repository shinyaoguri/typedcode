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
import { CLANG_WEBC_SIZE } from '../../../origins.js';
import { ClangFetchError } from '../errors.js';

/** 偽 SDK の状態。各テストが振る舞いを差し替える */
const sdk = vi.hoisted(() => {
  /**
   * 止めて待ち合わせられる段階 (#711)。`holds` に入れた段階は、そこに着いた時点で止まり、
   * テストが `reached(stage)` で受け取った release を呼ぶまで進まない (固定の sleep に頼らない)。
   * release に数を渡すとその段階の終了コード (compile / program)、Error を渡すとその段階を reject する
   */
  type Stage = 'ready' | 'sandbox' | 'compile' | 'install' | 'program' | 'collect';
  type Release = (value?: number | Error) => void;
  const arrivals = new Map<Stage, Release[]>();
  const waiters = new Map<Stage, ((release: Release) => void)[]>();

  const state = {
    compile: { exitCode: 0, stdout: '', stderr: '' },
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
    /** プログラムが `/workspace/output/` に書いたことにするファイル (#992) */
    outputs: {} as Record<string, string>,
    /** sandbox のファイルの口と close の呼び出しの順 (コンパイル結果の読み出しは除く。#992) */
    fsLog: [] as string[],
    /** 利用者プログラム (コンパイル結果) を spawn した回数 */
    programSpawns: 0,
    /** run が入った段階の順 (後続の段階へ進んでいないかを見る) */
    entered: [] as string[],
    sandboxClosed: 0,
    clientsClosed: 0,
    /** `packages.load` を失敗させる (取得した webc を Wasmer が読めない。#1069) */
    loadError: null as Error | null,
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
      state.loadError = null;
      state.compile = { exitCode: 0, stdout: '', stderr: '' };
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
  function fakeProcess(stage: 'compile' | 'program', defaultExitCode: () => number) {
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

  class FakeSandbox {
    fs = {
      readFile: async (path: string) => {
        if (path.startsWith('/workspace/output/')) {
          sdk.fsLog.push(`readFile ${path}`);
          return new TextEncoder().encode(sdk.outputs[path.slice('/workspace/output/'.length)]);
        }
        sdk.entered.push('readFile');
        return new Uint8Array([0, 0x61, 0x73, 0x6d]);
      },
      mkdir: async (path: string) => {
        sdk.fsLog.push(`mkdir ${path}`);
      },
      stat: async (path: string) => {
        sdk.fsLog.push(`stat ${path}`);
        if (path !== '/workspace/output') {
          return { kind: 'file', size: sdk.outputs[path.slice('/workspace/output/'.length)]?.length ?? 0 };
        }
        // 回収の入口。ここを止めたり失敗させたりする
        await sdk.arrive('collect');
        return { kind: 'directory', size: 0 };
      },
      readDir: async (path: string) => {
        sdk.fsLog.push(`readDir ${path}`);
        return Object.keys(sdk.outputs).map((name) => ({ name, kind: 'file', size: sdk.outputs[name]?.length }));
      },
    };
    async installPackage() {
      sdk.entered.push('install');
      await sdk.arrive('install');
      return { id: 'program' };
    }
    command(...params: [{ id: string }, (readonly string[])?, object?]) {
      const [selector, args] = params;
      sdk.commands.push({ selector, args });
      sdk.commandParams.push(params);
      const isCompile = selector.id === 'clang';
      return {
        run: async () => {
          throw new Error('compile must be spawned so that it can be killed (#711)');
        },
        spawn: async () => {
          if (isCompile) {
            sdk.entered.push('compile');
            const compiler = fakeProcess('compile', () => sdk.compile.exitCode);
            return {
              stdin: null,
              stdout: null,
              stderr: null,
              wait: async () => ({
                exitCode: await compiler.exited,
                reason: 'exited',
                stdout: captured(sdk.compile.stdout),
                stderr: captured(sdk.compile.stderr),
              }),
              kill: compiler.kill,
            };
          }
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
        if (sdk.loadError) throw sdk.loadError;
        return { id: 'clang' };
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

  return { Wasmer };
});

const { CExecutor, C_COMPILE_FLAGS, STDOUT_SUPPORT_SOURCE, buildClangArgs, pipeInteractiveStdin } = await import(
  '../CExecutor.js'
);
const { CppExecutor, LIBCXX_VERSION_WARNING_GUARD, LIBCXX_VERSION_WARNING_GUARD_PATH } = await import(
  '../../cpp/CppExecutor.js'
);
const { C_EXECUTOR_CONFIG, CPP_EXECUTOR_CONFIG } = await import('../LazyClangExecutor.js');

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

const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])));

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
  it('compiles /workspace/<source> and links the emulated process clocks that declare clock() (#714)', async () => {
    const executor = await readyExecutor();
    const { callbacks } = collectCallbacks();

    await executor.run('int main(){return 0;}', callbacks);

    expect(sdk.commands[0]?.args).toEqual([
      '/workspace/main.c',
      '/workspace/__typedcode_stdout.c',
      '-o',
      '/workspace/main.wasm',
      '-target',
      'wasm32-wasi',
      ...C_COMPILE_FLAGS,
      '-lwasi-emulated-process-clocks',
    ]);
  });

  it('reports a compile failure with clang stderr and does not run the program', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    sdk.compile = { exitCode: 1, stdout: '', stderr: 'main.c:3:5: error: boom' };

    const result = await executor.run('bad', callbacks);

    expect(result).toEqual({
      success: false,
      exitCode: 1,
      stdout: '',
      stderr: 'main.c:3:5: error: boom',
      error: 'Compilation failed',
    });
    expect(out.stderr).toBe('main.c:3:5: error: boom');
    expect(sdk.commands).toHaveLength(1);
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
    sdk.compile = { exitCode: 1, stdout: '', stderr: 'err' };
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

  it('exposes the clang webc it downloaded and initializes from a handed-over webc without downloading (#711)', async () => {
    const executor = await readyExecutor();
    expect(executor.clangWebc).toEqual(new Uint8Array([1, 2, 3]));

    const next = new CExecutor();
    next.useClangWebc(new Uint8Array([9]));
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
      ['compiler', { receivedBytes: 0, totalBytes: CLANG_WEBC_SIZE }],
      ['compiler', { receivedBytes: 3, totalBytes: CLANG_WEBC_SIZE }],
      ['runtime', null],
      ['ready', null],
    ]);
  });

  it('reports no download stage and no download progress when it initializes from a clang webc it already has', async () => {
    const executor = new CExecutor();
    executor.useClangWebc(new Uint8Array([9]));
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
    expect(executor.clangWebc).toBeNull();

    await executor.initialize();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(executor.clangWebc).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('does not report a fetch failure for a downloaded webc that Wasmer cannot load', async () => {
    const executor = new CExecutor();
    sdk.loadError = new Error('invalid webc');

    const error = await executor.initialize().catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(ClangFetchError);
    expect(String(error)).toContain('Failed to initialize C compiler');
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

  it.each(['sandbox', 'compile', 'install'] as const)(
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

  it('kills the compiler process when stopped during compilation', async () => {
    const executor = await ready();
    sdk.holds.add('compile');

    const running = executor.run('int main(void){ return 0; }', collectCallbacks().callbacks);
    await sdk.reached('compile');
    executor.abort();
    const result = await running;

    expect(sdk.killed).toBe(1);
    expect(sdk.programSpawns).toBe(0);
    expect(result).toMatchObject({ success: false, outcome: 'aborted' });
  });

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
  /** 1 本目をコンパイル中に止め (SDK はコンパイラを殺せない)、2 本目をプログラムの実行中まで進める */
  async function stopFirstThenStartSecond() {
    const executor = await readyExecutor();
    const first = collectCallbacks();
    const second = collectCallbacks();
    sdk.holds.add('compile');
    sdk.killIgnored = true;

    const firstRun = executor.run('int main(void){ return 0; }', first.callbacks);
    const releaseFirstCompile = await sdk.reached('compile');
    executor.abort();

    sdk.stdoutChunks = [encode('second\n')];
    sdk.holds.add('program');
    const secondRun = executor.run('int main(void){ puts("second"); }', second.callbacks);
    (await sdk.reached('compile'))(0);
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

      // C++ の libc++ の警告の guard (#871) は入力ではなく `-include` で読ませるヘッダなので、ここでは除いて見る
      const files = Object.keys(sdk.sandboxFiles[0] ?? {}).filter((f) => f !== LIBCXX_VERSION_WARNING_GUARD_PATH);
      expect(files).toEqual([source, support]);
      expect(sdk.sandboxFiles[0]?.[support]).toBe(STDOUT_SUPPORT_SOURCE);
      expect(sdk.commands[0]?.args?.slice(0, 2)).toEqual([source, support]);
    }
  });

  it('makes stdout unbuffered from a constructor that runs before main, leaving the user free to call setvbuf later', () => {
    expect(STDOUT_SUPPORT_SOURCE).toMatch(
      /__attribute__\(\(constructor\)\)\s*static void \w+\(void\) \{\s*setvbuf\(stdout, \(char \*\)0, _IONBF, 0\);\s*\}/
    );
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

  it('passes exactly the fixed C flags to clang, between the target and the link arguments, with no other optimization level', async () => {
    const executor = await readyExecutor();

    await executor.run('int main(void){return 0;}', collectCallbacks().callbacks);

    const args = sdk.commands[0]?.args ?? [];
    const target = args.indexOf('-target');
    expect(args.slice(target, target + 2 + C_COMPILE_FLAGS.length)).toEqual([
      '-target',
      'wasm32-wasi',
      ...C_COMPILE_FLAGS,
    ]);
    expect(args.filter((arg) => /^-O/.test(arg))).toEqual(['-O0']);
  });

  it('keeps the C++ compile arguments as they were and mixes none of the C-only flags into them', async () => {
    const executor = new CppExecutor();
    await executor.initialize();

    await executor.run('int main(){return 0;}', collectCallbacks().callbacks);

    const args = sdk.commands[0]?.args ?? [];
    expect(args).toEqual([
      '/workspace/main.cpp',
      '/workspace/__typedcode_stdout.cpp',
      '-o',
      '/workspace/main.wasm',
      '-target',
      'wasm32-wasi',
      '-O2',
      '-std=c++17',
      '-include',
      LIBCXX_VERSION_WARNING_GUARD_PATH,
      '-lwasi-emulated-process-clocks',
    ]);
    expect(args.filter((arg) => C_COMPILE_FLAGS.includes(arg))).toEqual([]);
  });
});

describe('C++ compile arguments (#871)', () => {
  async function cppCompileArgs(): Promise<readonly string[]> {
    const executor = new CppExecutor();
    await executor.initialize();
    await executor.run('int main(){return 0;}', collectCallbacks().callbacks);
    return sdk.commands[0]?.args ?? [];
  }

  it('passes no -x language option after the C++ input file, where clang ignores it with a warning', async () => {
    const args = await cppCompileArgs();

    const input = args.indexOf('/workspace/main.cpp');
    expect(input).toBeGreaterThanOrEqual(0);
    expect(args.slice(input + 1).filter((arg) => arg.startsWith('-x'))).toEqual([]);
    expect(args).toContain('-std=c++17');
  });

  it('force-includes the guard header it places next to the source, so libc++ is configured inside the guard', async () => {
    const args = await cppCompileArgs();

    const include = args.indexOf('-include');
    expect(args.slice(include, include + 2)).toEqual(['-include', LIBCXX_VERSION_WARNING_GUARD_PATH]);
    expect(sdk.sandboxFiles[0]?.[LIBCXX_VERSION_WARNING_GUARD_PATH]).toBe(LIBCXX_VERSION_WARNING_GUARD);
  });

  it('silences only -W#warnings, only while <__config> is included, and restores the diagnostic state afterwards', () => {
    expect(LIBCXX_VERSION_WARNING_GUARD.split('\n')).toEqual([
      '#pragma clang diagnostic push',
      '#pragma clang diagnostic ignored "-W#warnings"',
      '#include <__config>',
      '#pragma clang diagnostic pop',
      '',
    ]);
  });
});

describe('compiler diagnostics (#708)', () => {
  it('forwards compiler warnings once on a successful compile and still reports the run as a success', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    const onStderr = vi.spyOn(callbacks, 'onStderr');
    sdk.compile = { exitCode: 0, stdout: '', stderr: FORMAT_WARNING };
    sdk.stdoutChunks = [new TextEncoder().encode('ran despite warning\n')];

    const result = await executor.run('int main(void){}', callbacks);

    expect(onStderr).toHaveBeenCalledTimes(1);
    expect(out.stderr).toBe(FORMAT_WARNING);
    expect(out.stdout).toBe('ran despite warning\n');
    expect(result).toMatchObject({ success: true, exitCode: 0 });
    expect(sdk.commands).toHaveLength(2);
  });

  it('forwards the diagnostics of a failed compile to the terminal exactly once', async () => {
    const executor = await readyExecutor();
    const { out, callbacks } = collectCallbacks();
    const onStderr = vi.spyOn(callbacks, 'onStderr');
    sdk.compile = { exitCode: 1, stdout: '', stderr: FATAL_ERROR };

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
    sdk.compile = { exitCode: 0, stdout: '', stderr: cppWarning };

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
    sdk.compile = { exitCode: 0, stdout: '', stderr: FORMAT_WARNING };
    sdk.holds.add('compile');
    // SDK がコンパイラを殺せず、警告付きで完了まで走る場合
    sdk.killIgnored = true;

    const running = executor.run('int main(void){}', callbacks);
    const release = await sdk.reached('compile');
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

    expect(starts).toEqual(['sandbox,compile,readFile,install,program']);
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
])('files of a %s run (#992)', (_language, create) => {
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
    sdk.outputs = { 'result.txt': 'sum=60\n' };

    const result = await executor.run('x', collectCallbacks().callbacks, { inputFiles: [file('input.txt', '10')] });

    expect(result).toStrictEqual({
      success: true,
      exitCode: 0,
      stdout: '',
      stderr: '',
      outputFiles: [file('output/result.txt', 'sum=60\n')],
      outputIssues: [],
    });
    expect(sdk.fsLog.slice(-2)).toEqual(['readFile /workspace/output/result.txt', 'close']);
  });

  it('collects the output of a run that was given an empty list of input files', async () => {
    const executor = await ready();
    sdk.outputs = { 'only.txt': 'x' };

    const result = await executor.run('x', collectCallbacks().callbacks, { inputFiles: [] });

    expect(result.outputFiles?.map((f) => f.path)).toEqual(['output/only.txt']);
  });

  it('keeps the calls to the sandbox and the shape of the result as they were when no input files are passed', async () => {
    const executor = await ready();
    sdk.outputs = { 'result.txt': 'x' };
    const { callbacks } = collectCallbacks();

    const result = await executor.run('x', callbacks, { args: ['a'] });

    expect(result).toStrictEqual({ success: true, exitCode: 0, stdout: '', stderr: '' });
    expect(programParams()?.slice(1)).toEqual([['a']]);
    expect(sdk.fsLog).toEqual(['close']);
    expect(Object.keys(sdk.sandboxFiles[0] ?? {}).filter((path) => !isInternal(path))).toEqual([]);
  });

  it('returns the files of a program that exits with a non-zero code, with exitCode and success unchanged', async () => {
    const executor = await ready();
    sdk.runExitCode = 7;
    sdk.outputs = { 'partial.txt': 'partial' };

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
    sdk.outputs = { 'partial.txt': 'partial' };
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
    });
    expect(out.stderr).toBe('');
    expect(sdk.sandboxClosed).toBe(1);
  });

  it('collects nothing from a run that failed to compile', async () => {
    const executor = await ready();
    sdk.compile = { exitCode: 1, stdout: '', stderr: 'boom' };

    const result = await executor.run('x', collectCallbacks().callbacks, { inputFiles: [] });

    expect(result).toStrictEqual({
      success: false,
      exitCode: 1,
      stdout: '',
      stderr: 'boom',
      error: 'Compilation failed',
    });
    expect(sdk.fsLog).toEqual(['mkdir /workspace/output', 'close']);
  });

  it('collects nothing from a stopped program, even if it still exits with 0 afterwards', async () => {
    const executor = await ready();
    sdk.holds.add('program');
    sdk.killIgnored = true;
    sdk.outputs = { 'result.txt': 'x' };

    const running = executor.run('x', collectCallbacks().callbacks, { inputFiles: [] });
    const release = await sdk.reached('program');
    executor.abort();
    release(0);
    const result = await running;

    expect(result).toStrictEqual({ success: false, exitCode: 0, stdout: '', stderr: '', outcome: 'aborted' });
    expect(sdk.fsLog).toEqual(['mkdir /workspace/output', 'close']);
  });

  it('settles as aborted without files, and closes the sandbox, when stopped during the collection', async () => {
    const executor = await ready();
    sdk.holds.add('collect');
    sdk.outputs = { 'result.txt': 'x' };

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

    const compileArgs = sdk.commands[0]?.args ?? [];
    const own = new Set([
      ...Object.keys(sdk.sandboxFiles[0] ?? {}),
      ...compileArgs.filter((arg) => arg.startsWith('/workspace/')),
    ]);
    expect(own.size).toBeGreaterThanOrEqual(3);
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
      'wasm32-wasi',
      '-O2',
      '-lwasi-emulated-process-clocks',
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

  it('compiles the entry and the chosen .c files as translation units, leaving the headers to #include', async () => {
    const executor = await readyExecutor();

    await executor.run(ENTRY, collectCallbacks().callbacks, { program });

    const args = sdk.commands[0]?.args ?? [];
    expect(args.slice(0, args.indexOf('-o'))).toEqual([
      '/workspace/main.c',
      '/workspace/add.c',
      '/workspace/sub.c',
      '/workspace/__typedcode_stdout.c',
    ]);
  });

  it('keeps the fixed C compile flags for a program of several sources (#710)', async () => {
    const executor = await readyExecutor();

    await executor.run(ENTRY, collectCallbacks().callbacks, { program });

    const args = sdk.commands[0]?.args ?? [];
    expect(args.slice(args.indexOf('-target'))).toEqual([
      '-target',
      'wasm32-wasi',
      ...C_COMPILE_FLAGS,
      '-lwasi-emulated-process-clocks',
    ]);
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

    expect([userFiles(), sdk.commands[0]?.args?.slice(0, 2), result]).toEqual([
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

    expect([
      userFiles().filter((path) => path !== LIBCXX_VERSION_WARNING_GUARD_PATH),
      sdk.commands[0]?.args?.slice(0, 2),
    ]).toEqual([['/workspace/main.cpp'], ['/workspace/main.cpp', '/workspace/__typedcode_stdout.cpp']]);
  });
});

/** 実行系が使う名前として断られるパスか */
function isInternal(guestPath: string): boolean {
  return checkInputFiles([{ path: guestPath.slice('/workspace/'.length), size: 0 }])[0]?.code === 'reserved-name';
}
