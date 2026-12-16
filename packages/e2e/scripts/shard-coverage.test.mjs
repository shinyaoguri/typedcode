/**
 * shard-coverage.mjs のテスト (#1037)。CI の E2E を deploy.yml の job `e2e-shard` のとおりに分割したとき、
 * 全 shard を合わせると分割なしの通常 E2E と同じテストが各 1 回ずつ現れる (欠落も重複も無い) ことを、
 * 実物の deploy.yml を読んで `playwright test --list` で確かめる。
 *
 * `--list` は webServer も globalSetup も起動せず、ブラウザも要らない (数秒で終わる)。
 * 実行: `node --test packages/e2e/scripts/shard-coverage.test.mjs` (CI は deploy.yml の check job が回す)。
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { EXCLUDED_TAGS, listedTests, multisetDiff, parseE2eShardJob } from './shard-coverage.mjs';

const E2E_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = join(E2E_DIR, '..', '..');
// npx は手元に無い版を落としてくることがあるので、ワークスペースに入っている CLI を直接呼ぶ
const PLAYWRIGHT = join(REPO_ROOT, 'node_modules', '.bin', 'playwright');

/**
 * 手元と CI で一覧が変わらないよう、config の分岐に効く環境変数を外す
 * (CI は retries / reporter / forbidOnly、SHOTS / NIGHTLY / BENCH はタグの除外、WEBKIT は WebKit の project の追加、
 * PLAYWRIGHT_JSON_OUTPUT_* は json reporter の出力先を stdout 以外へ向ける)。
 */
function listEnv() {
  const env = { ...process.env };
  for (const key of [
    'CI',
    'SHOTS',
    'NIGHTLY',
    'BENCH',
    'WEBKIT',
    'PLAYWRIGHT_JSON_OUTPUT_FILE',
    'PLAYWRIGHT_JSON_OUTPUT_NAME',
  ]) {
    delete env[key];
  }
  return env;
}

/** `playwright test --list --reporter=json` を args 付きで回し、テストの一覧を返す。 */
async function listTests(args) {
  const { stdout } = await promisify(execFile)(PLAYWRIGHT, ['test', '--list', '--reporter=json', ...args], {
    cwd: E2E_DIR,
    env: listEnv(),
    maxBuffer: 64 * 1024 * 1024,
  });
  const report = JSON.parse(stdout);
  assert.deepEqual(report.errors ?? [], [], `playwright --list ${args.join(' ')} reported errors`);
  return listedTests(report);
}

const format = (entries) => entries.map(({ id, count }) => `  ${id} (x${count})`).join('\n');

test('the e2e-shard shards together list every test of the unsharded E2E exactly once', {
  timeout: 120_000,
}, async () => {
  const { total, extraArgs } = parseE2eShardJob(readFileSync(join(REPO_ROOT, '.github/workflows/deploy.yml'), 'utf8'));
  const [whole, ...shards] = await Promise.all([
    listTests(extraArgs),
    ...Array.from({ length: total }, (_, i) => listTests([...extraArgs, `--shard=${i + 1}/${total}`])),
  ]);

  assert.ok(whole.length > 0, 'the unsharded E2E lists no test');
  shards.forEach((shard, i) => {
    assert.ok(shard.length > 0, `shard ${i + 1}/${total} lists no test`);
  });

  const { missing, extra } = multisetDiff(
    whole.map((t) => t.id),
    shards.flat().map((t) => t.id)
  );
  assert.ok(
    missing.length === 0 && extra.length === 0,
    `the ${total} shards do not cover the unsharded E2E exactly once` +
      (missing.length ? `\nmissing from the shards:\n${format(missing)}` : '') +
      (extra.length ? `\nlisted more often than unsharded:\n${format(extra)}` : '')
  );

  const tagged = whole.filter((t) => EXCLUDED_TAGS.some((tag) => t.id.includes(tag) || t.tags.includes(tag)));
  assert.deepEqual(
    tagged.map((t) => t.id),
    [],
    `the CI E2E must not include ${EXCLUDED_TAGS.join(' / ')} tests`
  );

  // WebKit は WEBKIT=1 のときだけ (毎晩の e2e-nightly.yml)。PR ゲートの shard は WebKit を入れない (#1048)
  const webkit = whole.filter((t) => !t.id.startsWith('chromium › ') || t.id.includes('seb-webkit.spec.ts'));
  assert.deepEqual(
    webkit.map((t) => t.id),
    [],
    'the CI E2E must run only in Chromium, without the WebKit-only spec'
  );
});

test('multisetDiff reports nothing when the shards match the unsharded list', () => {
  assert.deepEqual(multisetDiff(['a', 'b', 'b'], ['b', 'a', 'b']), { missing: [], extra: [] });
});

test('multisetDiff names a test that no shard lists', () => {
  assert.deepEqual(multisetDiff(['a', 'b', 'c'], ['a', 'c']), { missing: [{ id: 'b', count: 1 }], extra: [] });
});

test('multisetDiff names a test that the shards list more often than the unsharded run', () => {
  assert.deepEqual(multisetDiff(['a', 'b'], ['a', 'b', 'b']), { missing: [], extra: [{ id: 'b', count: 1 }] });
  assert.deepEqual(multisetDiff(['b', 'b'], ['b']), { missing: [{ id: 'b', count: 1 }], extra: [] });
});

test('listedTests names each test by project, file and nested titles, counting repeats', () => {
  const spec = (title, tags = []) => ({
    title,
    file: 'x.spec.ts',
    tags,
    tests: [{ projectName: 'chromium' }],
  });
  const report = {
    suites: [
      {
        title: 'x.spec.ts',
        specs: [spec('top')],
        suites: [
          { title: 'group', specs: [spec('inner @nightly', ['@nightly']), spec('inner @nightly', ['@nightly'])] },
        ],
      },
    ],
  };
  assert.deepEqual(listedTests(report), [
    { id: 'chromium › x.spec.ts › top', tags: [] },
    { id: 'chromium › x.spec.ts › group › inner @nightly', tags: ['@nightly'] },
    { id: 'chromium › x.spec.ts › group › inner @nightly', tags: ['@nightly'] },
  ]);
});

const SAMPLE_YML = [
  'jobs:',
  '  check:',
  '    steps:',
  '      - run: npm run test -w @typedcode/e2e -- --shard=1/9',
  '  e2e-shard:',
  '    strategy:',
  '      matrix:',
  '        shard: [1, 2, 3]',
  '    steps:',
  '      - name: Run E2E',
  '        run: npm run test -w @typedcode/e2e -- --shard=${{ matrix.shard }}/${{ strategy.job-total }}',
  '',
  '      # comment',
  '      - name: Run production-build smoke',
  '        if: matrix.shard == 1',
  '        run: npm run test:build -w @typedcode/e2e -- --output test-results-build',
  '        env:',
  '          X: "1"',
  '',
  '  # next job',
  '  e2e:',
  '    steps:',
  '      - run: echo',
].join('\n');

test('parseE2eShardJob reads the shard count and the extra Playwright arguments of the e2e-shard job', () => {
  assert.deepEqual(parseE2eShardJob(SAMPLE_YML), { total: 3, extraArgs: [] });
  const parallel = SAMPLE_YML.replace('shard: [1, 2, 3]', 'shard: [1, 2, 3, 4]').replace(
    '-- --shard=${{',
    '-- --fully-parallel --shard=${{'
  );
  assert.deepEqual(parseE2eShardJob(parallel), { total: 4, extraArgs: ['--fully-parallel'] });
});

test('parseE2eShardJob refuses a deploy.yml it cannot read as the expected e2e-shard job', () => {
  assert.throws(() => parseE2eShardJob('jobs:\n  check:\n'), /e2e-shard not found/);
  assert.throws(() => parseE2eShardJob(SAMPLE_YML.replace('shard: [1, 2, 3]', 'shard: [1, 3]')), /1\.\.N/);
  assert.throws(() => parseE2eShardJob(SAMPLE_YML.replace('        shard: [1, 2, 3]\n', '')), /found 0/);
  assert.throws(
    () => parseE2eShardJob(SAMPLE_YML.replace('--shard=${{ matrix.shard }}/${{ strategy.job-total }}', '--shard=1/3')),
    /does not pass/
  );
  assert.throws(
    () => parseE2eShardJob(SAMPLE_YML.replace('        run: npm run test -w @typedcode/e2e', '        run: npm test')),
    /found 0/
  );
  assert.throws(() => parseE2eShardJob(SAMPLE_YML.replace('        if: matrix.shard == 1\n', '')), /only on shard 1/);
});
