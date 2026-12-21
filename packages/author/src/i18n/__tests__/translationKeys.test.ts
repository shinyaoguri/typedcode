/**
 * author の ja / en 翻訳のキー集合の一致と、コードが参照するキーの存在 (#807)
 *
 * `TranslationKeys` の型は入れ子のキーの欠落・余分を `npm run typecheck` で捕まえるが、型の先頭に
 * 動的アクセス用の索引シグネチャ (`[key: string]: unknown`) があるため、**片方の言語にだけある最上位の
 * 名前空間**は型を通ってしまう。また型は値が空文字であることを止めない (画面に何も出ない)。
 * author は editor の翻訳から使うキーだけを写して持つので、コードが `t('...')` で読むキーを写し忘れても
 * (キー自体がそのまま画面に出るだけで) 型は通る。ここではその 3 つの穴を、ネストを平坦化したキー集合と
 * 葉の値、ソースの文字列リテラルで検査する。文言そのものは比べない。
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { en } from '../translations/en';
import { ja } from '../translations/ja';

/** 入れ子の翻訳オブジェクトを `a.b.c` 形式のキーと葉の値の組に平坦化する。 */
function flatten(tree: unknown, prefix = ''): Array<[string, unknown]> {
  if (tree === null || typeof tree !== 'object') return [[prefix, tree]];
  return Object.entries(tree).flatMap(([k, v]) => flatten(v, prefix ? `${prefix}.${k}` : k));
}

const locales = { ja, en };

describe('author translations', () => {
  it('ja and en define exactly the same set of flattened keys', () => {
    const jaKeys = new Set(flatten(ja).map(([k]) => k));
    const enKeys = new Set(flatten(en).map(([k]) => k));
    expect(
      [...jaKeys].filter((k) => !enKeys.has(k)),
      'keys only in ja'
    ).toEqual([]);
    expect(
      [...enKeys].filter((k) => !jaKeys.has(k)),
      'keys only in en'
    ).toEqual([]);
  });

  it.each(Object.entries(locales))('every %s leaf is a non-empty string', (_locale, tree) => {
    const bad = flatten(tree)
      .filter(([, v]) => typeof v !== 'string' || v.trim() === '')
      .map(([k]) => k);
    expect(bad).toEqual([]);
  });

  it('every key the source reads as a string literal exists in the translations', () => {
    const SRC = join(dirname(fileURLToPath(import.meta.url)), '../..');
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? e.name === '__tests__'
            ? []
            : files(join(dir, e.name))
          : e.name.endsWith('.ts')
            ? [join(dir, e.name)]
            : []
      );
    const defined = new Set(flatten(ja).map(([k]) => k));
    const referenced = files(SRC).flatMap((file) =>
      [
        ...readFileSync(file, 'utf8').matchAll(
          /'((?:author|beta|common|feature|settings|notifications|problemExamples)\.[A-Za-z0-9_.]+)'/g
        ),
      ].map((m) => m[1] as string)
    );
    // 少なすぎるときは、この検査が何も読んでいない (正規表現かディレクトリの取り違え)
    expect(referenced.length).toBeGreaterThan(100);
    expect([...new Set(referenced)].filter((k) => !defined.has(k))).toEqual([]);
  });
});
