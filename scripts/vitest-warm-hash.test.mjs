/**
 * scripts/vitest-warm-hash.mjs (#1352) が効いていることの検証。実行: `node --test scripts/vitest-warm-hash.test.mjs`
 *
 * 時間は測らない (CI の機械の速さで揺れる)。遅さの原因である「V8 が `@noble/hashes` の関数にブロックごとの計数を入れたか」を、
 * vitest のカバレッジと同じ設定の計測で直接見る。
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const WARM = new URL('./vitest-warm-hash.mjs', import.meta.url).href;
const PACKAGES = new URL('../packages/', import.meta.url);

/** @vitest/coverage-v8 と同じ引数で計測しながら hash を動かし、ブロックごとの計数が入った noble の関数の名前を出す */
const PROBE = `
import inspector from 'node:inspector/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const session = new inspector.Session();
session.connect();
await session.post('Profiler.enable');
await session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
const { resolve } = createRequire(${JSON.stringify(new URL('shared/package.json', PACKAGES).href)});
const load = (name) => import(pathToFileURL(resolve('@noble/hashes/' + name + '.js')).href);
const { sha256 } = await load('sha2');
const { argon2id } = await load('argon2');
for (const length of [0, 55, 64, 120, 1000]) sha256(new Uint8Array(length));
argon2id(new Uint8Array(8), new Uint8Array(16), { t: 1, m: 8, p: 1 });
const { result } = await session.post('Profiler.takePreciseCoverage');
const counted = result
  .filter(({ url }) => url.includes('/@noble/hashes/'))
  .flatMap(({ functions }) => functions)
  .filter(({ isBlockCoverage, ranges }) => isBlockCoverage && ranges[0].count > 0)
  .map(({ functionName }) => functionName);
console.log(JSON.stringify(counted));
`;

function countedFunctions(...execArgv) {
  const args = [...execArgv, '--input-type=module', '--eval', PROBE];
  return JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8' }));
}

describe('vitest-warm-hash', () => {
  it('keeps the block counters of V8 coverage out of every hash function that the tests run', () => {
    assert.deepEqual(countedFunctions(`--import=${WARM}`), []);
  });

  it('is needed: without it, V8 counts the blocks of the SHA-256 compression function', () => {
    assert.ok(countedFunctions().includes('process'));
  });

  it('is loaded by the vitest config of every package that depends on shared or verifier', () => {
    const missing = readdirSync(PACKAGES).filter((name) => {
      const config = new URL(`${name}/vitest.config.ts`, PACKAGES);
      if (!existsSync(config)) return false;
      const { dependencies, devDependencies } = JSON.parse(
        readFileSync(new URL(`${name}/package.json`, PACKAGES), 'utf8')
      );
      const all = { ...dependencies, ...devDependencies };
      const hashes = name === 'shared' || '@typedcode/shared' in all || '@typedcode/verifier' in all;
      return hashes && !/^\s*execArgv: .*\/scripts\/vitest-warm-hash\.mjs/m.test(readFileSync(config, 'utf8'));
    });
    assert.deepEqual(missing, []);
  });
});
