/**
 * runner のページの URL (#897)。Vite のビルドは `define` で `?v=` 付きの URL を入れ、それが無い実行 (ユニットテスト)
 * では版の無いディレクトリの URL になる。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { RUNNER_PAGE_DIRS, runnerPageUrl } from '../deliveryPaths.js';

const g = globalThis as { __TC_RUNNER_PAGES__?: unknown };

afterEach(() => {
  delete g.__TC_RUNNER_PAGES__;
});

describe('runnerPageUrl', () => {
  it('falls back to the runner directory when the build did not define the URLs', () => {
    expect(runnerPageUrl('js')).toBe(`/${RUNNER_PAGE_DIRS.js}/`);
    expect(runnerPageUrl('python')).toBe(`/${RUNNER_PAGE_DIRS.python}/`);
  });

  it('uses the versioned URL the build defined', () => {
    g.__TC_RUNNER_PAGES__ = { js: '/runner/js/?v=1', python: '/runner/python/?v=2' };
    expect([runnerPageUrl('js'), runnerPageUrl('python')]).toEqual(['/runner/js/?v=1', '/runner/python/?v=2']);
  });
});
