/**
 * 試験を開くリンク (#1603 / ADR-1603) から、試験の作業スペースへ移る。
 *
 * リンクの中身は誰でも書き換えられる。運び方だけがファイルと違い、形式の検査 (`readExamPackage`) と、移る前の出題者の
 * 署名の検査 (`moveTo`) は、`/exam` でファイルを選んだときと同じものを通す。
 */

import { decodeExamLinkHash } from '@typedcode/shared';
import { readExamPackage } from '../ui/components/examPackageIntake.js';
import type { ExamFileError, ExamGatePlace } from '../ui/components/ExamStartGate.js';

/** 移ったら `moved`。移らなかったら、ファイルを選ぶ段に出す理由 */
export async function openExamLink(hash: string, moveTo: ExamGatePlace['moveTo']): Promise<'moved' | ExamFileError> {
  const text = await decodeExamLinkHash(hash);
  if (text === null) return 'invalid-link';
  const read = readExamPackage(text, { acceptsLegacy: false });
  if ('rejected' in read) return read.rejected === 'invalid-file' ? 'invalid-link' : read.rejected;
  if (read.format === 'legacy') return 'legacy-format';
  const { examId, variant } = read.manifest;
  // リンクにはファイル名が無いので、作問画面が付ける名前と同じ形にする (`author` の `createDistribution`)
  const filename = `${examId}${variant === null ? '' : `-${variant}`}.tcexam`;
  try {
    return await moveTo({ filename, file: read.manifest }, read.workspace);
  } catch {
    return 'move-failed';
  }
}
