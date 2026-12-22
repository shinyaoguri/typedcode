/**
 * 言語の定義のうち、p5.js (#1295) が JavaScript と分けるもの・共有するもの。
 */

import { describe, expect, it } from 'vitest';
import { getLanguageFromExtension } from '@typedcode/shared';
import { getLanguageDefinition, monacoLanguageOf } from '../SupportedLanguages.js';

describe('p5.js language definition (#1295)', () => {
  it('is highlighted as JavaScript while every other language keeps its own Monaco id', () => {
    expect(['p5js', 'javascript', 'c', 'unknown'].map(monacoLanguageOf)).toEqual([
      'javascript',
      'javascript',
      'c',
      'unknown',
    ]);
  });

  it('is saved as .js, and a .js file still means JavaScript', () => {
    expect(getLanguageDefinition('p5js')?.fileExtension).toBe('js');
    expect(getLanguageFromExtension('sketch.js')).toBe('javascript');
  });
});
