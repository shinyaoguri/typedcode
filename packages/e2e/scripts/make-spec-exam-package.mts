/**
 * e2e の fixture 用に `exam-package@1` か `@2` を 1 つ作る (#936 / #1402)。
 *
 * shared の `buildExamPackageV1` / `buildExamPackageV2` をそのまま呼ぶ (legacy の `make-exam-package.mjs` のような式の写しは持たない)。
 * `setup-exam-fixture.mjs` が tsx で spawn する。秘密鍵は環境変数で受け、ディスクにもログにも出さない。
 *
 * env: EXAM_SIGNING_KEY_JWK (出題者の私的 JWK) / EXAM_SIGNING_KEY_ID
 * 引数: --version <1|2> --bundle <file> (`tcexam-exam/1` の JSON) --exam-id <id> --languages <a,b> --token <監督コード> --out <file>
 */
import { webcrypto } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { buildExamPackageV1, buildExamPackageV2, canonicalizeStartToken, type ExamBundle } from '@typedcode/shared';

function arg(name: string): string {
  const index = process.argv.indexOf(`--${name}`);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  if (!value) throw new Error(`missing --${name}`);
  return value;
}

const jwk = JSON.parse(process.env.EXAM_SIGNING_KEY_JWK ?? '') as JsonWebKey;
const keyId = process.env.EXAM_SIGNING_KEY_ID ?? '';
if (!keyId) throw new Error('EXAM_SIGNING_KEY_ID is required');
const privateKey = await webcrypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, [
  'sign',
]);

const salt = webcrypto.getRandomValues(new Uint8Array(16));
const input = {
  examId: arg('exam-id'),
  problemId: 'bundle',
  variant: null,
  // 解錠を速くするために軽くする (params は core に載って署名される)。本番の既定は 64 MiB / 3 反復
  kdf: { salt: Buffer.from(salt).toString('hex'), params: { memKiB: 4096, iterations: 1, parallelism: 1 } },
  releaseTime: new Date().toISOString(),
  deadline: '2999-12-31T23:59:59.999Z',
  allowed: { languages: arg('languages').split(',') },
};
const bundle = JSON.parse(readFileSync(arg('bundle'), 'utf8')) as ExamBundle;
const token = canonicalizeStartToken(arg('token'));
const signer = { keyId, privateKey: privateKey as CryptoKey };
const file =
  arg('version') === '1'
    ? await buildExamPackageV1(input, bundle, token, signer)
    : await buildExamPackageV2({ ...input, seb: null, input: null }, bundle, token, signer);
writeFileSync(arg('out'), `${JSON.stringify(file, null, 2)}\n`);
