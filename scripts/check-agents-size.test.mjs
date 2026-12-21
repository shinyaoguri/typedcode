/**
 * scripts/check-agents-size.mjs (AGENTS.md の結合の大きさの検査 / #1279) の検証。
 *
 * 実行: `node --test scripts/check-agents-size.test.mjs`
 * (`npm run check:fast` と check job の `node --test 'scripts/*.test.mjs'` に自動で乗る)。
 * 純関数 (組と合計) と、一時ディレクトリに組んだ fixture への checkRepo を検証する。
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { MAX_COMBINED_BYTES, checkRepo, computeCombinedSizes } from './check-agents-size.mjs';

const tmpDirs = [];
after(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

/** files: 相対パス → バイト数 の fixture を作り、ルートを返す。 */
function makeFixture(files) {
  const root = mkdtempSync(join(tmpdir(), 'agents-size-'));
  tmpDirs.push(root);
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), 'a'.repeat(bytes));
  }
  return root;
}

describe('computeCombinedSizes', () => {
  it('sums every AGENTS.md from the root down to a nested directory', () => {
    const result = computeCombinedSizes({
      'AGENTS.md': 100,
      'packages/a/AGENTS.md': 20,
      'packages/a/sub/AGENTS.md': 3,
    });
    const sub = result.find((entry) => entry.file === 'packages/a/sub/AGENTS.md');
    assert.equal(sub.total, 123);
    assert.deepEqual(
      sub.chain.map((entry) => entry.path),
      ['AGENTS.md', 'packages/a/AGENTS.md', 'packages/a/sub/AGENTS.md']
    );
  });

  it('measures a root-only pair by the root file alone', () => {
    const [only] = computeCombinedSizes({ 'AGENTS.md': 7 });
    assert.equal(only.total, 7);
  });

  it('does not add sibling packages together', () => {
    const result = computeCombinedSizes({ 'AGENTS.md': 10, 'packages/a/AGENTS.md': 5, 'packages/b/AGENTS.md': 6 });
    assert.equal(result.find((entry) => entry.file === 'packages/a/AGENTS.md').total, 15);
    assert.equal(result.find((entry) => entry.file === 'packages/b/AGENTS.md').total, 16);
  });

  it('skips directories that have no AGENTS.md between the root and the file', () => {
    const [, deep] = computeCombinedSizes({ 'AGENTS.md': 1, 'x/y/z/AGENTS.md': 2 });
    assert.equal(deep.total, 3);
  });
});

describe('checkRepo', () => {
  it('passes when the combined size is one byte under the limit', () => {
    const root = makeFixture({ 'AGENTS.md': 10_000, 'packages/a/AGENTS.md': MAX_COMBINED_BYTES - 1 - 10_000 });
    const { over } = checkRepo(root, ['AGENTS.md', 'packages/a/AGENTS.md']);
    assert.deepEqual(over, []);
  });

  it('fails when the combined size is exactly the limit', () => {
    const root = makeFixture({ 'AGENTS.md': 10_000, 'packages/a/AGENTS.md': MAX_COMBINED_BYTES - 10_000 });
    const { over } = checkRepo(root, ['AGENTS.md', 'packages/a/AGENTS.md']);
    assert.equal(over.length, 1);
    assert.equal(over[0].file, 'packages/a/AGENTS.md');
    assert.equal(over[0].total, MAX_COMBINED_BYTES);
  });

  it('measures nested AGENTS.md files by the sum of all three levels', () => {
    const root = makeFixture({
      'AGENTS.md': 10_000,
      'packages/a/AGENTS.md': 10_000,
      'packages/a/sub/AGENTS.md': 12_768,
    });
    const { over } = checkRepo(root, ['AGENTS.md', 'packages/a/AGENTS.md', 'packages/a/sub/AGENTS.md']);
    assert.deepEqual(
      over.map((entry) => entry.file),
      ['packages/a/sub/AGENTS.md']
    );
  });

  it('flags a root-only pair that reaches the limit by itself', () => {
    const root = makeFixture({ 'AGENTS.md': MAX_COMBINED_BYTES });
    assert.equal(checkRepo(root, ['AGENTS.md']).over.length, 1);
  });

  it('does not flag a sibling package because of another sibling being large', () => {
    const root = makeFixture({
      'AGENTS.md': 1_000,
      'packages/big/AGENTS.md': MAX_COMBINED_BYTES,
      'packages/small/AGENTS.md': 1_000,
    });
    const { over } = checkRepo(root, ['AGENTS.md', 'packages/big/AGENTS.md', 'packages/small/AGENTS.md']);
    assert.deepEqual(
      over.map((entry) => entry.file),
      ['packages/big/AGENTS.md']
    );
  });

  it('counts bytes rather than characters for multibyte text', () => {
    const root = mkdtempSync(join(tmpdir(), 'agents-size-'));
    tmpDirs.push(root);
    // 'あ' は UTF-8 で 3 バイト。10,923 文字 = 32,769 バイトだが文字数なら上限未満
    writeFileSync(join(root, 'AGENTS.md'), 'あ'.repeat(10_923));
    assert.equal(checkRepo(root, ['AGENTS.md']).over.length, 1);
  });
});
