/**
 * 授業の答案 ZIP のフォルダから、署名チェックポイントの間隔ごとの疎の割合を集計する入口 (#1649。#1332 の準備)。
 * `npm run --silent report:cadence -w @typedcode/e2e -- <フォルダ>`
 *
 * 読むだけで、何も書き出さず、どこにも送信しない。出すのは件数と割合だけ。使い方と読み方は packages/e2e/docs/cadence-report.md。
 * 終了コード: 0 = 集計できた / 1 = 集計できる記録が無い / 2 = 引数の誤り・フォルダを読めない。
 */

import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { formatCadenceReport } from './cadenceReport.js';
import { collectStats } from './cadenceStats.js';

/** `npm run -w` は cwd をパッケージに移す。フォルダは打った場所からの相対パスとして読む */
const invokedFrom = process.env.INIT_CWD ?? process.cwd();

const USAGE = '使い方: npm run --silent report:cadence -w @typedcode/e2e -- <答案 ZIP の入ったフォルダ>';

/** フォルダの下の ZIP を全部挙げる。macOS が ZIP の展開で作る `._*` は中身が ZIP ではないので除く */
function findZips(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.zip$/i.test(entry.name) && !entry.name.startsWith('._'))
    .map((entry) => join(entry.parentPath, entry.name));
}

async function main(args: string[]): Promise<number> {
  const [folder] = args;
  if (args.length !== 1 || !folder || folder.startsWith('-')) {
    console.error(USAGE);
    return 2;
  }
  let paths: string[];
  try {
    paths = findZips(resolve(invokedFrom, folder));
  } catch (error) {
    // エラーの文はパスを含むので、コードだけを出す
    console.error(`フォルダを読めません (${(error as NodeJS.ErrnoException).code ?? '不明'})`);
    return 2;
  }
  const stats = await collectStats(paths.map((path) => () => readFile(path)));
  console.log(formatCadenceReport(stats));
  return stats.records.counted > 0 ? 0 : 1;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  // 道具の不具合。例外の文は答案の中身を含みうるので、種類と、この道具の中の場所だけを出す
  const { name, stack } = error instanceof Error ? error : { name: '不明', stack: undefined };
  const frames = (stack ?? '').split('\n').filter((line) => /^\s+at .*:\d+:\d+\)?$/.test(line));
  console.error([`集計の途中で止まりました (${name})`, ...frames].join('\n'));
  process.exitCode = 3;
}
