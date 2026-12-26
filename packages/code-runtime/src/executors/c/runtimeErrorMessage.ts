/**
 * 利用者のプログラムが実行時エラー (wasm の trap・呼び出しの深さの上限) で落ちたときに、ターミナルに出す 1 行 (#1463)。
 *
 * SDK のエラーは `command execution failed: RuntimeError: js: <ブラウザの文言>` の後にスタックトレースが続く。
 * 続きの行は内部の関数名と利用者の関数名なので、判定にも表示にも使わず、最初の 1 行だけを見る。`<ブラウザの文言>` は
 * エンジンごとに違う (V8 は `divide by zero`、WebKit は `Division by zero` など)。
 *
 * 説明は候補で、原因を調べた結果ではない。NULL の読み書きは wasm では落ちないので、候補に挙げない
 */

import { STACK_SIZE_MIB } from './memoryLimits.js';

/** 最初に当たったものを使う。`Maximum call stack …` も利用者から見ればスタックの使い切りなので `stack overflow` と同じにする */
const MESSAGES: readonly (readonly [RegExp, string])[] = [
  [
    /maximum call stack size exceeded|call stack exhausted|stack overflow/i,
    'Stack overflow (recursion is too deep or never ends)',
  ],
  [
    /memory access out of bounds|out of bounds memory access/i,
    `Memory access out of bounds (array index out of range, invalid pointer, or local variables larger than the ${STACK_SIZE_MIB} MiB stack)`,
  ],
  [/(?:divide|division|remainder) by zero/i, 'Division by zero'],
  [/integer overflow|divide result unrepresentable/i, 'Integer overflow'],
  [/out of memory/i, 'Out of memory'],
  [/unreachable/i, 'Program stopped abnormally (abort() was called or an assert() failed)'],
];

/** SDK のエラーの文言を、利用者に見せる 1 行にする。知らない種類は、最初の 1 行から SDK の前置きを外して返す */
export function describeRuntimeError(errorMessage: string): string {
  const firstLine = errorMessage.split('\n', 1)[0] ?? '';
  const known = MESSAGES.find(([pattern]) => pattern.test(firstLine));
  return known ? known[1] : firstLine.replace(/^command execution failed: /, '').replace(/^RuntimeError: js: /, '');
}
