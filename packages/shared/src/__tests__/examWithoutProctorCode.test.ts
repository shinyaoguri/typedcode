/**
 * 監督コードなしの試験 (#1624 / ADR-1624) の固定値と判定。固定値は既に書き出した試験と答案が持つ値なので、変わったら気づけるように縛る。
 */

import { describe, expect, it } from 'vitest';
import { canonicalizeStartToken } from '../exam/examPackage.js';
import {
  NO_PROCTOR_CODE_KDF_PARAMS,
  NO_PROCTOR_CODE_START_TOKEN,
  isExamWithoutProctorCode,
} from '../exam/examWithoutProctorCode.js';
import { buildExamPackageV2, decryptExamPackageV2, type ExamPackageFileV2 } from '../exam/examPackageV2.js';
import { EXAM_BUNDLE_SCHEMA } from '../exam/examBundle.js';
import type { ExamBundle, ExamKdfParams } from '../types/exam.js';
import { createTestKeys } from './fixtures/recordedProofFixtures.js';

const BUNDLE: ExamBundle = { schema: EXAM_BUNDLE_SCHEMA, problems: [{ problemId: 'p1', statement: '# Problem 1' }] };

async function seal(startToken: string, params: ExamKdfParams): Promise<ExamPackageFileV2> {
  return buildExamPackageV2(
    {
      examId: 'exam-1',
      problemId: 'bundle',
      variant: null,
      kdf: { salt: '00112233445566778899aabbccddeeff', params },
      releaseTime: '2026-12-01T00:00:00.000Z',
      deadline: '2026-12-01T02:00:00.000Z',
      allowed: { languages: ['c'] },
      seb: null,
      input: null,
    },
    BUNDLE,
    startToken,
    (await createTestKeys()).examAuthority
  );
}

describe('exam without a proctor code', () => {
  it('keeps the published token and Argon2id params, and the token is already canonical', () => {
    expect([NO_PROCTOR_CODE_START_TOKEN, NO_PROCTOR_CODE_KDF_PARAMS]).toEqual([
      'N0C0DE',
      { memKiB: 256, iterations: 1, parallelism: 1 },
    ]);
    expect(canonicalizeStartToken(NO_PROCTOR_CODE_START_TOKEN)).toBe(NO_PROCTOR_CODE_START_TOKEN);
  });

  it('recognizes a file sealed with the published token, which anyone can open', async () => {
    const file = await seal(NO_PROCTOR_CODE_START_TOKEN, { ...NO_PROCTOR_CODE_KDF_PARAMS });
    expect(await isExamWithoutProctorCode(file)).toBe(true);
    expect(await decryptExamPackageV2(file, NO_PROCTOR_CODE_START_TOKEN)).toMatchObject({ ok: true, bundle: BUNDLE });
  });

  it('still asks for the code of an exam that has the same params but another code', async () => {
    expect(await isExamWithoutProctorCode(await seal('ABCD2345', { ...NO_PROCTOR_CODE_KDF_PARAMS }))).toBe(false);
  });

  it('does not try the published token on a file whose params are stronger', async () => {
    const file = await seal(NO_PROCTOR_CODE_START_TOKEN, { memKiB: 512, iterations: 1, parallelism: 1 });
    expect(await isExamWithoutProctorCode(file)).toBe(false);
  });
});
