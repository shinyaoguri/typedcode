/**
 * `exam-package@2` の署名 core の検査・packageHash・署名 (#1172、ADR-0069 決定 7、system-spec §4.12)。
 *
 * packageHash の期待値は、実装と独立に組んだ計算 (`specV2Samples.ts` の `expectedHash`) で求める。凍結した値との照合は
 * `specExamPackageV2Vectors.test.ts`。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { signCanonicalV1 } from '../specs/typingProofV1/index.js';
import { EXAM_PACKAGE_CORE_KEYS_V2, MAX_SEB_CONFIG_KEYS_V2 } from '../specs/typingProofV2/constants.js';
import {
  computeExamPackageHashV2,
  signExamPackageCoreV2,
  validateExamPackageCoreV2,
  verifyExamPackageCoreSignatureV2,
  type ExamPackageCoreV2,
  type ExamPackageInputV2,
} from '../specs/typingProofV2/examPackage.js';
import {
  HEX_A,
  HEX_B,
  expectedHash,
  rejectionOf,
  sha256Hex,
  withField,
  withoutKey,
  type Json,
} from './specV2Samples.js';

const NO_SEB_CORE: ExamPackageCoreV2 = {
  kind: 'exam-package',
  specVersion: 2,
  examId: 'spec-v2-exam',
  problemId: 'bundle',
  variant: null,
  kdf: {
    algorithm: 'argon2id',
    salt: '00112233445566778899aabbccddeeff',
    params: { memKiB: 256, iterations: 1, parallelism: 1 },
  },
  cipher: { algorithm: 'AES-256-GCM', iv: 'a'.repeat(24), ciphertext: 'c3BlYyB2MiBzYW1wbGU=' },
  releaseTime: '2026-12-01T00:00:00.000Z',
  deadline: '2026-12-01T02:00:00.000Z',
  allowed: { languages: ['c', 'python'] },
  seb: null,
  input: null,
  keyId: 'spec-v2-exam-key',
  algorithm: 'ECDSA-P256',
};
const ASSIST_OFF = { completion: false, brackets: false, indent: false };
/** 任意の項目 (`seb`・`input`) をすべて指定した core */
const SEB_CORE: ExamPackageCoreV2 = {
  ...NO_SEB_CORE,
  seb: { configKeys: [HEX_A] },
  input: { externalText: 'deny', assist: ASSIST_OFF },
};
/** 貼り付けと補助の、片方だけ・両方の指定 (#1321) */
const INPUTS: [string, ExamPackageInputV2][] = [
  ['pasting denied', { externalText: 'deny', assist: null }],
  ['pasting allowed', { externalText: 'allow', assist: null }],
  ['only the typing aids', { externalText: null, assist: { completion: false, brackets: true, indent: true } }],
  ['every typing aid allowed', { externalText: null, assist: { completion: true, brackets: true, indent: true } }],
  ['pasting and the typing aids', { externalText: 'deny', assist: ASSIST_OFF }],
];

/** n 個の互いに違う Config Key */
function configKeys(n: number): string[] {
  return Array.from({ length: n }, (_, i) => sha256Hex(`spec v2 sample: config key ${i}`));
}

/** 書き換えても core として正しい形のままの変更。識別子 (kind・specVersion) と方式は別に見る */
const FIELD_CHANGES: [string, unknown][] = [
  ['examId', 'other-exam'],
  ['problemId', 'p2'],
  ['variant', 'a'],
  ['kdf.salt', 'b'.repeat(32)],
  ['kdf.params.memKiB', 257],
  ['kdf.params.iterations', 2],
  ['kdf.params.parallelism', 2],
  ['cipher.iv', 'b'.repeat(24)],
  ['cipher.ciphertext', 'AAAA'],
  ['releaseTime', '2026-12-01T00:00:00.001Z'],
  ['deadline', '2026-12-01T02:00:00.001Z'],
  ['allowed.languages', ['c']],
  ['seb.configKeys', [`${'a'.repeat(63)}b`]],
  ['input', { externalText: 'allow', assist: null }],
  ['input.externalText', 'allow'],
  ['input.externalText', null],
  ['input.assist', null],
  ['input.assist.completion', true],
  ['input.assist.brackets', true],
  ['input.assist.indent', true],
  ['keyId', 'other-key'],
];
/** 1 つの値しか取れない項目 (書き換えは署名より前の検査で落ちる) */
const FIXED_FIELDS: [string, unknown, string][] = [
  ['kind', 'typing-proof', 'kind-mismatch'],
  ['specVersion', 1, 'spec-version-mismatch'],
  ['algorithm', 'ECDSA-P384', 'field-invalid'],
];

describe('the rewriting checks', () => {
  it('cover every field of the exam-package@2 core', () => {
    const covered = [...FIELD_CHANGES, ...FIXED_FIELDS].map(([path]) => path.split('.')[0]!);
    expect([...new Set(covered)].sort()).toEqual([...EXAM_PACKAGE_CORE_KEYS_V2].sort());
  });
});

describe('computeExamPackageHashV2', () => {
  it.each([
    ['without a SEB requirement', NO_SEB_CORE],
    ['with a Config Key', SEB_CORE],
  ])('hashes the whole core %s under the exam-package@2 tag', (_name, core) => {
    expect(computeExamPackageHashV2(core)).toBe(expectedHash('typedcode:exam-package@2:core', core));
  });

  it.each(FIELD_CHANGES)('changes when %s changes', (path, replacement) => {
    expect(computeExamPackageHashV2(withField(SEB_CORE, path, replacement))).not.toBe(
      computeExamPackageHashV2(SEB_CORE)
    );
  });
});

describe('the author signature over an exam-package@2 core', () => {
  let keys: CryptoKeyPair;
  let noSebSignature: string;
  let sebSignature: string;
  beforeAll(async () => {
    keys = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    noSebSignature = await signExamPackageCoreV2(NO_SEB_CORE, keys.privateKey);
    sebSignature = await signExamPackageCoreV2(SEB_CORE, keys.privateKey);
  });

  it.each([
    ['without a SEB requirement', NO_SEB_CORE, () => noSebSignature],
    ['with a Config Key', SEB_CORE, () => sebSignature],
  ])('verifies a core %s (positive control)', async (_name, core, signature) => {
    expect(await verifyExamPackageCoreSignatureV2(core, signature(), keys.publicKey)).toBe(true);
  });

  it.each(FIELD_CHANGES)('fails after %s is rewritten', async (path, replacement) => {
    const tampered = withField(SEB_CORE, path, replacement);
    expect(await verifyExamPackageCoreSignatureV2(tampered, sebSignature, keys.publicKey)).toBe(false);
  });

  it.each(INPUTS)(
    'verifies a core with input conditions for %s, and fails once they are removed',
    async (_name, input) => {
      const core = { ...NO_SEB_CORE, input };
      const signature = await signExamPackageCoreV2(core, keys.privateKey);
      expect([
        await verifyExamPackageCoreSignatureV2(core, signature, keys.publicKey),
        await verifyExamPackageCoreSignatureV2(NO_SEB_CORE, signature, keys.publicKey),
      ]).toEqual([true, false]);
    }
  );

  it('fails after input conditions are added to a package that had none', async () => {
    const added: ExamPackageCoreV2 = { ...NO_SEB_CORE, input: { externalText: 'allow', assist: null } };
    expect(await verifyExamPackageCoreSignatureV2(added, noSebSignature, keys.publicKey)).toBe(false);
  });

  it('fails after the SEB requirement is added to a package that had none', async () => {
    expect(await verifyExamPackageCoreSignatureV2(SEB_CORE, noSebSignature, keys.publicKey)).toBe(false);
  });

  it('fails after the SEB requirement is removed', async () => {
    expect(await verifyExamPackageCoreSignatureV2(NO_SEB_CORE, sebSignature, keys.publicKey)).toBe(false);
  });

  it('fails after one of several Config Keys is dropped', async () => {
    const [first, second] = configKeys(2) as [string, string];
    const two = { ...NO_SEB_CORE, seb: { configKeys: [first, second] } };
    const signature = await signExamPackageCoreV2(two, keys.privateKey);
    const one = { ...NO_SEB_CORE, seb: { configKeys: [first] } };
    expect(await verifyExamPackageCoreSignatureV2(one, signature, keys.publicKey)).toBe(false);
  });

  it('does not carry over from an exam-package@1 core with the same contents', async () => {
    const { seb: _seb, input: _input, ...shared } = NO_SEB_CORE;
    const v1Signature = await signCanonicalV1({ ...shared, specVersion: 1 }, keys.privateKey);
    expect(await verifyExamPackageCoreSignatureV2(NO_SEB_CORE, v1Signature, keys.publicKey)).toBe(false);
  });
});

describe('validateExamPackageCoreV2', () => {
  const seb = (value: unknown): Json => ({ ...NO_SEB_CORE, seb: value });

  it.each([
    ['no SEB requirement', null],
    ['one Config Key', { configKeys: configKeys(1) }],
    ['eight Config Keys', { configKeys: configKeys(8) }],
  ])('accepts %s', (_name, value) => {
    expect(rejectionOf(() => validateExamPackageCoreV2(seb(value)))).toBe('accepted');
  });

  it('limits the Config Keys to eight', () => {
    expect(MAX_SEB_CONFIG_KEYS_V2).toBe(8);
  });

  it.each([
    ['an empty list', [], 'core.seb.configKeys'],
    ['nine Config Keys', configKeys(9), 'core.seb.configKeys'],
    ['a string instead of a list', HEX_A, 'core.seb.configKeys'],
    ['a 63-digit Config Key', ['a'.repeat(63)], 'core.seb.configKeys[0]'],
    ['a 65-digit Config Key', ['a'.repeat(65)], 'core.seb.configKeys[0]'],
    ['an uppercase Config Key', ['A'.repeat(64)], 'core.seb.configKeys[0]'],
    ['a Config Key that is not hexadecimal', ['g'.repeat(64)], 'core.seb.configKeys[0]'],
    ['a Config Key that is not a string', [64], 'core.seb.configKeys[0]'],
    ['a malformed Config Key after a valid one', [HEX_A, ''], 'core.seb.configKeys[1]'],
    ['a hole in the list', Object.assign(new Array(2), { 0: HEX_A }), 'core.seb.configKeys[1]'],
    ['the same Config Key twice', [HEX_A, HEX_B, HEX_A], 'core.seb.configKeys[2]'],
  ])('rejects %s', (_name, value, path) => {
    expect(rejectionOf(() => validateExamPackageCoreV2(seb({ configKeys: value })))).toEqual({
      code: 'field-invalid',
      path,
    });
  });

  it.each([
    ['a SEB requirement without configKeys', {}, 'key-set-mismatch'],
    ['an extra key in the SEB requirement', { configKeys: [HEX_A], url: 'sebs://x' }, 'key-set-mismatch'],
    ['a bare list of Config Keys', [HEX_A], 'not-an-object'],
    ['false instead of null', false, 'not-an-object'],
  ])('rejects %s', (_name, value, code) => {
    expect(rejectionOf(() => validateExamPackageCoreV2(seb(value)))).toEqual({ code, path: 'core.seb' });
  });

  const input = (value: unknown): Json => ({ ...NO_SEB_CORE, input: value });

  it('accepts a core without input conditions', () => {
    expect(rejectionOf(() => validateExamPackageCoreV2(input(null)))).toBe('accepted');
  });

  it.each(INPUTS)('accepts input conditions for %s', (_name, value) => {
    expect(rejectionOf(() => validateExamPackageCoreV2(input(value)))).toBe('accepted');
  });

  const paste = { externalText: 'deny', assist: null };
  const assist = (value: unknown) => ({ externalText: null, assist: value });
  it.each([
    ['input conditions that specify nothing', { externalText: null, assist: null }, 'field-invalid', ''],
    ['input conditions without assist', { externalText: 'deny' }, 'key-set-mismatch', ''],
    ['input conditions without externalText', { assist: ASSIST_OFF }, 'key-set-mismatch', ''],
    ['an extra key in the input conditions', { ...paste, drop: 'deny' }, 'key-set-mismatch', ''],
    ['a policy name instead of input conditions', 'closed-book', 'not-an-object', ''],
    ['false instead of null input conditions', false, 'not-an-object', ''],
    ['an unknown paste value', { ...paste, externalText: 'warn' }, 'field-invalid', '.externalText'],
    ['a boolean paste value', { ...paste, externalText: false }, 'field-invalid', '.externalText'],
    ['typing aids without indent', assist({ completion: false, brackets: false }), 'key-set-mismatch', '.assist'],
    ['an unknown typing aid', assist({ ...ASSIST_OFF, snippets: false }), 'key-set-mismatch', '.assist'],
    ['a boolean instead of the typing aids', assist(false), 'not-an-object', '.assist'],
    ['a completion level', assist({ ...ASSIST_OFF, completion: 'words' }), 'field-invalid', '.assist.completion'],
    ['a null bracket setting', assist({ ...ASSIST_OFF, brackets: null }), 'field-invalid', '.assist.brackets'],
    ['a numeric indent setting', assist({ ...ASSIST_OFF, indent: 0 }), 'field-invalid', '.assist.indent'],
  ])('rejects %s', (_name, value, code, path) => {
    expect(rejectionOf(() => validateExamPackageCoreV2(input(value)))).toEqual({ code, path: `core.input${path}` });
  });

  it.each([...EXAM_PACKAGE_CORE_KEYS_V2].filter((key) => key !== 'kind' && key !== 'specVersion'))(
    'rejects a core without %s',
    (key) => {
      expect(rejectionOf(() => validateExamPackageCoreV2(withoutKey(SEB_CORE, key)))).toEqual({
        code: 'key-set-mismatch',
        path: 'core',
      });
    }
  );

  it('rejects an extra core key', () => {
    expect(rejectionOf(() => validateExamPackageCoreV2({ ...SEB_CORE, inputPolicy: null }))).toEqual({
      code: 'key-set-mismatch',
      path: 'core',
    });
  });

  it.each(FIXED_FIELDS)('rejects another %s', (path, replacement, code) => {
    expect(rejectionOf(() => validateExamPackageCoreV2(withField(SEB_CORE, path, replacement)))).toEqual({
      code,
      path: `core.${path}`,
    });
  });

  // 長い方は、繰り返しの数だけスタックを使う正規表現が例外を投げる長さ (#1633)
  describe.each([
    ['a short ciphertext', 8],
    ['a ciphertext of 6,000,000 characters', 6_000_000],
  ])('with %s', (_length, length) => {
    /** 使う文字だけの、4 の倍数の長さの base64。末尾を `tail` に置き換える */
    const endingWith = (tail: string): string => '+/9z'.repeat(length / 4 - 1) + tail;
    const check = (ciphertext: string) =>
      rejectionOf(() => validateExamPackageCoreV2(withField(NO_SEB_CORE, 'cipher.ciphertext', ciphertext)));

    it.each([
      ['no padding', 'AZaz'],
      ['one padding character', 'AZa='],
      ['two padding characters', 'AZ=='],
    ])('accepts base64 with %s', (_name, tail) => {
      expect(check(endingWith(tail))).toBe('accepted');
    });

    it.each([
      ['three padding characters', 'A==='],
      ['nothing but padding in the last group', '===='],
      ['padding before the end', 'A=AA'],
      ['a character after the padding', 'AA=A'],
      ['one character left over', 'AZazA'],
      ['two characters left over', 'AZazAA'],
      ['three characters left over', 'AZazAAA'],
      ['padding that does not complete a group', 'AZaz='],
      ['a base64url character', 'AZ-_'],
      ['a space', 'AZ z'],
      ['a line break in place of the last character', 'AZa\n'],
      ['a line break after the last group', 'AZaz\n'],
      ['a non-ASCII character', 'AZaあ'],
    ])('rejects %s', (_name, tail) => {
      expect(check(endingWith(tail))).toEqual({ code: 'field-invalid', path: 'core.cipher.ciphertext' });
    });

    it('rejects padding and an unusable character at the start', () => {
      const rest = endingWith('AZaz').slice(4);
      expect(['AA==', 'AA A'].map((head) => check(head + rest))).toEqual(
        Array(2).fill({ code: 'field-invalid', path: 'core.cipher.ciphertext' })
      );
    });
  });

  it('rejects an empty ciphertext', () => {
    expect(rejectionOf(() => validateExamPackageCoreV2(withField(NO_SEB_CORE, 'cipher.ciphertext', '')))).toEqual({
      code: 'field-invalid',
      path: 'core.cipher.ciphertext',
    });
  });

  it('checks the fields that do not depend on the version', () => {
    expect(rejectionOf(() => validateExamPackageCoreV2(withField(SEB_CORE, 'kdf.params.memKiB', 255)))).toEqual({
      code: 'field-invalid',
      path: 'kdf.params.memKiB',
    });
  });
});
