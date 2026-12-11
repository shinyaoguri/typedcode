/**
 * export ZIP の README の撮影の説明の固定。
 *
 * 画質の数値を書き写すと、`ScreenCaptureService` の値を変えたときに食い違う (実際に「60%」のまま残っていた)。
 * 画質は数値で書かず、契機は実装が記録する `captureType` の値で書く。
 */

import { describe, expect, it } from 'vitest';
import { generateReadmeEn } from '../readme-template-en.js';
import { generateReadmeJa } from '../readme-template-ja.js';

const params = {
  timestamp: '2026-01-01T00:00:00.000Z',
  totalFiles: 1,
  totalScreenshots: 2,
  sourceFiles: ['main.ts'],
  proofFiles: ['proof.json'],
};

describe('README のスクリーンショットの説明', () => {
  it.each([
    ['ja', generateReadmeJa],
    ['en', generateReadmeEn],
  ])('%s: JPEG の画質を数値で書かず、離脱と復帰の撮影を説明する', (_locale, generate) => {
    const readme = generate(params);
    const jpegLines = readme.split('\n').filter((line) => line.includes('JPEG'));
    expect(jpegLines).toHaveLength(2);
    for (const line of jpegLines) expect(line).not.toMatch(/\d/);
    expect(readme).toContain('`focusLost`');
    expect(readme).toContain('`focusRegained`');
  });
});
