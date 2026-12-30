/**
 * 監督コードなしの試験 (#1624 / ADR-1624、system-spec §4.12)。
 *
 * 形式は変えず、公開の固定値を監督コードにして封印した `exam-package@2` をそう呼ぶ。固定値は秘密ではないので、受け取った人は
 * 誰でも問題を読める。proof の `startToken` が固定値なら、開始の合図の後に始めたことの証拠 (`exam-t0`) にはならない。
 */

import type { ExamCipher, ExamKdfParams } from '../types/exam.js';
import { EXAM_KDF_PARAM_RANGES_V1 } from '../specs/typingProofV1/constants.js';
import { openExamCiphertext, sealExamPlaintextWithIv } from './examPackage.js';
import type { ExamPackageFileV2 } from './examPackageV2.js';

/** 監督コードなしの試験の `startToken` (正準形)。**変えると、前に書き出した試験と答案が監督コードありに見える** */
export const NO_PROCTOR_CODE_START_TOKEN = 'N0C0DE';

/** 監督コードなしの試験の Argon2id の params。公開の値を強くする意味が無いので、値域の下限 */
export const NO_PROCTOR_CODE_KDF_PARAMS: Readonly<ExamKdfParams> = Object.freeze({
  memKiB: EXAM_KDF_PARAM_RANGES_V1.memKiB.min,
  iterations: EXAM_KDF_PARAM_RANGES_V1.iterations.min,
  parallelism: EXAM_KDF_PARAM_RANGES_V1.parallelism.min,
});

/** 監督コード (正準形) が、監督コードなしの試験の固定値か */
export function isNoProctorCodeStartToken(startToken: string): boolean {
  return startToken === NO_PROCTOR_CODE_START_TOKEN;
}

/** params が監督コードなしの試験のものか。違えば、固定値で開けるかを確かめるまでもなく監督コードが要る */
export function hasNoProctorCodeKdfParams({ kdf }: Pick<ExamPackageFileV2, 'kdf'>): boolean {
  const { memKiB, iterations, parallelism } = NO_PROCTOR_CODE_KDF_PARAMS;
  return kdf.params.memKiB === memKiB && kdf.params.iterations === iterations && kdf.params.parallelism === parallelism;
}

/**
 * 監督コードなしの試験のファイルか: params が下限で、固定値で復号できる。下限の params で監督コードを付けた試験もあるので、
 * params だけでは決めない。署名は確かめないので、開くときは `verifyExamPackageFileV2WithRegistry` を通すこと。
 */
export async function isExamWithoutProctorCode(file: Pick<ExamPackageFileV2, 'kdf' | 'cipher'>): Promise<boolean> {
  return (await openExamWithoutProctorCode(file)) !== null;
}

/** 監督コードなしの試験の、暗号化の前の文字列。監督コードの要る試験なら null */
export async function openExamWithoutProctorCode(
  file: Pick<ExamPackageFileV2, 'kdf' | 'cipher'>
): Promise<string | null> {
  if (!hasNoProctorCodeKdfParams(file)) return null;
  const opened = await openExamCiphertext(file.kdf, file.cipher, NO_PROCTOR_CODE_START_TOKEN);
  return opened.ok ? opened.plaintext : null;
}

/**
 * `openExamWithoutProctorCode` で開いた文字列を、元と同じ暗号文に戻す (#1630)。params が監督コードなしの試験のものでなければ、
 * 鍵を導かずに null (届いた値の params で重い Argon2 を回さない)。
 */
export async function resealExamWithoutProctorCode(
  kdf: ExamPackageFileV2['kdf'],
  iv: string,
  plaintext: string
): Promise<ExamCipher | null> {
  if (!hasNoProctorCodeKdfParams({ kdf })) return null;
  return sealExamPlaintextWithIv(kdf, iv, plaintext, NO_PROCTOR_CODE_START_TOKEN);
}
