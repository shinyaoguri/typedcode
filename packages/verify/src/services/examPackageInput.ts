/**
 * 問題パッケージ (従来の `.tcexam` / 新仕様の `exam-package@1`・`exam-package@2`) のファイルの中身を読み、どの形式かを分ける
 * (#941 / #1141)。
 *
 * 分け方は verify-cli の `--exam-package` (`cli.ts`) と同じ: 中身が `kind` / `specVersion` を名乗れば新仕様のパッケージ
 * (名乗った版の shared の読み手で形を確かめる。署名・束縛の検証は proof ごとに仕様の入口が行う)、
 * 名乗らなければ従来の `.tcexam` (`parseExamPackageManifestResult`)。拡張子では分けない。DOM を持たない純関数。
 */
import {
  parseExamPackageManifestResult,
  parseExamPackageV1,
  parseExamPackageV2,
  type ExamPackageManifest,
} from '@typedcode/shared';
import { examPackageErrorKey, type ExamPackageErrorKey } from './examPackageError.js';
import { declaresNewFormat } from './proofVerification.js';

export type ExamPackageInput =
  | { ok: true; format: 'tcexam'; manifest: ExamPackageManifest }
  | { ok: true; format: 'exam-package@1' | 'exam-package@2'; json: unknown }
  | { ok: false; errorKey: ExamPackageErrorKey };

export function readExamPackageText(text: string): ExamPackageInput {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, errorKey: 'errors.examInvalidPackage' };
  }
  if (declaresNewFormat(json)) {
    // 読み手は名乗った版との完全一致で選ぶ (ADR-0053)。失敗しても別の版では読み直さない
    const declaresV2 = (json as { specVersion?: unknown }).specVersion === 2;
    const parsed = declaresV2 ? parseExamPackageV2(json) : parseExamPackageV1(json);
    return parsed.ok
      ? { ok: true, format: declaresV2 ? 'exam-package@2' : 'exam-package@1', json }
      : { ok: false, errorKey: 'errors.examInvalidPackage' };
  }
  const parsed = parseExamPackageManifestResult(json);
  return parsed.ok
    ? { ok: true, format: 'tcexam', manifest: parsed.manifest }
    : { ok: false, errorKey: examPackageErrorKey(parsed) };
}
