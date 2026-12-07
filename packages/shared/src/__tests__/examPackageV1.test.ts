/**
 * exam-package@1 のファイル (`{...core, signature}`。#914、system-spec §4.11) の組み立て・読み取り・復号。
 *
 * 式 (core の形・packageHash・署名の入力) は段階 A の固定ベクタが縛るので、ここはファイルとしての
 * round trip と、改ざん・名乗り替えが読み取りか署名の検証で落ちることを縛る。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildExamPackageV1,
  decryptExamPackageV1,
  examPackageCoreOfV1,
  parseExamPackageV1,
  verifyExamPackageFileSignatureV1,
  verifyExamPackageFileV1WithRegistry,
  type ExamPackageBuildInputV1,
  type ExamPackageFileV1,
} from '../exam/examPackageV1.js';
import { EXAM_BUNDLE_SCHEMA, encodeExamBundle } from '../exam/examBundle.js';
import { sealExamPlaintext } from '../exam/examPackage.js';
import type { ExamAuthorityKey } from '../examAuthorityKeys/index.js';
import { signExamPackageCoreV1, type ExamPackageCoreV1 } from '../specs/typingProofV1/index.js';
import type { ExamBundle } from '../types/exam.js';

const START_TOKEN = 'ABCD2345';
const INPUT: ExamPackageBuildInputV1 = {
  examId: 'exam-1',
  problemId: 'bundle',
  variant: null,
  kdf: { salt: '00112233445566778899aabbccddeeff', params: { memKiB: 256, iterations: 1, parallelism: 1 } },
  releaseTime: '2026-12-01T00:00:00.000Z',
  deadline: '2026-12-01T02:00:00.000Z',
  allowed: { languages: ['c', 'python'] },
};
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
let file: ExamPackageFileV1;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  signer = { keyId: 'author-test-1', privateKey: pair.privateKey };
  publicKey = pair.publicKey;
  file = await buildExamPackageV1(INPUT, BUNDLE, START_TOKEN, signer);
});

/** JSON を通した写し (ファイルとして読み書きされた後の値) */
function roundTripJson(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

describe('exam-package@1 file: round trip', () => {
  it('parses a freshly built file', () => {
    const parsed = parseExamPackageV1(roundTripJson(file));
    expect(parsed.ok).toBe(true);
  });

  it('verifies the signature of a freshly built file with the author key', async () => {
    expect(await verifyExamPackageFileSignatureV1(file, publicKey)).toBe(true);
  });

  it('decrypts back to the canonical bundle with the proctor code', async () => {
    const decrypted = await decryptExamPackageV1(file, START_TOKEN);
    if (!decrypted.ok) throw new Error(`decrypt failed: ${decrypted.code}`);
    expect(decrypted.plaintext).toBe(encodeExamBundle(BUNDLE));
    expect(decrypted.bundle.problems.map((problem) => problem.problemId)).toEqual(['p1', 'p2']);
  });

  it('writes the spec identity and the fixed algorithms into the core', () => {
    expect(examPackageCoreOfV1(file)).toMatchObject({
      kind: 'exam-package',
      specVersion: 1,
      keyId: 'author-test-1',
      algorithm: 'ECDSA-P256',
      kdf: { algorithm: 'argon2id' },
      cipher: { algorithm: 'AES-256-GCM' },
    });
  });
});

describe('exam-package@1 file: rejection', () => {
  it('fails to decrypt with a wrong proctor code', async () => {
    const decrypted = await decryptExamPackageV1(file, 'WXYZ2345');
    expect(decrypted).toEqual({ ok: false, code: 'decrypt-failed' });
  });

  it('rejects a file that carries a key outside the core and signature (e.g. publicKeyJwk)', () => {
    const parsed = parseExamPackageV1({ ...roundTripJson(file), publicKeyJwk: { kty: 'EC' } });
    expect(parsed).toMatchObject({ ok: false, code: 'key-set-mismatch' });
  });

  it('rejects a file without a well-formed signature', () => {
    const parsed = parseExamPackageV1({ ...roundTripJson(file), signature: 'abc' });
    expect(parsed).toMatchObject({ ok: false, code: 'signature-malformed' });
  });

  it('rejects a legacy .tcexam manifest renamed as exam-package@1 (no kind)', () => {
    const { kind: _kind, specVersion: _specVersion, ...legacyShaped } = roundTripJson(file);
    const parsed = parseExamPackageV1({ ...legacyShaped, formatVersion: 1 });
    expect(parsed).toMatchObject({ ok: false, code: 'kind-mismatch' });
  });

  it('fails signature verification when one core field is altered', async () => {
    const tampered = { ...file, examId: 'exam-2' };
    expect(await verifyExamPackageFileSignatureV1(tampered, publicKey)).toBe(false);
  });

  it('fails signature verification when the signature is altered', async () => {
    const last = file.signature.slice(-1);
    const tampered = { ...file, signature: file.signature.slice(0, -1) + (last === '0' ? '1' : '0') };
    expect(await verifyExamPackageFileSignatureV1(tampered, publicKey)).toBe(false);
  });

  it('refuses to seal an empty bundle', async () => {
    const empty: ExamBundle = { schema: EXAM_BUNDLE_SCHEMA, problems: [] };
    await expect(buildExamPackageV1(INPUT, empty, START_TOKEN, signer)).rejects.toThrow(/bundle/);
  });

  it('does not accept a single-problem legacy plaintext as a bundle', async () => {
    const kdf = { algorithm: 'argon2id', salt: INPUT.kdf.salt, params: INPUT.kdf.params } as const;
    const cipher = await sealExamPlaintext(kdf, '# legacy markdown problem', START_TOKEN);
    const core: ExamPackageCoreV1 = { ...examPackageCoreOfV1(file), cipher };
    const legacyPlaintext: ExamPackageFileV1 = {
      ...core,
      signature: await signExamPackageCoreV1(core, signer.privateKey),
    };
    expect(await decryptExamPackageV1(legacyPlaintext, START_TOKEN)).toEqual({ ok: false, code: 'not-a-bundle' });
  });
});

describe('exam-package@1 file: verification by the author key registry (#935)', () => {
  async function registryWith(overrides: Partial<ExamAuthorityKey> = {}): Promise<ExamAuthorityKey[]> {
    return [
      {
        keyId: signer.keyId,
        algorithm: 'ECDSA-P256',
        publicKeyJwk: await crypto.subtle.exportKey('jwk', publicKey),
        status: 'active',
        validFrom: '2026-01-01T00:00:00.000Z',
        ...overrides,
      },
    ];
  }

  it('accepts a file signed by a registered key that is valid at the release time', async () => {
    const result = await verifyExamPackageFileV1WithRegistry(file, await registryWith());

    expect(result.valid).toBe(true);
  });

  it('rejects a file whose keyId is not in the registry', async () => {
    const result = await verifyExamPackageFileV1WithRegistry(file, []);

    expect(result).toMatchObject({ valid: false, keyStatus: 'unknown' });
  });

  it('rejects a file released before the key became valid', async () => {
    const result = await verifyExamPackageFileV1WithRegistry(
      file,
      await registryWith({ validFrom: '2027-01-01T00:00:00.000Z' })
    );

    expect(result.valid).toBe(false);
  });

  it('rejects a file whose core was altered after signing', async () => {
    const result = await verifyExamPackageFileV1WithRegistry({ ...file, examId: 'exam-2' }, await registryWith());

    expect(result.valid).toBe(false);
  });
});
