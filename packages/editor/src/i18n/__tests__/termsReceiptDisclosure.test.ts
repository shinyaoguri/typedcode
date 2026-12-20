/**
 * 利用規約の「ハッシュチェーンと証明」に、サーバーの署名を受け取ったことを記録するとあることの検査 (#1147)。
 *
 * 受け取りは利用者の操作ではないので、操作の一覧ではなく仕組みの説明に書く。index.html の静的な同文 (JS が走る前に
 * 見える ja の文) が ja の値とずれていないことも確かめる。
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { en } from '../translations/en';
import { ja } from '../translations/ja';

const indexHtml = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');

describe('terms.hashChainCheckpoint', () => {
  it('says in both languages that receiving a server signature is recorded', () => {
    expect(ja.terms.hashChainCheckpoint).toContain('サーバーの署名を受け取ると、受け取ったことも記録します');
    expect(en.terms.hashChainCheckpoint).toContain('a server signature is received, its receipt is recorded');
  });

  it('is shown in the static terms of index.html with the same text as ja', () => {
    expect(indexHtml).toContain(`<li data-i18n="terms.hashChainCheckpoint">${ja.terms.hashChainCheckpoint}</li>`);
  });
});
