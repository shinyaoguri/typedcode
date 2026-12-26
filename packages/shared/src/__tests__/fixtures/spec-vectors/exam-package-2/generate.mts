/**
 * exam-package@2 の固定ベクタを**一度だけ**生成したスクリプト (#1402)。
 *
 * **作り直さないこと** (README.md)。書き込みは `flag: 'wx'` で、既存のファイルがあれば失敗する。
 *
 *   npx tsx packages/shared/src/__tests__/fixtures/spec-vectors/exam-package-2/generate.mts          # 生成
 *   npx tsx packages/shared/src/__tests__/fixtures/spec-vectors/exam-package-2/generate.mts --check  # 署名以外を再計算して突き合わせる
 *   npx biome format --write packages/shared/src/__tests__/fixtures/spec-vectors/exam-package-2/
 *
 * - 入力は固定のラベルの SHA-256 から作った値で、乱数ではない。署名以外は、生成のたびに同じ値になる
 * - テスト鍵は実行のたびに新しく作り、公開鍵 (JWK) だけを書き出す。秘密鍵は捨てる
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { canonicalizeV1 } from '../../../../specs/typingProofV1/canonical.js';
import { SPEC_V2_TAGS } from '../../../../specs/typingProofV2/constants.js';
import {
  computeExamPackageHashV2,
  signExamPackageCoreV2,
  type ExamPackageCoreV2,
} from '../../../../specs/typingProofV2/examPackage.js';
import { computeRootV2, type RootInputV2 } from '../../../../specs/typingProofV2/index.js';

const CHECK = process.argv.includes('--check');
const FILE = fileURLToPath(new URL('./exam-package.json', import.meta.url));

/** 固定のラベルから作る hex */
const fixedHex = (label: string, bytes = 32): string =>
  createHash('sha256')
    .update(`exam-package@2 vector: ${label}`)
    .digest('hex')
    .slice(0, bytes * 2);

function core(overrides: Partial<ExamPackageCoreV2>): ExamPackageCoreV2 {
  return {
    kind: 'exam-package',
    specVersion: 2,
    examId: 'spec-vector-exam',
    problemId: 'bundle',
    variant: null,
    kdf: {
      algorithm: 'argon2id',
      salt: fixedHex('kdf-salt', 16),
      params: { memKiB: 65536, iterations: 3, parallelism: 1 },
    },
    cipher: {
      algorithm: 'AES-256-GCM',
      iv: fixedHex('cipher-iv', 12),
      // 式のための固定バイト列 (復号できる封印ではない。復号できるファイルは凍結 proof の exam.package.json)
      ciphertext: Buffer.from(fixedHex('ciphertext'), 'hex').toString('base64'),
    },
    releaseTime: '2027-02-01T00:00:00.000Z',
    deadline: '2999-12-31T23:59:59.999Z',
    allowed: { languages: ['c', 'python'] },
    seb: null,
    input: null,
    keyId: 'spec-vector-exam-0002',
    algorithm: 'ECDSA-P256',
    ...overrides,
  };
}

const CASES: { name: string; core: ExamPackageCoreV2 }[] = [
  { name: 'neither SEB nor input conditions', core: core({}) },
  {
    name: 'SEB, a variant, and every input condition',
    core: core({
      variant: 'A',
      seb: { configKeys: [fixedHex('config-key-1'), fixedHex('config-key-2')] },
      input: { externalText: 'deny', assist: { completion: false, brackets: true, indent: false } },
    }),
  },
  { name: 'pasting only', core: core({ input: { externalText: 'allow', assist: null } }) },
  {
    name: 'typing aids only',
    core: core({ input: { externalText: null, assist: { completion: true, brackets: false, indent: true } } }),
  },
];

const formulas = (value: ExamPackageCoreV2) => ({
  signingInput: canonicalizeV1(value),
  packageHash: computeExamPackageHashV2(value),
});

/** 試験の root は、パッケージの packageHash を anchor に持つ */
function examRoot(packageHash: string) {
  const input: RootInputV2 = {
    mode: 'exam',
    fingerprintHash: fixedHex('fingerprint'),
    nonce: fixedHex('root-nonce'),
    anchor: {
      type: 'exam',
      packageSpec: 'exam-package@2',
      packageHash,
      startToken: 'H4D8W2NP',
      problemId: 'p1',
      problemContentHash: fixedHex('problem-content'),
    },
  };
  return { input, root: computeRootV2(input) };
}

const cases = CASES.map((entry) => ({ ...entry, ...formulas(entry.core) }));
const fixed = { tag: SPEC_V2_TAGS.examPackageCore, root: examRoot(cases[1]!.packageHash) };

if (CHECK) {
  const stored = JSON.parse(readFileSync(FILE, 'utf8')) as {
    publicKeyJwk: JsonWebKey;
    cases: { signature: string }[];
  };
  const { publicKeyJwk: _key, cases: storedCases, ...rest } = stored;
  const same = isDeepStrictEqual(
    { ...rest, cases: storedCases.map(({ signature: _signature, ...entry }) => entry) },
    JSON.parse(JSON.stringify({ ...fixed, cases }))
  );
  console.log(`${same ? 'ok  ' : 'DIFF'} exam-package.json`);
  if (!same) process.exitCode = 1;
} else {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const signed = [];
  for (const entry of cases)
    signed.push({ ...entry, signature: await signExamPackageCoreV2(entry.core, pair.privateKey) });
  const { kty, crv, x, y } = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  const vector = { ...fixed, publicKeyJwk: { kty, crv, x, y }, cases: signed };
  writeFileSync(FILE, `${JSON.stringify(vector, null, 2)}\n`, { flag: 'wx' });
  console.log(`wrote ${FILE}`);
}
