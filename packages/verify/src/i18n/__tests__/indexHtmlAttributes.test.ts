// @vitest-environment happy-dom
/**
 * index.html の静的な属性の翻訳 (#736)
 *
 * 数の見出しが表示言語の訳で出ることも見る (#1442)。
 *
 * 名前 (`aria-label`) を `data-i18n-aria` で翻訳する要素が、表示言語の訳で名前を持つことを確かめる。
 * index.html の本文をそのまま読み、`updateDOMTranslations` (shared の `createDOMUpdater`) を ja / en で当てる。
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SupportedLocale } from '@typedcode/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { getI18n, updateDOMTranslations } from '../index';
import { en } from '../translations/en';
import { ja } from '../translations/ja';

// happy-dom の環境では URL が happy-dom のものになり file: を readFileSync に渡せないので、パスに直して読む
const indexHtml = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../index.html'), 'utf8');
/** body の中身。script は読まない (happy-dom はモジュールの読み込みを無効にしていて、読もうとすると例外を出す) */
const indexBody = (indexHtml.match(/<body[^>]*>([\s\S]*)<\/body>/)?.[1] ?? '').replace(
  /<script[\s\S]*?<\/script>/g,
  ''
);
const dictionaries = { ja, en } as const;

/** index.html の body を読み込み、指定の表示言語で属性を翻訳する */
function renderIn(locale: SupportedLocale): void {
  document.body.innerHTML = indexBody;
  getI18n().setLocale(locale);
  updateDOMTranslations();
}

describe('index.html attribute translations', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it.each(['ja', 'en'] as const)('the playback seekbar is named in the %s display language', (locale) => {
    renderIn(locale);
    expect(document.getElementById('seekbar-slider')?.getAttribute('aria-label')).toBe(
      dictionaries[locale].seekbar.position
    );
  });

  it.each([
    ['ja', ['イベント', '時間', '速さ']],
    ['en', ['Events', 'Time', 'Speed']],
  ] as const)(
    'the figures of the writing section are labelled in the %s display language (#1442)',
    (locale, labels) => {
      renderIn(locale);
      expect([...document.querySelectorAll('#result-stats .result-stat-label')].map((el) => el.textContent)).toEqual(
        labels
      );
    }
  );

  it.each([
    ['ja', '申告'],
    ['en', 'self-reported'],
  ] as const)(
    'the exam language row label says the check is against a self-reported value in %s (#911)',
    (locale, word) => {
      renderIn(locale);
      const label = document.querySelector('#exam-language-row .result-row-label');
      expect(label?.textContent).toContain(word);
    }
  );
});
