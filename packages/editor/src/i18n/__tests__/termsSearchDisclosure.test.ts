/**
 * 利用規約の「記録される情報」と「取得する情報について」に、検索語と置換の文字列があることの検査 (#1143)。
 *
 * 検索と置換の文字列は `searchPerformed` / `replacePerformed` として証明に残る。コードに入らなかった検索語まで残るので、
 * 「エディタに入力したコードの内容」だけでは案内が足りない。index.html の静的な同文 (JS が走る前に見える ja の文) が
 * ja の値とずれていないことも確かめる。
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { en } from '../translations/en';
import { ja } from '../translations/ja';

const ITEMS = ['operationLogSearch', 'privacyTypedContent'] as const;
const indexHtml = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');

describe.each(ITEMS)('terms.%s', (item) => {
  it('names the search text and the replacement text in ja', () => {
    expect(ja.terms[item]).toContain('検索語と置換の文字列');
  });

  it('names the search text and the replacement text in en', () => {
    expect(en.terms[item]).toContain('search text and replacement text');
  });

  it('is shown in the static terms of index.html with the same text as ja', () => {
    expect(indexHtml).toContain(`<li data-i18n="terms.${item}">${ja.terms[item]}</li>`);
  });
});
