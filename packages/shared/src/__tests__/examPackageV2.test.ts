/**
 * exam-package@2 のファイル (`{...core, signature}`。#1172、system-spec §4.12) の組み立て・読み取り・復号と、
 * exam-package@1 の読み手との読み違え。
 *
 * core の検査・packageHash・署名の対象は `specV2ExamPackage.test.ts` が縛る。ここは書き出したファイルとしての往復、
 * 監督コードより前に SEB の指定と入力条件を読めること、版の違うファイルを「壊れたファイル」と分けられることを縛る。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import type { ExamAuthorityKey } from '../examAuthorityKeys/index.js';
import { EXAM_BUNDLE_SCHEMA, encodeExamBundle } from '../exam/examBundle.js';
import {
  buildExamPackageV1,
  parseExamPackageV1,
  verifyExamPackageFileSignatureV1,
  type ExamPackageFileV1,
} from '../exam/examPackageV1.js';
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
import type { ExamBundle } from '../types/exam.js';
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
let v1File: ExamPackageFileV1;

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
  v1File = await buildExamPackageV1(NO_SEB_INPUT, BUNDLE, START_TOKEN, signer);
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

  it('reads an exam-package@1 file as @1 (positive control)', () => {
    expect(parseExamPackageV1(roundTripJson(v1File)).ok).toBe(true);
  });

  it('reports version 2 when the @1 reader is given an exam-package@2 file', () => {
    expect(parseExamPackageV1(roundTripJson(sebFile))).toEqual(unsupported(2));
  });

  it('reports version 1 when the @2 reader is given an exam-package@1 file', () => {
    expect(parseExamPackageV2(roundTripJson(v1File))).toEqual(unsupported(1));
  });

  it.each([
    ['@1', parseExamPackageV1],
    ['@2', parseExamPackageV2],
  ])('reports the declared version when the %s reader is given a future version', (_name, parse) => {
    expect(parse({ kind: 'exam-package', specVersion: 99 })).toEqual(unsupported(99));
  });

  it.each([
    ['@1', parseExamPackageV1],
    ['@2', parseExamPackageV2],
  ])('names no version when the %s reader is given a specVersion that is not a version number', (_name, parse) => {
    const broken = [undefined, null, '2', 0, -1, 1.5, 2 ** 53];
    const named = broken.filter((specVersion) => 'unsupportedVersion' in parse({ kind: 'exam-package', specVersion }));
    expect(named).toEqual([]);
  });

  it.each([
    ['@1', parseExamPackageV1],
    ['@2', parseExamPackageV2],
  ])('names no version when the %s reader is given a legacy .tcexam', (_name, parse) => {
    const legacy = {
      ...withoutKey(withoutKey(withoutKey(withoutKey(sebFile, 'seb'), 'input'), 'kind'), 'specVersion'),
      formatVersion: 1,
    };
    expect(parse(legacy)).toEqual({ ok: false, code: 'kind-mismatch', path: 'core.kind' });
  });

  it('fails the signature of an exam-package@2 file rewritten into @1', async () => {
    const renamed = parseExamPackageV1({ ...withoutKey(withoutKey(noSebFile, 'seb'), 'input'), specVersion: 1 });
    if (!renamed.ok) throw new Error(`parse failed: ${renamed.code}`);
    expect(await verifyExamPackageFileSignatureV1(renamed.file, publicKey)).toBe(false);
  });

  it('fails the signature of an exam-package@1 file rewritten into @2', async () => {
    const renamed = parseExamPackageV2({ ...v1File, specVersion: 2, seb: null, input: null });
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
