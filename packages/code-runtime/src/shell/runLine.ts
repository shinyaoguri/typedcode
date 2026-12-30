/**
 * 実行ボタンがターミナルに打つコマンド行 (#1628) を作る純粋関数。`gcc … main.c -o main && ./main` の 1 行に、実際に使う
 * 指定を全部書く。打った行と同じ経路 (`ShellSession`) で動くので、ここに無い指定で動きが変わることは無い。
 */

import { isCSourcePath } from '../executors/files/programSources.js';

/** 警告を出す指定。入門の授業で最初に教える `-Wall` だけにし、行を短くする */
const FLAGS: readonly string[] = ['-Wall'];

/** 引用符の要らない文字だけの単語 */
const PLAIN_WORD = /^[\p{L}\p{M}\p{N}_@%+=:,./-]+$/u;

/** 1 つの単語として読まれる形にする (`parseCommandLine` の逆) */
export function quoteWord(text: string): string {
  return PLAIN_WORD.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;
}

/** 入口のファイル名から決める、できるプログラムの名前 (`main.c` なら `main`) */
export function programNameOf(entryPath: string): string {
  return entryPath.replace(/\.c$/, '');
}

/**
 * 入口と一緒にコンパイルするファイル (`.h` は `#include` でたどるので並べない) と、プログラムの引数から 1 行を作る。
 * 端末に見せられない文字 (改行・制御文字) が入っていれば null
 */
export function compileAndRunLine(
  entryPath: string,
  otherPaths: readonly string[],
  args: readonly string[]
): string | null {
  const program = programNameOf(entryPath);
  const sources = [entryPath, ...otherPaths.filter(isCSourcePath)].map(asFile);
  const build = ['gcc', ...FLAGS, ...sources, '-o', asFile(program)];
  const line = `${build.map(quoteWord).join(' ')} && ${[`./${program}`, ...args].map(quoteWord).join(' ')}`;
  return /\p{Cc}/u.test(line) ? null : line;
}

/** gcc がオプション (`-`) や引数のファイル (`@`) と読む名前に `./` を付ける */
function asFile(name: string): string {
  return /^[-@]/.test(name) ? `./${name}` : name;
}
