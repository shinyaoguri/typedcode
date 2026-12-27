import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { brotliDecompressSync } from 'node:zlib';
import { parseClangBundle, writeTar } from '../packages/code-runtime/src/executors/c/clangBundle.ts';
import { bundleFromPackage, prepare, publish, update } from './clang-asset.mjs';

const VERSION = '22.0.0-git20695-13';
const llvm = Buffer.concat([Buffer.from('\0asm\x01\0\0\0'), Buffer.from('demo'.repeat(100))]);
const config = { name: 'usr/include/c++/v1/__config', data: Buffer.from('#define _LIBCPP_VERSION 220106') };
const libcxx = { name: 'usr/lib/wasm32-wasip1/libc++.a', data: Buffer.from('!<arch>\n') };
/** 小さな bundle。実物と同じく先頭が llvm.wasm で、C++ の標準ライブラリの在処を持つ */
const bundleOf = (...rest) => writeTar([{ name: 'llvm.wasm', data: llvm }, ...rest]);
const bundle = bundleOf(config, libcxx);
const asset = prepare(VERSION, bundle);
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

it('prepares a versioned, content-addressed Brotli object and rejects invalid versions', () => {
  assert.deepEqual(new Uint8Array(brotliDecompressSync(asset.bytes)), bundle);
  assert.match(asset.url, /\/wasm\/clang-bundle-22\.0\.0-git20695-13-[0-9a-f]{16}\.br\.bin$/);
  assert.equal(asset.size, bundle.length);
  assert.notEqual(prepare('22.0.0-git20695-14', bundle).url, asset.url);
  assert.notEqual(prepare(VERSION, bundleOf(config, libcxx, { name: 'usr/x', data: Buffer.of(1) })).url, asset.url);
  assert.match(prepare('0.1.1', bundle).url, /\/clang-bundle-0\.1\.1-/);
  for (const bad of ['../', '22.0.0-../x', '22.0.0-a/b', '22.0.0-a..b', '22.0', '']) {
    assert.throws(() => prepare(bad, bundle), /version/, bad);
  }
});

it('rejects bundles that the executor could not load as clang with the C++ standard library', () => {
  assert.throws(() => prepare(VERSION, Buffer.from('<html>not a tar</html>')), /tar/);
  assert.throws(() => prepare(VERSION, writeTar([config, libcxx])), /llvm\.wasm/);
  assert.throws(() => prepare(VERSION, writeTar([{ name: 'llvm.wasm', data: Buffer.from('\0webc003') }])), /magic/);
  assert.throws(() => prepare(VERSION, bundleOf(config, libcxx, { name: 'etc/x', data: Buffer.of(1) })), /usr\//);
  assert.throws(() => prepare(VERSION, bundleOf(config)), /missing \/usr\/lib\/wasm32-wasip1\/libc\+\+\.a/);
  assert.throws(() => prepare(VERSION, bundleOf(libcxx)), /missing \/usr\/include\/c\+\+\/v1\/__config/);
});

it('builds the bundle from the npm tarball of the expected package and version only', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'clang-asset-pkg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pack = (name, version) => {
    const root = join(dir, `${name.replace('/', '-')}-${version}`);
    mkdirSync(join(root, 'package/gen'), { recursive: true });
    writeFileSync(join(root, 'package/package.json'), JSON.stringify({ name, version }));
    writeFileSync(join(root, 'package/gen/llvm.core.wasm'), llvm);
    writeFileSync(
      join(root, 'package/gen/llvm-resources.tar'),
      writeTar([config, libcxx].map(({ name: n, data }) => ({ name: n.slice(4), data })))
    );
    writeFileSync(join(root, 'package/gen/unused.wasm'), 'not extracted');
    execFileSync('tar', ['-czf', `${root}.tgz`, '-C', root, 'package']);
    return `${root}.tgz`;
  };
  const built = bundleFromPackage(VERSION, pack('@yowasp/clang', VERSION));
  assert.deepEqual(built, bundle);
  assert.deepEqual(Object.keys(parseClangBundle(built).files), [
    '/usr/include/c++/v1/__config',
    '/usr/lib/wasm32-wasip1/libc++.a',
  ]);
  assert.throws(() => bundleFromPackage(VERSION, pack('@yowasp/clang', '22.0.0-git20695-12')), /Unexpected package/);
  assert.throws(() => bundleFromPackage(VERSION, pack('@yowasp/yosys', VERSION)), /Unexpected package/);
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

it('switches the version, hash, uncompressed size and transfer size together only after successful delivery, including same-version repacks', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'clang-asset-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'origins.ts');
  const before =
    "export const CLANG_VERSION = '22.0.0-git20695-13';\nconst CLANG_BR_HASH = 'old';\nexport const CLANG_BUNDLE_SIZE = 1;\nexport const CLANG_TRANSFER_SIZE = 2;";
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
  assert.equal(
    read(),
    before
      .replace('old', asset.hash)
      .replace('SIZE = 1', `SIZE = ${bundle.length}`)
      .replace('SIZE = 2', `SIZE = ${asset.bytes.length}`)
  );
  const nextBundle = bundleOf(config, libcxx, { name: 'usr/x', data: Buffer.of(2) });
  const next = prepare('22.0.0-git20695-14', nextBundle);
  await update(next, file, async () => {});
  assert.equal(
    read(),
    before
      .replace('old', next.hash)
      .replace(VERSION, '22.0.0-git20695-14')
      .replace('SIZE = 1', `SIZE = ${nextBundle.length}`)
      .replace('SIZE = 2', `SIZE = ${next.bytes.length}`)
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
  // 展開後の大きさ (進捗の分母。#1069) か圧縮後の大きさ (画面に出す通信量。#1527) の無い origins.ts は、
  // 残りの値だけを書き換えずに断る
  for (const missing of [/\nexport const CLANG_BUNDLE_SIZE = 1;/, /\nexport const CLANG_TRANSFER_SIZE = 2;/]) {
    writeFileSync(file, before.replace(missing, ''));
    await assert.rejects(
      update(asset, file, () => assert.fail('unexpected upload')),
      /format/
    );
  }
});
