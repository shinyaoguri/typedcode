/**
 * 封印された問題パッケージのファイル (`exam-package@2`) を扱う shared の手順の入口 (#1144)。
 *
 * editor が開く新仕様の版はここで決まる。`exam-package@1` は読むのをやめた (#1403)。開けない版の案内は、ここでは決めない
 * (`ui/components/examPackageIntake.ts`)。
 */

import {
  decryptExamPackageV2,
  examPackageCoreOfV2,
  hasNoProctorCodeKdfParams,
  isExamWithoutProctorCode,
  parseExamPackageV2,
  typingProofV2,
  verifyExamPackageFileV2WithRegistry,
  type ExamAuthorityKey,
  type ExamPackageDecryptResult,
  type ExamPackageFileV2,
  type ExamPackageParseResultV2,
  type ExamPackageSignatureResult,
} from '@typedcode/shared';

/** 封印された問題パッケージのファイル */
export type SealedExamPackage = ExamPackageFileV2;

/** untrusted な JSON を読む。違う版は `unsupportedVersion` を付けて断る */
export function parseSealedExamPackage(json: unknown): ExamPackageParseResultV2 {
  return parseExamPackageV2(json);
}

/** 出題者鍵の一覧で署名を確かめる。`registry` を省略するとアプリの一覧 */
export function verifySealedExamPackage(
  file: SealedExamPackage,
  registry?: readonly ExamAuthorityKey[]
): Promise<ExamPackageSignatureResult> {
  return verifyExamPackageFileV2WithRegistry(file, registry);
}

/** 監督コード (正準形) で復号する */
export function decryptSealedExamPackage(
  file: SealedExamPackage,
  startToken: string
): Promise<ExamPackageDecryptResult> {
  return decryptExamPackageV2(file, startToken);
}

/** 監督コードなしの試験 (#1624 / ADR-1624) かもしれないか。偽なら `opensWithoutProctorCode` を待たずに、監督コードが要る */
export function mayOpenWithoutProctorCode(file: SealedExamPackage): boolean {
  return hasNoProctorCodeKdfParams(file);
}

/** 監督コードなしの試験か (公開の固定値で開けるか)。署名は確かめない */
export function opensWithoutProctorCode(file: SealedExamPackage): Promise<boolean> {
  return isExamWithoutProctorCode(file);
}

/** root の anchor に束縛する packageHash */
export function sealedExamPackageHash(file: SealedExamPackage): string {
  return typingProofV2.computeExamPackageHashV2(examPackageCoreOfV2(file));
}

/**
 * 受験を Safe Exam Browser (SEB) の中で求めるか (#1054 / ADR-0064)。`seb` は暗号化しない側にあり、出題者の署名で
 * 守られる (監督コードの前に読める)。
 */
export function sealedExamPackageRequiresSeb(file: SealedExamPackage): boolean {
  return file.seb !== null;
}

/**
 * 出題者が指定した入力条件 (#1322 / ADR-1017)。指定していなければ null。SEB の指定と同じく暗号化しない側にあるので、
 * 監督コードの前に読める。
 */
export function sealedExamPackageInput(file: SealedExamPackage): typingProofV2.ExamPackageInputV2 | null {
  return file.input;
}
