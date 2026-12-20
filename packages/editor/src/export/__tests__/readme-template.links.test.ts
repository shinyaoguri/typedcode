/**
 * export ZIP の README の GitHub へのリンクの固定 (#1239)。
 *
 * README は ZIP を受け取った人が開くので、リンク先が違うと関係のないアカウントのページへ案内してしまう。
 */

import { describe, expect, it } from 'vitest';
import { generateReadmeEn } from '../readme-template-en.js';
import { generateReadmeJa } from '../readme-template-ja.js';

const params = {
  timestamp: '2026-01-01T00:00:00.000Z',
  totalFiles: 1,
  totalScreenshots: 1,
  sourceFiles: ['main.c'],
  proofFiles: ['main_proof.json'],
  problemFiles: ['main_problem.md'],
};

describe('links in the README of an exported ZIP (#1239)', () => {
  it.each([
    ['ja', generateReadmeJa],
    ['en', generateReadmeEn],
  ])('%s: every GitHub link points to this repository', (_locale, generate) => {
    const repositories = [...generate(params).matchAll(/github\.com\/([\w.-]+\/[\w.-]+)/g)].map((match) => match[1]);

    expect([...new Set(repositories)]).toEqual(['shinyaoguri/typedcode']);
  });
});
