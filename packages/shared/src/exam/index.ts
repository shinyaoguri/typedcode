/**
 * 試験モード (ADR-0006) の暗号コア public surface
 */

export {
  canonicalizeStartToken,
  parseExamPackageManifest,
  parseExamPackageManifestResult,
  examPackageSigningCore,
  computeExamPackageHash,
  computeProblemContentHash,
  computeExamChainRoot,
  deriveExamKey,
  decryptExamPackage,
  buildExamPackage,
  verifyExamPackageSignature,
  verifyExamBinding,
  buildExamProofBlock,
  DEFAULT_EXAM_KDF_PARAMS,
} from './examPackage.js';

export {
  EXAM_BUNDLE_SCHEMA,
  parseExamBundle,
  decodeExamPlaintext,
  encodeExamBundle,
  computeBundleProblemHash,
} from './examBundle.js';

// exam-package@1 のファイル (#914)。式は specs/typingProofV1/examPackage.ts
export {
  buildExamPackageV1,
  parseExamPackageV1,
  decryptExamPackageV1,
  verifyExamPackageFileSignatureV1,
  verifyExamPackageFileV1WithRegistry,
  examPackageCoreOfV1,
} from './examPackageV1.js';
export type {
  ExamPackageFileV1,
  ExamPackageBuildInputV1,
  ExamPackageSignerV1,
  ExamPackageParseResultV1,
  ExamPackageDecryptResultV1,
} from './examPackageV1.js';

// exam-package@2 のファイル (#1172)。検証側が使う読み手だけを出す。書き出しと取込の分は、使う側 (#1144) が足す
export { parseExamPackageV2 } from './examPackageV2.js';

export { matchExamStarter } from './examStarter.js';
export { examAllowedLanguages, isExamLanguageAllowed, checkExamLanguage } from './examLanguage.js';
export type { ExamLanguageCheck } from './examLanguage.js';
export type { ExamStarterCheck, ExamStarterMatchResult, ExamStarterEventLike } from './examStarter.js';

export {
  CLASS_PACKAGE_SCHEMA,
  parseClassPackage,
  parseClassPolicy,
  CLASS_POLICY_PRESETS,
  encodeClassPackage,
} from './classPackage.js';

export type {
  ExamDecryptResult,
  ExamPackageSigner,
  ExamPackageBuildInput,
  ExamPackageSignatureResult,
  ExamTimeBox,
  ExamBindingVerificationResult,
  ExamIdentifierName,
  ExamVerifiedIdentifiers,
  VerifyExamBindingOptions,
  BuildExamProofBlockInput,
  ExamManifestParseResult,
  ExamManifestRejectionCode,
} from './examPackage.js';
