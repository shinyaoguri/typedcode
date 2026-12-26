/**
 * 封印された問題パッケージのファイル (`exam-package@1` / `exam-package@2`) を、版に合う shared の手順へ振り分ける (#1144)。
 *
 * 版はファイルの `specVersion` だけで決める。読み手を 1 つ選んだら、失敗しても別の版で読み直さない。振り分けは版を
 * 並べた switch で書くので、版を足して書き忘れると型検査で落ちる。開いてよい版かどうかは、ここでは決めない
 * (`ui/components/examPackageIntake.ts`)。
 */

import {
  decryptExamPackageV1,
  decryptExamPackageV2,
  examPackageCoreOfV1,
  examPackageCoreOfV2,
  parseExamPackageV1,
  parseExamPackageV2,
  typingProofV1,
  typingProofV2,
  verifyExamPackageFileV1WithRegistry,
  verifyExamPackageFileV2WithRegistry,
  type ExamAuthorityKey,
  type ExamPackageDecryptResultV1,
  type ExamPackageFileV1,
  type ExamPackageFileV2,
  type ExamPackageParseResultV1,
  type ExamPackageParseResultV2,
  type ExamPackageSignatureResult,
} from '@typedcode/shared';

/** 封印された問題パッケージのファイル。版は `specVersion` で見分ける */
export type SealedExamPackage = ExamPackageFileV1 | ExamPackageFileV2;

/** untrusted な JSON を、それが名乗る版の読み手で読む。知らない版は `@1` の読み手が `unsupportedVersion` を付けて断る */
export function parseSealedExamPackage(json: unknown): ExamPackageParseResultV1 | ExamPackageParseResultV2 {
  const isV2 = typeof json === 'object' && json !== null && (json as { specVersion?: unknown }).specVersion === 2;
  return isV2 ? parseExamPackageV2(json) : parseExamPackageV1(json);
}

/** 出題者鍵の一覧で署名を確かめる。`registry` を省略するとアプリの一覧 */
export function verifySealedExamPackage(
  file: SealedExamPackage,
  registry?: readonly ExamAuthorityKey[]
): Promise<ExamPackageSignatureResult> {
  switch (file.specVersion) {
    case 1:
      return verifyExamPackageFileV1WithRegistry(file, registry);
    case 2:
      return verifyExamPackageFileV2WithRegistry(file, registry);
  }
}

/** 監督コード (正準形) で復号する */
export function decryptSealedExamPackage(
  file: SealedExamPackage,
  startToken: string
): Promise<ExamPackageDecryptResultV1> {
  switch (file.specVersion) {
    case 1:
      return decryptExamPackageV1(file, startToken);
    case 2:
      return decryptExamPackageV2(file, startToken);
  }
}

/** root の anchor に束縛する packageHash */
export function sealedExamPackageHash(file: SealedExamPackage): string {
  switch (file.specVersion) {
    case 1:
      return typingProofV1.computeExamPackageHashV1(examPackageCoreOfV1(file));
    case 2:
      return typingProofV2.computeExamPackageHashV2(examPackageCoreOfV2(file));
  }
}

/**
 * 受験を Safe Exam Browser (SEB) の中で求めるか (#1054 / ADR-0064)。SEB の指定 (`seb`) を持つのは `exam-package@2` だけで、
 * `@1` は持てない (読み手が `seb` のキーを拒む)。`seb` は暗号化しない側にあり、出題者の署名で守られる (監督コードの前に読める)。
 */
export function sealedExamPackageRequiresSeb(file: SealedExamPackage): boolean {
  switch (file.specVersion) {
    case 1:
      return false;
    case 2:
      return file.seb !== null;
  }
}

/**
 * 出題者が指定した入力条件 (#1322 / ADR-1017)。指定していなければ null。SEB の指定と同じく `exam-package@2` だけが持ち、
 * 暗号化しない側にあるので、監督コードの前に読める。
 */
export function sealedExamPackageInput(file: SealedExamPackage): typingProofV2.ExamPackageInputV2 | null {
  switch (file.specVersion) {
    case 1:
      return null;
    case 2:
      return file.input;
  }
}
