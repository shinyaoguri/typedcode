/**
 * vitest のワーカーで、カバレッジの計測が始まる前に `@noble/hashes` の関数を 1 回ずつ動かしておく (#1352)。
 *
 * V8 のカバレッジ (`Profiler.startPreciseCoverage` の `detailed: true`) は、計測を始めた後にコンパイルした関数すべてに
 * ブロックごとの計数を埋め込む。集計から外す `node_modules` の中も例外ではない。PoSW の検証は 1 イベントで SHA-256 を
 * 何千回も回すので、この計数だけで約 9 倍遅くなり、CI の test job の時間の大半を占めていた。
 * 計測の前にコンパイルを済ませた関数には計数が入らないので、ここで先に動かす。集計の対象 (`packages/<名>/src`) は
 * 計測が始まってから読み込まれるので、カバレッジの値は変わらない。
 *
 * 各 `packages/<名>/vitest.config.ts` の `execArgv` が `--import` で読む。効いていることは `vitest-warm-hash.test.mjs` が見る。
 */

import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// テストと同じ実体を温めるため、依存を宣言している shared から解決する
const { resolve } = createRequire(new URL('../packages/shared/package.json', import.meta.url));
const load = (name) => import(pathToFileURL(resolve(`@noble/hashes/${name}.js`)).href);

const [{ sha256 }, { argon2id }, { bytesToHex, hexToBytes, utf8ToBytes }] = await Promise.all([
  load('sha2'),
  load('argon2'),
  load('utils'),
]);

// 2 ブロックにまたがる長さと、末尾の詰め物が次のブロックへあふれる長さの両方を通す
for (const length of [64, 120]) sha256(new Uint8Array(length));
hexToBytes(bytesToHex(utf8ToBytes('warm')));
argon2id(new Uint8Array(8), new Uint8Array(16), { t: 1, m: 8, p: 1 });
