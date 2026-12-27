/**
 * ファイル名で開く (`QuickOpen.ts`) の、打った文字での絞り込みと並び (#1512)。
 *
 * VS Code と同じく、空白で区切った語のそれぞれが、順番どおりに文字を含んでいれば候補に残す (`utl` で `util.h`)。続けて含むものを
 * 先にし、ファイル名・問題のタイトルに含むものを、フォルダの名前にだけ含むものより先にする。
 */

import { workspaceBasename } from '../workspace/paths.js';

export interface FileChoice {
  readonly path: string;
  /** 問題のタイトル */
  readonly title?: string;
}

const fold = (text: string): string => text.normalize('NFKC').toLowerCase();

function includesInOrder(text: string, word: string): boolean {
  let at = 0;
  for (const char of word) {
    at = text.indexOf(char, at);
    if (at < 0) return false;
    at += char.length;
  }
  return true;
}

/** 小さいほど良い一致。含まなければ undefined */
function rank(word: string, names: readonly string[], path: string): number | undefined {
  if (names.some((name) => name.startsWith(word))) return 0;
  if (names.some((name) => name.includes(word))) return 1;
  if (path.includes(word)) return 2;
  if (names.some((name) => includesInOrder(name, word))) return 3;
  return includesInOrder(path, word) ? 4 : undefined;
}

/** `query` に合うファイル。良い一致が先で、同じ良さなら元の並び */
export function filterFiles(choices: readonly FileChoice[], query: string): FileChoice[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return choices
    .flatMap((choice) => {
      const names = [workspaceBasename(choice.path), ...(choice.title === undefined ? [] : [choice.title])].map(fold);
      const ranks = words.map((word) => rank(word, names, fold(choice.path)));
      if (ranks.includes(undefined)) return [];
      return [{ choice, score: ranks.reduce<number>((sum, value) => sum + (value ?? 0), 0) }];
    })
    .sort((a, b) => a.score - b.score)
    .map(({ choice }) => choice);
}
