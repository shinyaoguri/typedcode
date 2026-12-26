import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';

/**
 * 実行系 (`packages/code-runtime`) を、画面を通さずに dev サーバのページから直接動かす (#992)。
 *
 * dev サーバはワークスペースのソースを `/@fs/<絶対パス>` でそのまま配るので、editor と同じ origin・同じ配信ヘッダ
 * (cross-origin isolation) の下で、本物の Worker と Wasmer を動かせる。画面にまだ口の無い機能 (入力ファイルと生成物)
 * を実物で確かめるのに使う。本番ビルドでは読めない (`production-build.spec.ts` からは使えない)
 *
 * C / C++ の実行系を動かす (`runClang`)。`code-execution-c-files.spec.ts` が使う。
 */

const CODE_RUNTIME_SRC = fileURLToPath(new URL('../../../code-runtime/src/', import.meta.url));

/** code-runtime の `src/` の下のモジュールを、dev サーバから import する URL */
export function codeRuntimeModuleUrl(path: string): string {
  return encodeURI(
    `/@fs${CODE_RUNTIME_SRC.startsWith('/') ? '' : '/'}${CODE_RUNTIME_SRC.replaceAll('\\', '/')}${path}`
  );
}

export interface RuntimeFile {
  path: string;
  bytes: Uint8Array;
}

export interface ClangRun {
  language?: 'c' | 'cpp';
  code: string;
  /** 省略すると、入力ファイルを渡さない従来の実行になる */
  inputFiles?: RuntimeFile[];
}

export interface ClangRunResult {
  /** プログラムが出した文字列 (stderr はコンパイラの診断を含む) */
  io: { stdout: string; stderr: string };
  result: {
    success: boolean;
    exitCode: number;
    outcome?: string;
    inputIssues?: { code: string; path?: string }[];
    outputFiles?: RuntimeFile[];
    outputIssues?: { code: string; path?: string }[];
    removedInputs?: string[];
  };
}

/** C / C++ を 1 回コンパイルして走らせる。executor はページの中のシングルトンで、clang の取得は最初の 1 回だけ */
export async function runClang(page: Page, run: ClangRun): Promise<ClangRunResult> {
  return page.evaluate(
    async ({ url, language, code, inputFiles }) => {
      const { getLazyCExecutor, getLazyCppExecutor } = await import(url);
      const executor = language === 'cpp' ? getLazyCppExecutor() : getLazyCExecutor();
      await executor.initialize();
      const io = { stdout: '', stderr: '' };
      const result = await executor.run(
        code,
        {
          onStdout: (text: string) => {
            io.stdout += text;
          },
          onStderr: (text: string) => {
            io.stderr += text;
          },
        },
        inputFiles ? { inputFiles } : undefined
      );
      return { io, result };
    },
    {
      url: codeRuntimeModuleUrl('executors/c/LazyClangExecutor.ts'),
      language: run.language ?? 'c',
      code: run.code,
      inputFiles: run.inputFiles,
    }
  );
}
