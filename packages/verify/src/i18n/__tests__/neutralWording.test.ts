/**
 * verify の画面の文言に、書いた人を疑う言葉を使わない (#1441)。
 *
 * 言ってよいのは確かめた事実 (合わない・入っていない・確かめられない) まで。ja / en の全部の文言を走査する。
 * 「不正の認定ではありません」のように、その読み方を打ち消す文だけは使ってよい。
 */

import { describe, expect, it } from 'vitest';
import { en } from '../translations/en';
import { ja } from '../translations/ja';

function leaves(tree: unknown, prefix = ''): Array<[string, string]> {
  if (typeof tree === 'string') return [[prefix, tree]];
  if (tree === null || typeof tree !== 'object') return [];
  return Object.entries(tree).flatMap(([k, v]) => leaves(v, prefix ? `${prefix}.${k}` : k));
}

const LOCALES = {
  ja: {
    tree: ja,
    accusing:
      /捏造|ねつ造|偽造|疑い|疑惑|疑わし|怪し|不正|不審|剥ぎ取|改竄|改ざん|流用|盗用|なりすま|カンニング|違反|異常|不自然/g,
    denials: /不正の認定では|不正を意味しません|改ざんではありません|改ざんは検出されていません/g,
  },
  en: {
    tree: en,
    accusing:
      /suspicio|suspect|fraud|forg(?:e|ing)|fabricat|tamper|cheat|misconduct|stripped|plagiari|violation|abnormal|anomal|unnatural|dishonest/gi,
    denials: /not (?:content )?tampering|no tampering was found|not a finding of misconduct|does not mean misconduct/gi,
  },
} as const;

describe('the wording of the verify screen', () => {
  it.each(Object.entries(LOCALES))('never accuses the author in %s', (_locale, { tree, accusing, denials }) => {
    const found = leaves(tree).flatMap(([key, text]) => {
      // 差し込みの変数名 (`${tampered}`) は画面に出ない
      const words = text
        .replace(/\$\{\w+\}/g, '')
        .replace(denials, '')
        .match(accusing);
      return words ? [`${key}: ${words.join(', ')}`] : [];
    });
    expect(found).toEqual([]);
  });

  it.each([
    ['ja', '捏造の余地があります'],
    ['ja', '不正の疑い'],
    ['en', 'Suspicious timing pattern'],
    ['en', 'The proof was tampered with'],
  ] as const)('would catch the wording it replaced (%s: %s)', (locale, text) => {
    expect(text.replace(LOCALES[locale].denials, '')).toMatch(new RegExp(LOCALES[locale].accusing.source, 'i'));
  });
});
