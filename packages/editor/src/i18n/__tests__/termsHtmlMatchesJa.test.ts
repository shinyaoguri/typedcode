// @vitest-environment happy-dom
/**
 * index.html の利用規約の静的な文が、ja.ts の `terms` と一致すること (#1196)。
 *
 * 翻訳が当たる前 (JS が走る前) や当たらなかったときに見える文なので、実際の記録と違う説明が出ないように、
 * `data-i18n="terms.*"` と `data-i18n-html="terms.*"` の文を ja の値と比べる。空白と改行は正規化する。
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ja } from '../translations/ja';

const indexHtml = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../index.html'), 'utf8');
const normalize = (s: string): string => s.replace(/\s+/g, ' ').trim();

const doc = new DOMParser().parseFromString(indexHtml.replace(/<link\b[^>]*>/g, ''), 'text/html');
const jaTerms = ja.terms as Record<string, string>;

/** ja の値を同じパーサを通して、タグを残した形に揃える。 */
function parsedHtml(value: string): string {
  const el = doc.createElement('div');
  el.innerHTML = value;
  return normalize(el.innerHTML);
}

describe('index.html の利用規約の文が ja.ts の terms と一致する (#1196)', () => {
  const textEls = [...doc.querySelectorAll('[data-i18n^="terms."]')];
  const htmlEls = [...doc.querySelectorAll('[data-i18n-html^="terms."]')];

  it('対象の要素が見つかる', () => {
    expect(textEls.length).toBeGreaterThan(0);
    expect(htmlEls.length).toBeGreaterThan(0);
  });

  it('data-i18n: 文が ja の値と同じ', () => {
    const mismatches = textEls
      .map((el) => {
        const key = (el.getAttribute('data-i18n') as string).slice('terms.'.length);
        return { key, html: normalize(el.textContent ?? ''), ja: normalize(jaTerms[key] ?? '(キー無し)') };
      })
      .filter((m) => m.html !== m.ja);
    expect(mismatches).toEqual([]);
  });

  it('data-i18n-html: タグを残した文が ja の値と同じ', () => {
    const mismatches = htmlEls
      .map((el) => {
        const key = (el.getAttribute('data-i18n-html') as string).slice('terms.'.length);
        return { key, html: normalize(el.innerHTML), ja: parsedHtml(jaTerms[key] ?? '(キー無し)') };
      })
      .filter((m) => m.html !== m.ja);
    expect(mismatches).toEqual([]);
  });

  it('マウスの間隔は、index.html も ja も 100 ミリ秒', () => {
    expect(jaTerms.operationLogMouse).toContain('100ミリ秒');
    const el = doc.querySelector('[data-i18n="terms.operationLogMouse"]');
    expect(el?.textContent).toContain('100ミリ秒');
  });
});
