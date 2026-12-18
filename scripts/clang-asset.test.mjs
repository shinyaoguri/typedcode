import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { brotliDecompressSync } from 'node:zlib';
import { prepare, publish, update } from './clang-asset.mjs';

const webc = Buffer.from('\0webc003demo'.repeat(100));
const asset = prepare('0.1.1', webc);
const ok = {
  status: 200,
  body: asset.bytes,
  headers: {
    'content-encoding': 'br',
    'cache-control': 'public, max-age=31536000, immutable, no-transform',
    'access-control-allow-origin': '*',
    'cf-cache-status': 'HIT',
  },
};

it('prepares a versioned, content-addressed Brotli object and rejects invalid sources', () => {
  assert.deepEqual(brotliDecompressSync(asset.bytes), webc);
  assert.match(asset.url, /\/wasm\/clang-0\.1\.1-[0-9a-f]{16}\.br\.bin$/);
  assert.equal(asset.size, webc.length);
  assert.notEqual(prepare('0.1.2', webc).url, asset.url);
  assert.notEqual(prepare('0.1.1', Buffer.concat([webc, Buffer.of(1)])).url, asset.url);
  assert.throws(() => prepare('0.1.1', Buffer.from('<html>webc')), /webc/);
  assert.throws(() => prepare('../', webc), /version/);
});

it('uploads only on absence and checks the public URL twice, including a cache hit', async () => {
  const calls = [];
  const replies = [{ status: 404 }, { ...ok, headers: { ...ok.headers, 'cf-cache-status': 'MISS' } }, ok];
  await publish(
    asset,
    async (url) => {
      calls.push(url);
      return replies.shift();
    },
    (args) => calls.push(args)
  );
  assert.deepEqual(calls.slice(1), [
    [
      'r2',
      'object',
      'put',
      'typedcode-assets' + new URL(asset.url).pathname,
      '--remote',
      '--pipe',
      '--content-type',
      'application/octet-stream',
      '--content-encoding',
      'br',
      '--cache-control',
      ok.headers['cache-control'],
    ],
    asset.url,
    asset.url,
  ]);
  assert.equal(new URL(calls[0]).pathname, new URL(asset.url).pathname);
  assert.ok(new URL(calls[0]).search);
});

it('leaves existing objects intact and fails closed on inconclusive responses', async () => {
  const noPut = () => assert.fail('unexpected upload');
  await publish(asset, async () => ok, noPut);
  for (const bad of [
    { status: 403 },
    { ...ok, body: Buffer.from('corrupt') },
    ...['content-encoding', 'cache-control', 'access-control-allow-origin', 'cf-cache-status'].map((key) => ({
      ...ok,
      headers: { ...ok.headers, [key]: '' },
    })),
  ]) {
    await assert.rejects(
      publish(asset, async () => bad, noPut),
      /unexpected response/
    );
  }
});

it('switches the version, hash and uncompressed size together only after successful delivery, including same-version repacks', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'clang-asset-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'origins.ts');
  const before =
    "export const CLANG_VERSION = '0.1.1';\nconst CLANG_BR_HASH = 'old';\nexport const CLANG_BUNDLE_SIZE = 1;";
  writeFileSync(file, before);
  const read = () => readFileSync(file, 'utf8');
  await assert.rejects(
    update(asset, file, async () => {
      throw new Error('CDN failed');
    }),
    /CDN failed/
  );
  assert.equal(read(), before);
  await update(asset, file, async () => assert.equal(read(), before));
  assert.equal(read(), before.replace('old', asset.hash).replace('SIZE = 1', `SIZE = ${webc.length}`));
  const next = prepare('0.2.0', Buffer.concat([webc, Buffer.of(2)]));
  await update(next, file, async () => {});
  assert.equal(
    read(),
    before
      .replace('old', next.hash)
      .replace('0.1.1', '0.2.0')
      .replace('SIZE = 1', `SIZE = ${webc.length + 1}`)
  );
  await assert.rejects(
    update(asset, file, async () => writeFileSync(file, 'concurrent edit')),
    /changed during upload/
  );
  assert.equal(read(), 'concurrent edit');
  await assert.rejects(
    update(asset, file, () => assert.fail('unexpected upload')),
    /format/
  );
  // 展開後の大きさ (進捗の分母。#1069) の無い origins.ts は、版とハッシュだけを書き換えずに断る
  writeFileSync(file, "export const CLANG_VERSION = '0.1.1';\nconst CLANG_BR_HASH = 'old';");
  await assert.rejects(
    update(asset, file, () => assert.fail('unexpected upload')),
    /format/
  );
});
