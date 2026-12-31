/**
 * exam-package@2 のファイル (`{...core, signature}`。#1172、system-spec §4.12) の組み立て・読み取り・復号と、
 * 読まない版 (`exam-package@1`。#1403) のファイルの断り方。
 *
 * core の検査・packageHash・署名の対象は `specV2ExamPackage.test.ts` が縛る。ここは書き出したファイルとしての往復、
 * 監督コードより前に SEB の指定と入力条件を読めること、版の違うファイルを「壊れたファイル」と分けられることを縛る。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import type { ExamAuthorityKey } from '../examAuthorityKeys/index.js';
import { EXAM_BUNDLE_SCHEMA, encodeExamBundle } from '../exam/examBundle.js';
import { sealExamPlaintext } from '../exam/examPackage.js';
import {
  buildExamPackageV2,
  decryptExamPackageV2,
  examPackageCoreOfV2,
  parseExamPackageV2,
  verifyExamPackageFileSignatureV2,
  verifyExamPackageFileV2WithRegistry,
  type ExamPackageBuildInputV2,
  type ExamPackageFileV2,
} from '../exam/examPackageV2.js';
import { signCanonicalV1 } from '../specs/typingProofV1/index.js';
import type { ExamBundle } from '../types/exam.js';
import { loadFrozenFixture } from './fixtures/frozenProofFixtures.js';
import { signExamPackageCoreV2 } from '../specs/typingProofV2/examPackage.js';
import { HEX_A, HEX_B, withField, withoutKey, type Json } from './specV2Samples.js';

const START_TOKEN = 'ABCD2345';
const NO_SEB_INPUT: ExamPackageBuildInputV2 = {
  examId: 'exam-1',
  problemId: 'bundle',
  variant: null,
  // 極小の Argon2id (テストを速くする)
  kdf: { salt: '00112233445566778899aabbccddeeff', params: { memKiB: 256, iterations: 1, parallelism: 1 } },
  releaseTime: '2026-12-01T00:00:00.000Z',
  deadline: '2026-12-01T02:00:00.000Z',
  allowed: { languages: ['c', 'python'] },
  seb: null,
  input: null,
};
const SEB_INPUT: ExamPackageBuildInputV2 = { ...NO_SEB_INPUT, seb: { configKeys: [HEX_A] } };
const CONDITIONS = { externalText: 'deny', assist: { completion: false, brackets: true, indent: false } } as const;
const CONDITIONS_INPUT: ExamPackageBuildInputV2 = { ...NO_SEB_INPUT, input: CONDITIONS };
const BUNDLE: ExamBundle = {
  schema: EXAM_BUNDLE_SCHEMA,
  problems: [
    { problemId: 'p1', statement: '# Problem 1\r\nprint sum' },
    {
      problemId: 'p2',
      statement: '# Problem 2',
      starter: { filename: 'main.c', language: 'c', content: 'int main(){}' },
    },
  ],
};

let signer: { keyId: string; privateKey: CryptoKey };
let publicKey: CryptoKey;
let publicKeyJwk: JsonWebKey;
let noSebFile: ExamPackageFileV2;
let sebFile: ExamPackageFileV2;
let conditionsFile: ExamPackageFileV2;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  signer = { keyId: 'author-test-2', privateKey: pair.privateKey };
  publicKey = pair.publicKey;
  publicKeyJwk = await crypto.subtle.exportKey('jwk', publicKey);
  noSebFile = await buildExamPackageV2(NO_SEB_INPUT, BUNDLE, START_TOKEN, signer);
  sebFile = await buildExamPackageV2(SEB_INPUT, BUNDLE, START_TOKEN, signer);
  conditionsFile = await buildExamPackageV2(CONDITIONS_INPUT, BUNDLE, START_TOKEN, signer);
});

/** ファイルとして書き出して読み直した値 */
function roundTripJson(value: unknown): Json {
  return JSON.parse(JSON.stringify(value)) as Json;
}

/** 書き出して読み直したファイル (読めなければ落とす) */
function reread(file: ExamPackageFileV2): ExamPackageFileV2 {
  const parsed = parseExamPackageV2(roundTripJson(file));
  if (!parsed.ok) throw new Error(`parse failed: ${parsed.code} at ${parsed.path}`);
  return parsed.file;
}

const FILES = [
  ['seb: null', () => noSebFile],
  ['one Config Key', () => sebFile],
  ['input conditions', () => conditionsFile],
] as const;

describe('exam-package@2 file: round trip', () => {
  it.each(FILES)('reads back a written file with %s', (_name, file) => {
    expect(reread(file())).toEqual(file());
  });

  it.each(FILES)('verifies the signature of a reread file with %s', async (_name, file) => {
    expect(await verifyExamPackageFileSignatureV2(reread(file()), publicKey)).toBe(true);
  });

  it.each(FILES)('decrypts a reread file with %s back to the canonical bundle', async (_name, file) => {
    const decrypted = await decryptExamPackageV2(reread(file()), START_TOKEN);
    expect(decrypted.ok && decrypted.plaintext).toBe(encodeExamBundle(BUNDLE));
  });

  it('writes the spec identity and the input into the core', () => {
    const { kdf, ...input } = SEB_INPUT;
    expect(examPackageCoreOfV2(sebFile)).toEqual({
      kind: 'exam-package',
      specVersion: 2,
      ...input,
      kdf: { algorithm: 'argon2id', ...kdf },
      cipher: { algorithm: 'AES-256-GCM', iv: expect.any(String), ciphertext: expect.any(String) },
      keyId: signer.keyId,
      algorithm: 'ECDSA-P256',
    });
  });
});

describe('exam-package@2 file: a large exam', () => {
  // 形式の検査が例外を投げていた長さ (#1633)
  it('writes, reads back, verifies and decrypts a file with more than 5,000,000 characters of ciphertext', async () => {
    const [first, ...rest] = BUNDLE.problems;
    const bundle: ExamBundle = {
      ...BUNDLE,
      problems: [{ ...first!, statement: '0123456789abcdef'.repeat(250_000) }, ...rest],
    };
    const file = reread(await buildExamPackageV2(NO_SEB_INPUT, bundle, START_TOKEN, signer));
    expect(file.cipher.ciphertext.length).toBeGreaterThan(5_000_000);
    expect(await verifyExamPackageFileSignatureV2(file, publicKey)).toBe(true);
    const decrypted = await decryptExamPackageV2(file, START_TOKEN);
    // 食い違ったときに数 MB の差分を出さないよう、真偽で比べる
    expect(decrypted.ok && decrypted.plaintext === encodeExamBundle(bundle)).toBe(true);
  });
});

describe('exam-package@2 file: the SEB requirement before the proctor code', () => {
  it.each([
    ['null when SEB is not required', () => noSebFile, null],
    ['the Config Keys when SEB is required', () => sebFile, { configKeys: [HEX_A] }],
  ])('reads %s from a signature-checked file without the proctor code', async (_name, file, seb) => {
    const unopened = reread(file());
    const verified = await verifyExamPackageFileSignatureV2(unopened, publicKey);
    expect({ verified, seb: unopened.seb }).toEqual({ verified: true, seb });
  });
});

describe('exam-package@2 file: the input conditions before the proctor code', () => {
  it.each([
    ['null when nothing is specified', () => noSebFile, null],
    ['the conditions when they are specified', () => conditionsFile, CONDITIONS],
  ])('reads %s from a signature-checked file without the proctor code', async (_name, file, input) => {
    const unopened = reread(file());
    const verified = await verifyExamPackageFileSignatureV2(unopened, publicKey);
    expect({ verified, input: unopened.input }).toEqual({ verified: true, input });
  });
});

describe('exam-package@2 file: rejection', () => {
  it('fails signature verification after a denied paste is rewritten to allowed', async () => {
    const tampered = reread(withField(conditionsFile, 'input.externalText', 'allow'));
    expect(await verifyExamPackageFileSignatureV2(tampered, publicKey)).toBe(false);
  });

  it('refuses to write input conditions that specify nothing', async () => {
    const input = { ...NO_SEB_INPUT, input: { externalText: null, assist: null } };
    await expect(buildExamPackageV2(input, BUNDLE, START_TOKEN, signer)).rejects.toMatchObject({
      code: 'field-invalid',
      path: 'core.input',
    });
  });

  it('fails signature verification after one character of a Config Key is rewritten', async () => {
    const tampered = reread(withField(sebFile, 'seb.configKeys', [`${HEX_A.slice(0, -1)}b`]));
    expect(await verifyExamPackageFileSignatureV2(tampered, publicKey)).toBe(false);
  });

  it('refuses to write a SEB requirement without a Config Key', async () => {
    const input = { ...NO_SEB_INPUT, seb: { configKeys: [] } };
    await expect(buildExamPackageV2(input, BUNDLE, START_TOKEN, signer)).rejects.toMatchObject({
      code: 'field-invalid',
      path: 'core.seb.configKeys',
    });
  });

  it('refuses to seal an empty bundle', async () => {
    const empty: ExamBundle = { schema: EXAM_BUNDLE_SCHEMA, problems: [] };
    await expect(buildExamPackageV2(NO_SEB_INPUT, empty, START_TOKEN, signer)).rejects.toThrow(/^exam-package@2 /);
  });

  it('reports a malformed SEB requirement as a broken file, not as another version', () => {
    expect(parseExamPackageV2(withField(roundTripJson(sebFile), 'seb.configKeys', []))).toEqual({
      ok: false,
      code: 'field-invalid',
      path: 'core.seb.configKeys',
    });
  });

  it('rejects a file without a well-formed signature', () => {
    expect(parseExamPackageV2({ ...roundTripJson(sebFile), signature: 'abc' })).toEqual({
      ok: false,
      code: 'signature-malformed',
      path: 'signature',
    });
  });

  it('rejects a file that carries a key outside the core and signature (e.g. publicKeyJwk)', () => {
    const parsed = parseExamPackageV2({ ...roundTripJson(noSebFile), publicKeyJwk: { kty: 'EC' } });
    expect(parsed).toMatchObject({ ok: false, code: 'key-set-mismatch' });
  });

  it('does not accept a single-problem legacy plaintext as a bundle', async () => {
    const kdf = { algorithm: 'argon2id', ...NO_SEB_INPUT.kdf } as const;
    const cipher = await sealExamPlaintext(kdf, '# legacy markdown problem', START_TOKEN);
    const core = { ...examPackageCoreOfV2(noSebFile), cipher };
    const signature = await signExamPackageCoreV2(core, signer.privateKey);
    expect(await decryptExamPackageV2({ ...core, signature }, START_TOKEN)).toEqual({
      ok: false,
      code: 'not-a-bundle',
    });
  });

  it('fails to decrypt with a wrong proctor code', async () => {
    expect(await decryptExamPackageV2(sebFile, 'WXYZ2345')).toEqual({ ok: false, code: 'decrypt-failed' });
  });
});

describe('exam packages of another version are told apart from broken files', () => {
  const unsupported = (version: number) => ({
    ok: false,
    code: 'spec-version-mismatch',
    path: 'core.specVersion',
    unsupportedVersion: version,
  });

  it('reports version 1 for the frozen exam-package@1 file', () => {
    const v1File = loadFrozenFixture<unknown>('typing-proof-1/exam.package.json');
    expect(parseExamPackageV2(v1File)).toEqual(unsupported(1));
  });

  it('reports the declared version of a future version', () => {
    expect(parseExamPackageV2({ kind: 'exam-package', specVersion: 99 })).toEqual(unsupported(99));
  });

  it('names no version for a specVersion that is not a version number', () => {
    const broken = [undefined, null, '2', 0, -1, 1.5, 2 ** 53];
    const named = broken.filter(
      (specVersion) => 'unsupportedVersion' in parseExamPackageV2({ kind: 'exam-package', specVersion })
    );
    expect(named).toEqual([]);
  });

  it('names no version for a legacy .tcexam', () => {
    const legacy = {
      ...withoutKey(withoutKey(withoutKey(withoutKey(sebFile, 'seb'), 'input'), 'kind'), 'specVersion'),
      formatVersion: 1,
    };
    expect(parseExamPackageV2(legacy)).toEqual({ ok: false, code: 'kind-mismatch', path: 'core.kind' });
  });

  it('fails the signature of an exam-package@1 file rewritten into @2', async () => {
    const signedAsV1 = { ...withoutKey(withoutKey(examPackageCoreOfV2(noSebFile), 'seb'), 'input'), specVersion: 1 };
    const signature = await signCanonicalV1(signedAsV1, signer.privateKey);
    const renamed = parseExamPackageV2({ ...noSebFile, signature });
    if (!renamed.ok) throw new Error(`parse failed: ${renamed.code}`);
    expect(await verifyExamPackageFileSignatureV2(renamed.file, publicKey)).toBe(false);
  });
});

describe('exam-package@2 file: verification by the author key registry', () => {
  const registryWith = (overrides: Partial<ExamAuthorityKey> = {}): ExamAuthorityKey[] => [
    {
      keyId: signer.keyId,
      algorithm: 'ECDSA-P256',
      publicKeyJwk,
      status: 'active',
      validFrom: '2026-01-01T00:00:00.000Z',
      ...overrides,
    },
  ];

  it('accepts a file signed by a registered key that is valid at the release time', async () => {
    expect((await verifyExamPackageFileV2WithRegistry(sebFile, registryWith())).valid).toBe(true);
  });

  it('rejects a file whose keyId is not in the registry', async () => {
    expect(await verifyExamPackageFileV2WithRegistry(sebFile, [])).toMatchObject({
      valid: false,
      keyStatus: 'unknown',
    });
  });

  it('rejects a file released before the key became valid', async () => {
    const registry = registryWith({ validFrom: '2027-01-01T00:00:00.000Z' });
    expect((await verifyExamPackageFileV2WithRegistry(sebFile, registry)).valid).toBe(false);
  });

  it('rejects a file whose SEB requirement was replaced after signing', async () => {
    const tampered = withField(sebFile, 'seb.configKeys', [HEX_B]);
    expect((await verifyExamPackageFileV2WithRegistry(tampered, registryWith())).valid).toBe(false);
  });
});
