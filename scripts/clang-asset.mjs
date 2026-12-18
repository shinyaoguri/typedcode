/**
 * clang の配信物を準備する (#1062)。使い方は packages/editor/scripts/README.md。
 * Node の fetch は br を展開するため、配信物そのものの照合には https.get を使う。
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { get } from 'node:https';
import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';
import { clangBundleUrl } from '../packages/code-runtime/src/origins.ts';

const CACHE_CONTROL = 'public, max-age=31536000, immutable, no-transform';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function prepare(version, webc) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid clang version');
  if (!webc.subarray(0, 5).equals(Buffer.from('\0webc'))) throw new Error('Invalid webc header');
  const bytes = brotliCompressSync(webc, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } });
  if (!brotliDecompressSync(bytes).equals(webc)) throw new Error('Brotli round trip failed');
  const hash = sha256(bytes).slice(0, 16);
  const url = clangBundleUrl(version, hash);
  // 展開後の大きさは取得の進捗の分母 (#1069。ブラウザが展開した量と比べる)。圧縮後の本文と一緒に変わる
  return { version, hash, url, bytes, size: webc.length };
}

function download(url) {
  return new Promise((resolve, reject) => {
    get(url, { headers: { 'Accept-Encoding': 'br', Origin: 'https://typedcode.dev' } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

function verify(asset, { status, headers, body }, requireHit) {
  const directives = headers?.['cache-control']?.split(',').map((value) => value.trim());
  if (
    status !== 200 ||
    headers['content-encoding'] !== 'br' ||
    headers['access-control-allow-origin'] !== '*' ||
    !CACHE_CONTROL.split(', ').every((value) => directives?.includes(value)) ||
    (requireHit && headers['cf-cache-status'] !== 'HIT') ||
    !body.equals(asset.bytes)
  ) {
    throw new Error(
      `unexpected response: HTTP ${status}, encoding=${headers?.['content-encoding']}, cache=${headers?.['cache-control']}, CORS=${headers?.['access-control-allow-origin']}, CDN=${headers?.['cf-cache-status']}, bytes=${body?.length}`
    );
  }
}

export async function publish(
  asset,
  read = download,
  put = (args) =>
    execFileSync('npx', ['--no-install', 'wrangler', ...args], {
      input: asset.bytes,
      stdio: ['pipe', 'inherit', 'inherit'],
    })
) {
  // 公開前の 404 を本番 URL のキャッシュに残さない。既存キーは上書きしない。
  const existing = await read(`${asset.url}?check=${randomUUID()}`);
  if (existing.status === 404) {
    await put([
      'r2',
      'object',
      'put',
      `typedcode-assets${new URL(asset.url).pathname}`,
      '--remote',
      '--pipe',
      '--content-type',
      'application/octet-stream',
      '--content-encoding',
      'br',
      '--cache-control',
      CACHE_CONTROL,
    ]);
  } else {
    verify(asset, existing, false);
  }
  // 本文は展開前の全バイトを比較する。prepare で展開後の一致も確認済み。
  verify(asset, await read(asset.url), false);
  verify(asset, await read(asset.url), true);
}

// 参照の差し替えは最後の 1 回だけ。配信確認中にファイルが変わったらやり直す。
export async function update(asset, file, deliver = publish) {
  const before = readFileSync(file, 'utf8');
  const version = /export const CLANG_VERSION = '[^']+';/;
  const hash = /const CLANG_BR_HASH = '[^']+';/;
  const size = /export const CLANG_BUNDLE_SIZE = \d+;/;
  if (!version.test(before) || !hash.test(before) || !size.test(before))
    throw new Error('Unexpected origins.ts format');
  const after = before
    .replace(version, `export const CLANG_VERSION = '${asset.version}';`)
    .replace(hash, `const CLANG_BR_HASH = '${asset.hash}';`)
    .replace(size, `export const CLANG_BUNDLE_SIZE = ${asset.size};`);
  await deliver(asset);
  if (readFileSync(file, 'utf8') !== before) throw new Error('origins.ts changed during upload');
  if (after !== before) writeFileSync(file, after);
}

if (import.meta.main) {
  const [version, path, flag, ...extra] = process.argv.slice(2);
  if (!path || (flag && flag !== '--publish') || extra.length)
    throw new Error('Usage: node scripts/clang-asset.mjs VERSION FILE [--publish]');
  const webc = readFileSync(path);
  const asset = prepare(version, webc);
  console.log(`${asset.url}\nwebc SHA-256: ${sha256(webc)}\n${asset.size} -> ${asset.bytes.length} bytes`);
  if (flag === '--publish') {
    await update(asset, new URL('../packages/code-runtime/src/origins.ts', import.meta.url));
    console.log('Verified Brotli, CORS, cache-control, CDN HIT and exact content.');
  }
}
