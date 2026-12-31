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

// exam-package@2 のファイル (#1172)。式は specs/typingProofV2/examPackage.ts
export {
  buildExamPackageV2,
  parseExamPackageV2,
  decryptExamPackageV2,
  verifyExamPackageFileV2WithRegistry,
  examPackageCoreOfV2,
} from './examPackageV2.js';
export type { ExamPackageBuildInputV2, ExamPackageFileV2, ExamPackageParseResultV2 } from './examPackageV2.js';
export type { ExamPackageDecryptResult } from './examPackageFile.js';

// 監督コードなしの試験 (#1624 / ADR-1624)。公開の固定値で封印した exam-package@2
export {
  NO_PROCTOR_CODE_START_TOKEN,
  NO_PROCTOR_CODE_KDF_PARAMS,
  hasNoProctorCodeKdfParams,
  isExamWithoutProctorCode,
  isNoProctorCodeStartToken,
} from './examWithoutProctorCode.js';

// 試験を開くリンク (#1603 / ADR-1603)。封印されたままのファイルを URL の `#` の後ろに入れる
export { decodeExamLinkHash, encodeExamLinkHash, isExamLinkHash, MAX_EXAM_LINK_LENGTH } from './examLink.js';

export { matchExamStarter } from './examStarter.js';
export { examAllowedLanguages, isExamLanguageAllowed, checkExamLanguage } from './examLanguage.js';
export type { ExamLanguageCheck } from './examLanguage.js';
export type { ExamStarterCheck, ExamStarterMatchResult, ExamStarterEventLike } from './examStarter.js';

export {
  CLASS_PACKAGE_SCHEMA,
  CLASS_PACKAGE_WITH_MATERIALS_SCHEMA,
  CLASS_PACKAGE_WITH_ASSIST_SCHEMA,
  CLASS_PACKAGE_WITH_SEB_SCHEMA,
  MAX_CLASS_MATERIALS_TOTAL_BYTES,
  parseClassPackage,
  readClassPackage,
  checkClassMaterials,
  ClassMaterialsError,
  parseClassPolicy,
  CLASS_POLICY_PRESETS,
  encodeClassPackage,
} from './classPackage.js';
export type {
  ClassMaterialEntry,
  ClassMaterialIssue,
  ClassMaterialIssueCode,
  ClassPackageInput,
  ClassPackageReadResult,
} from './classPackage.js';

// 提出 ZIP の教材の一覧と生成物、原本との照合 (ADR-0715 / #1258)
export {
  CLASS_ATTACHMENTS_SCHEMA,
  CLASS_ATTACHMENTS_FILENAME,
  CLASS_OUTPUTS_DIR,
  MAX_CLASS_OUTPUTS_TOTAL_BYTES,
  classTemplateName,
  sourceSha256,
  planClassAttachments,
  parseClassAttachments,
  checkClassAttachments,
} from './classAttachments.js';
export type {
  ClassAttachments,
  ClassAttachmentTab,
  ClassAttachmentMaterial,
  ClassAttachmentOutputFile,
  ClassAttachmentOutputs,
  ClassAttachmentTabInput,
  ClassAttachmentsPlan,
  ClassAttachmentCode,
  ClassAttachmentListing,
  ClassAttachmentProofInput,
  ClassAttachmentsFileInput,
  ClassAttachmentsCheckInput,
  ClassAttachmentDifferences,
  ClassAttachmentOutputsCheck,
  ClassAttachmentCheck,
} from './classAttachments.js';

// プログラムに渡す入力ファイルの規則 (#992 / #1256)。code-runtime は `@typedcode/shared/input-files` から読む
export {
  checkInputFiles,
  foldPath,
  normalizeInputPath,
  RESERVED_INPUT_NAMES,
  RESERVED_OUTPUT_DIR,
  INPUT_FILE_ISSUE_CODES,
  MAX_INPUT_FILES,
} from './inputFiles.js';
export type { InputFileIssue, InputFileIssueCode, InputFileEntry } from './inputFiles.js';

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
