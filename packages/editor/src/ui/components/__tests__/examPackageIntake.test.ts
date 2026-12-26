/**
 * 問題パッケージの版の読み分け (#1144)。
 *
 * 読み手はファイルの `specVersion` だけで 1 つ選ぶ。「この editor が開かない版」(`newer-format`) と「壊れたファイル」
 * (`invalid-file`) と「読むのをやめた版」(`unsupported-format`。`exam-package@1` = #1403) を分ける。SEB の指定の
 * 有無では断らない (#1054。指定は開いた後の SEB モードが受け持つ)。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { buildExamPackageV2, EXAM_BUNDLE_SCHEMA, type ExamPackageFileV2 } from '@typedcode/shared';
import frozenExamPackageV1 from '../../../../../shared/src/__tests__/fixtures/frozen-proofs/typing-proof-1/exam.package.json' with {
  type: 'json',
};
import { readExamPackage, readSealedExamPackage, type LoadedExamPackage } from '../examPackageIntake.js';

const INPUT = {
  examId: 'midterm',
  problemId: 'bundle',
  variant: null,
  kdf: { salt: '00112233445566778899aabbccddeeff', params: { memKiB: 256, iterations: 1, parallelism: 1 } },
  releaseTime: '2026-12-01T00:00:00.000Z',
  deadline: '2026-12-01T02:00:00.000Z',
  allowed: { languages: ['c'] },
};
const BUNDLE = { schema: EXAM_BUNDLE_SCHEMA, problems: [{ problemId: 'p1', statement: '# P1' }] };

let v2: ExamPackageFileV2;
let v2WithSeb: ExamPackageFileV2;
let v2UnusableId: ExamPackageFileV2;

beforeAll(async () => {
  const { privateKey } = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const signer = { keyId: 'author-test-1', privateKey };
  v2 = await buildExamPackageV2({ ...INPUT, seb: null, input: null }, BUNDLE, 'ABCD2345', signer);
  v2WithSeb = await buildExamPackageV2(
    { ...INPUT, seb: { configKeys: ['a'.repeat(64)] }, input: null },
    BUNDLE,
    'ABCD2345',
    signer
  );
  v2UnusableId = await buildExamPackageV2(
    { ...INPUT, examId: '..', seb: null, input: null },
    BUNDLE,
    'ABCD2345',
    signer
  );
});

/** 読んだ結果を、断った理由か、開いた形式の 1 語にする */
const verdict = (read: LoadedExamPackage | { rejected: string }): string =>
  'rejected' in read ? read.rejected : read.format;
const readText = (text: string): string => verdict(readExamPackage(text, { acceptsLegacy: false }));
const read = (json: unknown): string => readText(JSON.stringify(json));

describe('choosing the reader by specVersion', () => {
  it('opens exam-package@2', () => {
    expect(read(v2)).toBe('exam-package@2');
  });

  it('never reads a file again as another version after the chosen reader refused it', () => {
    const { seb: _seb, ...withoutSeb } = v2;
    expect(read(withoutSeb)).toBe('invalid-file');
  });
});

describe('telling an unsupported version from a broken file', () => {
  it('reports exam-package@1 as no longer supported, neither broken nor newer (#1403)', () => {
    expect(read(frozenExamPackageV1)).toBe('unsupported-format');
    expect(verdict(readSealedExamPackage(frozenExamPackageV1))).toBe('unsupported-format');
  });

  it('reports a version it does not know as newer, not as broken', () => {
    expect(read({ ...v2, specVersion: 99 })).toBe('newer-format');
    expect(read({ kind: 'exam-package', specVersion: 3 })).toBe('newer-format');
  });

  it.each([
    ['"2"', '2'],
    ['null', null],
    ['0', 0],
    ['1.5', 1.5],
    ['nothing', undefined],
  ] as const)('reports a specVersion of %s as a broken file', (_label, specVersion) => {
    expect(read({ ...v2, specVersion })).toBe('invalid-file');
  });

  it('reports text that is not JSON as a broken file', () => {
    expect(readText('{"kind":"exam-package","specVersion":99')).toBe('invalid-file');
  });

  it('reports an exam-package@2 with an unknown key as a broken file', () => {
    expect(read({ ...v2, inputConditions: {} })).toBe('invalid-file');
  });
});

describe('what an exam-package@2 file still cannot do', () => {
  it('is opened when it asks for SEB, because the SEB mode after opening handles that request (#1054)', () => {
    expect(read(v2WithSeb)).toBe('exam-package@2');
  });

  it('is refused when its examId cannot become a workspace URL', () => {
    expect(read(v2UnusableId)).toBe('unusable-id');
  });

  it('is judged the same when it arrives as an already parsed file', () => {
    expect([v2, v2WithSeb].map((file) => verdict(readSealedExamPackage(file)))).toEqual([
      'exam-package@2',
      'exam-package@2',
    ]);
  });
});
