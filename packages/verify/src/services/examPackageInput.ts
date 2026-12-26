/**
 * 問題パッケージ (従来の `.tcexam` / 新仕様の `exam-package@2`) のファイルの中身を読み、どの形式かを分ける
 * (#941 / #1141)。
 *
 * 分け方は verify-cli の `--exam-package` (`cli.ts`) と同じ: 中身が `kind` / `specVersion` を名乗れば新仕様のパッケージ
 * (shared の読み手で形を確かめる。署名・束縛の検証は proof ごとに仕様の入口が行う)、
 * 名乗らなければ従来の `.tcexam` (`parseExamPackageManifestResult`)。拡張子では分けない。DOM を持たない純関数。
 */
import { parseExamPackageManifestResult, parseExamPackageV2, type ExamPackageManifest } from '@typedcode/shared';
import { examPackageErrorKey, sealedExamPackageErrorKey, type ExamPackageErrorKey } from './examPackageError.js';
import { declaresNewFormat } from './proofVerification.js';

export type ExamPackageInput =
  | { ok: true; format: 'tcexam'; manifest: ExamPackageManifest }
  | { ok: true; format: 'exam-package@2'; json: unknown }
  | { ok: false; errorKey: ExamPackageErrorKey };

export function readExamPackageText(text: string): ExamPackageInput {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, errorKey: 'errors.examInvalidPackage' };
  }
  if (declaresNewFormat(json)) {
    const parsed = parseExamPackageV2(json);
    return parsed.ok
      ? { ok: true, format: 'exam-package@2', json }
      : { ok: false, errorKey: sealedExamPackageErrorKey(parsed.unsupportedVersion) };
  }
  const parsed = parseExamPackageManifestResult(json);
  return parsed.ok
    ? { ok: true, format: 'tcexam', manifest: parsed.manifest }
    : { ok: false, errorKey: examPackageErrorKey(parsed) };
}
