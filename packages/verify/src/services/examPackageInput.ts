/**
 * 問題パッケージ (従来の `.tcexam` / 新仕様の `exam-package@1`) のファイルの中身を読み、どちらの形式かを分ける (#941)。
 *
 * 分け方は verify-cli の `--exam-package` (`cli.ts`) と同じ: 中身が `kind` / `specVersion` を名乗れば `exam-package@1`
 * (shared の `parseExamPackageV1` で形を確かめる。署名・束縛の検証は typing-proof@1 の proof ごとに仕様の入口が行う)、
 * 名乗らなければ従来の `.tcexam` (`parseExamPackageManifestResult`)。拡張子では分けない。DOM を持たない純関数。
 */
import { parseExamPackageManifestResult, parseExamPackageV1, type ExamPackageManifest } from '@typedcode/shared';
import { examPackageErrorKey, type ExamPackageErrorKey } from './examPackageError.js';
import { declaresNewFormat } from './proofVerification.js';

export type ExamPackageInput =
  | { ok: true; format: 'tcexam'; manifest: ExamPackageManifest }
  | { ok: true; format: 'exam-package@1'; json: unknown }
  | { ok: false; errorKey: ExamPackageErrorKey };

export function readExamPackageText(text: string): ExamPackageInput {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, errorKey: 'errors.examInvalidPackage' };
  }
  if (declaresNewFormat(json)) {
    return parseExamPackageV1(json).ok
      ? { ok: true, format: 'exam-package@1', json }
      : { ok: false, errorKey: 'errors.examInvalidPackage' };
  }
  const parsed = parseExamPackageManifestResult(json);
  return parsed.ok
    ? { ok: true, format: 'tcexam', manifest: parsed.manifest }
    : { ok: false, errorKey: examPackageErrorKey(parsed) };
}
