/**
 * E2E 用の偽の非対話の実行の入口 (#799)。dev フック (`workspace/devWorkspaceHook.ts`) だけが使い、本番ビルドには
 * 入らない (フックは `main.ts` の `import.meta.env.DEV` ガードの中で dynamic import される)。
 *
 * PR ごとの E2E は実物のコンパイラを使わないので、与えた対応表 (ファイル名と stdin → 結果) どおりに結果を返す。
 * `hang: true` の行は、中止 (signal) されるまで終わらない (実行中のまま止まったコンパイルや無限ループの代役)。
 * 対応表に無い呼び出しは `runtime-error` にし、stderr に理由を書く。呼ばれた順の記録を返す (中止の後に残りが
 * 走っていないことを確かめるため)。値は `page.evaluate` で渡せる形 (プレーンなオブジェクト) に限る。
 * 教材 (#1256) が実行器まで届いたかは、`stdoutFromInputFile` の行 (渡された入力ファイルの中身を stdout にする) と、
 * 呼び出しの記録の `inputFiles` (渡されたときだけ持つ) で確かめる。
 */

import type {
  NonInteractiveOutcome,
  NonInteractiveRequest,
  NonInteractiveResult,
  NonInteractiveRunner,
} from '@typedcode/code-runtime/non-interactive';

/** 対応表の 1 行 */
export interface FakeVerificationEntry {
  /** 解答例のファイル名 (basename) */
  filename: string;
  /** 省略すると、そのファイル名のどの stdin にも当てる */
  stdin?: string;
  outcome?: Exclude<NonInteractiveOutcome, 'aborted'>;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  /** 中止されるまで終わらない */
  hang?: boolean;
  /**
   * 渡された入力ファイルのうち、この名前のものの中身 (UTF-8) を stdout にする (`stdout` より優先)。その名前の入力ファイルが
   * 渡されていなければ `runtime-error` (教材を読む解答が、教材なしで走ったときと同じ)
   */
  stdoutFromInputFile?: string;
}

/** 呼ばれた 1 回。`inputFiles` は入力ファイルを渡されたときだけ持つ (名前の並び) */
export interface FakeVerificationCall {
  filename: string;
  stdin: string;
  inputFiles?: string[];
}

export interface FakeVerificationRunner {
  run: NonInteractiveRunner;
  /** 呼ばれた順の記録 */
  calls(): FakeVerificationCall[];
}

function aborted(): NonInteractiveResult {
  return { stdout: '', stderr: '', outcome: 'aborted', exitCode: null };
}

/** 対応表から偽の入口を作る */
export function createFakeVerificationRunner(entries: readonly FakeVerificationEntry[]): FakeVerificationRunner {
  const calls: FakeVerificationCall[] = [];
  const find = (request: NonInteractiveRequest): FakeVerificationEntry | undefined =>
    entries.find(
      (entry) => entry.filename === request.filename && (entry.stdin === undefined || entry.stdin === request.stdin)
    );

  const run: NonInteractiveRunner = async (request, options = {}) => {
    const { signal } = options;
    calls.push({
      filename: request.filename,
      stdin: request.stdin,
      ...(request.inputFiles ? { inputFiles: request.inputFiles.map((file) => file.path) } : {}),
    });
    if (signal?.aborted) return aborted();
    const entry = find(request);
    if (!entry) {
      return {
        stdout: '',
        stderr: `[fake] no entry for ${request.filename}`,
        outcome: 'runtime-error',
        exitCode: null,
      };
    }
    if (entry.hang) {
      return new Promise<NonInteractiveResult>((resolve) => {
        signal?.addEventListener('abort', () => resolve(aborted()), { once: true });
      });
    }
    if (entry.stdoutFromInputFile !== undefined) {
      const file = request.inputFiles?.find((input) => input.path === entry.stdoutFromInputFile);
      if (!file) {
        return {
          stdout: '',
          stderr: `[fake] no input file ${entry.stdoutFromInputFile}`,
          outcome: 'runtime-error',
          exitCode: 1,
        };
      }
      return { stdout: new TextDecoder().decode(file.bytes), stderr: '', outcome: 'success', exitCode: 0 };
    }
    const outcome = entry.outcome ?? 'success';
    return {
      stdout: entry.stdout ?? '',
      stderr: entry.stderr ?? '',
      outcome,
      exitCode: entry.exitCode !== undefined ? entry.exitCode : outcome === 'success' ? 0 : null,
    };
  };

  return {
    run,
    calls: () => calls.map((call) => ({ ...call, ...(call.inputFiles ? { inputFiles: [...call.inputFiles] } : {}) })),
  };
}
