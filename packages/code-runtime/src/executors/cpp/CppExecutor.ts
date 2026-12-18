/**
 * C++ Language Executor
 *
 * Extends CExecutor to compile and execute C++ code.
 * Uses the same Clang compiler with C++ specific options.
 */

import { CExecutor } from '../c/CExecutor.js';
import { CPP_SOURCE_FILE } from '../c/workspaceLayout.js';
import type {
  ExecutorConfig,
  ExecutionCallbacks,
  ExecutionOptions,
  ExecutionResult,
} from '../interfaces/ILanguageExecutor.js';

/**
 * C++ のコンパイルフラグ (target の後ろに付ける)。C の `C_COMPILE_FLAGS` とは別に持つ (#710)。
 *
 * `-fno-exceptions`: 同梱の libc++abi には例外の実体が無く、clang 22 は wasm の C++ で例外を既定で有効にするので、
 * 付けないと `<iostream>` だけのプログラムもリンクで落ちる (#573 / ADR-0067)。`try` / `throw` はコンパイルエラーになる
 */
export const CPP_COMPILE_ARGS: readonly string[] = ['-O2', '-std=c++17', '-fno-exceptions'];

export class CppExecutor extends CExecutor {
  override readonly config: ExecutorConfig = {
    id: 'cpp',
    name: 'C++',
    fileExtension: '.cpp',
    monacoLanguage: 'cpp',
  };

  /**
   * C++ の実行。複数のソース (`execution.program`。#713) は C だけが対象で、C++ では外して渡す
   * (受け取っても無視し、従来どおり `main.cpp` 1 つをコンパイルする)
   */
  override async run(
    code: string,
    callbacks: ExecutionCallbacks,
    execution: ExecutionOptions = {}
  ): Promise<ExecutionResult> {
    const { program: _program, ...cppExecution } = execution;
    return this.runWithOptions(
      code,
      callbacks,
      {
        sourceFile: CPP_SOURCE_FILE,
        // `clang++` のドライバは libc++ と libc++abi をリンクに足す
        driver: 'clang++',
        // C++ として扱わせるのは拡張子 `.cpp` (ドライバが `-x c++` を cc1 に渡す)。`-xc++` は入力ファイルの
        // 後ろでは効かずに警告だけを出し、前に置いても cc1 とリンクの引数は変わらないので渡さない (#871)。
        // C の固定のフラグ (`C_COMPILE_FLAGS`。#710) は使わない (C++ の規格・警告・最適化は #710 の範囲外で、従来の `-O2`)
        compileArgs: CPP_COMPILE_ARGS,
      },
      cppExecution
    );
  }
}

// Singleton instance
let executorInstance: CppExecutor | null = null;

/**
 * Get the singleton CppExecutor instance
 */
export function getCppExecutor(): CppExecutor {
  if (!executorInstance) {
    executorInstance = new CppExecutor();
  }
  return executorInstance;
}
