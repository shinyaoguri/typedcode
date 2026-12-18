/**
 * clang の診断の読み取り (純粋関数)。
 *
 * C / C++ の実行系は専用の Worker の中で動く (#711) が、診断をマーカーにする `parseErrors` は controller が
 * stderr を受け取るたびに同期で呼ぶので、Worker に問い合わせずにメイン側で読めるよう、ここに置く。
 * `@wasmer/sdk` も `CExecutor` も import しない (#617。メイン側から静的に読まれても実行系を連れてこない)
 */

import type { ParsedError } from '../interfaces/ILanguageExecutor.js';
import { LIBCXX_VERSION_WARNING_GUARD_FILE, STDOUT_SUPPORT_BASENAME, WORKSPACE_DIR } from './workspaceLayout.js';

// 定義は workspaceLayout.ts (#713 で移した。ここから読んでいた側のために残す)
export { STDOUT_SUPPORT_BASENAME };

/**
 * 診断の行。clang は渡したパスのまま、行頭に `<ファイル>:<行>:<列>: <重さ>: <文言>` の形で書く
 * (`/workspace/main.c:3:5: error: ...`・ヘッダは `/workspace/add.h:1:5: error: ...`)。ファイル名は空白や日本語を
 * 含みうるので、行頭から最初の `:<行>:<列>: <重さ>:` までをファイル名として読む。
 * `In file included from /workspace/main.c:2:` の行は列も重さも無いので当たらない
 */
const DIAGNOSTIC_LINE = /^(.+?):(\d+):(\d+):[ \t]*(fatal error|error|warning|note):[ \t]*(.+)$/gm;

/** 標準入力から読ませた翻訳単位の名前。ファイルではないので `file` を持たせない */
const STDIN_NAME = '<stdin>';

const WORKSPACE_PREFIX = `${WORKSPACE_DIR}/`;

/** 実行系が置いた翻訳単位・ヘッダ (利用者のソースの行ではない) */
function isRuntimeFile(name: string): boolean {
  return name.startsWith(`${STDOUT_SUPPORT_BASENAME}.`) || name === LIBCXX_VERSION_WARNING_GUARD_FILE;
}

/**
 * 診断が指すファイルを `ParsedError.file` の形にする。拾わない診断は null、ファイルでないもの (`<stdin>`) は undefined。
 *
 * - `/workspace/` の下のファイル: その下の名前 (`/workspace/add.h` → `add.h`)
 * - ディレクトリの無い相対の名前 (`main.c`): そのまま
 * - `/workspace/` の外の絶対パス (システムのヘッダ)・ディレクトリの付いた相対の名前: 拾わない
 * - stdout の支援コード (#709)・C++ の guard (#871): 利用者のソースではないので拾わない
 */
function diagnosticFile(name: string): string | undefined | null {
  if (name === STDIN_NAME) return undefined;
  let file: string;
  if (name.startsWith(WORKSPACE_PREFIX)) {
    file = name.slice(WORKSPACE_PREFIX.length);
  } else if (name.includes('/')) {
    return null;
  } else {
    file = name;
  }
  if (file === '' || isRuntimeFile(file)) return null;
  return file;
}

/**
 * clang の stderr から、利用者のソースの行・列の付いた診断を取り出す。
 * `fatal error` (例: 見つからない #include) は error にする (#708)。各診断には、それが指すファイルの名前 (`file`) を付ける
 * (#713。controller がマーカーを付けるタブを決める)。支援コード (別の翻訳単位。#709)・C++ の guard (#871)・
 * システムのヘッダの診断は利用者のソースの行ではないので、マーカーにしない
 */
export function parseClangErrors(stderr: string): ParsedError[] {
  const errors: ParsedError[] = [];

  for (const match of stderr.matchAll(DIAGNOSTIC_LINE)) {
    const [, name, line, column, severity, message] = match;
    if (!name || !line || !column || !severity || !message) continue;
    const file = diagnosticFile(name);
    if (file === null) continue;
    errors.push({
      line: parseInt(line, 10),
      column: parseInt(column, 10),
      severity: severity === 'fatal error' ? 'error' : (severity as 'error' | 'warning' | 'note'),
      message,
      ...(file !== undefined ? { file } : {}),
    });
  }

  return errors;
}
