/**
 * clang の診断の読み取り (純粋関数)。
 *
 * C / C++ の実行系は専用の Worker の中で動く (#711) が、診断をマーカーにする `parseErrors` は controller が
 * stderr を受け取るたびに同期で呼ぶので、Worker に問い合わせずにメイン側で読めるよう、ここに置く。
 * `@wasmer/sdk` も `CExecutor` も import しない (#617。メイン側から静的に読まれても実行系を連れてこない)
 */

import type { ParsedError } from '../interfaces/ILanguageExecutor.js';

/** stdout を非バッファにする支援コード (#709) のファイル名 (拡張子を除く)。利用者のソースの隣に置く */
export const STDOUT_SUPPORT_BASENAME = '__typedcode_stdout';

/**
 * clang の stderr から、利用者のソースの行・列の付いた診断を取り出す。
 * 形は `filename:line:column: severity: message`。`fatal error` (例: 見つからない #include) は error にする (#708)。
 * 支援コード (別の翻訳単位。#709) の診断は利用者のソースの行ではないので、マーカーにしない
 */
export function parseClangErrors(stderr: string): ParsedError[] {
  const errors: ParsedError[] = [];
  // Matches .c, .cpp, .cc, .cxx files
  const regex =
    /(<stdin>|main\.c(?:pp)?|[\w.]+\.(?:c|cpp|cc|cxx)):(\d+):(\d+):\s*(fatal error|error|warning|note):\s*(.+)/g;

  for (const match of stderr.matchAll(regex)) {
    if (match[1]?.startsWith(`${STDOUT_SUPPORT_BASENAME}.`)) continue;
    const line = match[2];
    const column = match[3];
    const severity = match[4];
    const message = match[5];
    if (line && column && severity && message) {
      errors.push({
        line: parseInt(line, 10),
        column: parseInt(column, 10),
        severity: severity === 'fatal error' ? 'error' : (severity as 'error' | 'warning' | 'note'),
        message: message,
      });
    }
  }

  return errors;
}
