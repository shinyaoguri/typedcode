/**
 * 監督コードの控え (教員用・学生に配布しない) を組み立てる純関数 (#80, ADR-0012)。
 *
 * AuthorPage から分離してあるのは、AuthorPage が Monaco を import する (= テストの node 環境で
 * `window` 未定義により読めない) ため。本モジュールは shared + i18n のみに依存し純粋に保つ。
 */

import { isNoProctorCodeStartToken } from '@typedcode/shared';
import { type ExamResultSummary, formatProctorTokenForDisplay } from './examPackageAuthoring.js';
import { t } from './i18n/index.js';

/**
 * 控えのプレーンテキストを組み立てる。コードは平文 manifest に含まれず紛失すると復号不能なので、
 * 画面表示に加えて教員が durable に保存できるようにする。監督コードなしの試験 (#1624) では、コードの控えではなく置き場所の注意を書く。`now` は注入してテスト可能にする。
 */
export function buildProctorMemo(result: ExamResultSummary, filename: string, now: Date): string {
  const m = result.manifest;
  const omitted = isNoProctorCodeStartToken(result.proctorToken);
  const notes = omitted
    ? [t('author.token.omittedNotice'), t('author.memo.note3')]
    : [t('author.memo.note1'), t('author.memo.note2'), t('author.memo.note3')];
  return [
    t(omitted ? 'author.memo.titleOmitted' : 'author.memo.title'),
    '='.repeat(56),
    `${t('author.memo.generatedAt')}: ${now.toISOString()}`,
    '',
    `${t('author.result.proctorCodeLabel')}: ${omitted ? t('author.token.omitted') : formatProctorTokenForDisplay(result.proctorToken)}`,
    '',
    `${t('author.memo.problemFile')}: ${filename}`,
    `examId:      ${m.examId}`,
    `keyId:       ${m.keyId}`,
    `packageHash: ${result.packageHash}`,
    '',
    ...notes.map((note) => `- ${note}`),
    '',
  ].join('\n');
}
