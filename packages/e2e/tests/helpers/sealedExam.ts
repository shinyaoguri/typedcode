import { writeFileSync } from 'node:fs';
import { test, type Page } from '@playwright/test';
import { buildExamPackageV2, EXAM_BUNDLE_SCHEMA } from '@typedcode/shared';
import { trustFreshAuthorityKey } from './examAuthoring.js';
import { loadExamFixture } from './examFixture.js';

/**
 * 条件を付けた exam-package@2 を、使い捨ての出題者鍵でその場で封印する (SEB の指定 #1054、入力条件 #1322)。editor にはその鍵を
 * 信頼させ、dev の上書き (localStorage `typedcode.dev.proofSpec=typing-proof@2`) で開けるようにする。
 */

/** 監督コード (正準形) */
export const START_TOKEN = 'ABCD2345';

export interface SealedExam {
  path: string;
  /** verify-cli に渡す出題者鍵の一覧 */
  keysModule: string;
}

export async function sealExam(
  page: Page,
  exam: Pick<Parameters<typeof buildExamPackageV2>[0], 'examId' | 'seb' | 'input'> & {
    problems: { problemId: string; statement: string }[];
    /** 使える言語 (既定は C だけ) */
    languages?: string[];
  }
): Promise<SealedExam> {
  // 出題者鍵の一覧 (fixtures/exam/authority-keys.mjs) の配信にだけ要る
  if (!loadExamFixture()) {
    if (process.env.CI)
      throw new Error('exam fixture is missing: `npm run setup -w @typedcode/e2e` did not generate it');
    test.skip(true, 'exam fixture 未生成 (npm run setup -w @typedcode/e2e で作る)');
  }
  const { examId, seb, input, problems, languages = ['c'] } = exam;
  const keyId = `exam-e2e-author-${examId}`;
  const keys = await trustFreshAuthorityKey(page, keyId);
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
  const privateKey = await crypto.subtle.importKey('jwk', keys.privateJwk, algorithm, false, ['sign']);
  const file = await buildExamPackageV2(
    {
      examId,
      problemId: 'bundle',
      variant: null,
      kdf: { salt: '00112233445566778899aabbccddeeff', params: { memKiB: 256, iterations: 1, parallelism: 1 } },
      releaseTime: '2026-01-01T00:00:00.000Z',
      deadline: '2999-12-31T23:59:59.999Z',
      allowed: { languages },
      seb,
      input,
    },
    { schema: EXAM_BUNDLE_SCHEMA, problems },
    START_TOKEN,
    { keyId, privateKey }
  );
  await page.addInitScript(() => window.localStorage.setItem('typedcode.dev.proofSpec', 'typing-proof@2'));
  const path = test.info().outputPath(`${examId}.tcexam`);
  writeFileSync(path, JSON.stringify(file));
  return { path, keysModule: keys.keysModule };
}
