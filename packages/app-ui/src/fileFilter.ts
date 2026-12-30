/**
 * ファイル名で開く (`quickOpen.ts`) の、打った文字での絞り込みと並び (#1512)。
 *
 * VS Code と同じく、空白で区切った語のそれぞれが、順番どおりに文字を含んでいれば候補に残す (`utl` で `util.h`)。続けて含むものを
 * 先にし、ファイル名・問題のタイトルに含むものを、フォルダの名前にだけ含むものより先にする。
 */

export interface FileChoice {
  /** 区切りは `/` */
  readonly path: string;
  /** ファイル名のほかに探せる名前 (作問画面では問題のタイトル) */
  readonly title?: string;
}

/** フォルダ (無ければ空文字) とファイル名 */
export function splitPath(path: string): { folder: string; name: string } {
  const at = path.lastIndexOf('/');
  return { folder: path.slice(0, Math.max(0, at)), name: path.slice(at + 1) };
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
export function filterFiles<C extends FileChoice>(choices: readonly C[], query: string): C[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return choices
    .flatMap((choice) => {
      const names = [splitPath(choice.path).name, ...(choice.title === undefined ? [] : [choice.title])].map(fold);
      const ranks = words.map((word) => rank(word, names, fold(choice.path)));
      if (ranks.includes(undefined)) return [];
      return [{ choice, score: ranks.reduce<number>((sum, value) => sum + (value ?? 0), 0) }];
    })
    .sort((a, b) => a.score - b.score)
    .map(({ choice }) => choice);
}

/** ファイルを開いた順。何も打っていないときの候補の並びに使う */
export class RecentFiles {
  /** 新しい順 */
  private keys: string[] = [];

  /** 開いた */
  touch(key: string): void {
    this.keys = [key, ...this.keys.filter((other) => other !== key)];
  }

  rename(from: string, to: string): void {
    this.keys = this.keys.map((key) => (key === from ? to : key));
  }

  clear(): void {
    this.keys = [];
  }

  /** 最近開いた順に、開いたことの無いものは後ろに元の並びのまま。今のファイルは最近のうちの最後 (すぐ Enter で 1 つ前に戻れる) */
  sort<T>(items: readonly T[], keyOf: (item: T) => string, current: string | null): T[] {
    const order = this.keys.filter((key) => key !== current);
    if (current !== null) order.push(current);
    const rank = (item: T): number => {
      const at = order.indexOf(keyOf(item));
      return at === -1 ? order.length : at;
    };
    return [...items].sort((a, b) => rank(a) - rank(b));
  }
}
