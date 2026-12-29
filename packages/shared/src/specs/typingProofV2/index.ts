// 新仕様 typing-proof@2 の式・payload・入力の検査 (#1140、ADR-0068 決定 4 / ADR-0069)。式の正本は system-spec §4.12。
// 使う所: 書き手 (`TypingProof.initializeV2`。#1175) と editor、検証器 (#1141)、workers の発行 (`issuance.ts`。#1142)。
// 版の情報を持たない部品 (正準化 C・署名・fingerprintHash・contentHash・言語の履歴) は typingProofV1/ のものを使う
export * from './constants.js';
export { truncateRecordedTextV2, validateEventDataV2, validateEventEditV2 } from './events.js';
export type {
  CheckpointReceivedDataV2,
  EditV2,
  EnvironmentProbeDataV2,
  EventDataByTypeV2,
  RecordedTextV2,
  ReplacePerformedDataV2,
  ScreenshotFailedDataV2,
  SearchPerformedDataV2,
} from './events.js';
export {
  computeEventHashV2,
  computeFinalHashV2,
  computeRootV2,
  pickHashedEventFieldsV2,
  validateRootInputV2,
} from './formulas.js';
export type { HashedEventFieldsV2, RootAnchorV2, RootInputV2 } from './formulas.js';
export {
  computeCheckpointEnvelopeHashV2,
  computeCheckpointLinkHashV2,
  createSessionTokenV2,
  createSignedCheckpointV2,
  validateSebAttestationPayloadV1,
  validateSessionTokenPayloadV2,
  validateSignedCheckpointPayloadV2,
  validateSignedEnvelopeV2,
  verifySessionTokenV2,
  verifySignedCheckpointV2,
} from './payloads.js';
export type { SebAttestationPayloadV1, SessionTokenPayloadV2, SignedCheckpointPayloadV2 } from './payloads.js';
// editor は nonce を入れるクエリの名前だけを使う (中身は workers だけが読む。#1052)
export { SEB_NONCE_QUERY } from './sebNonce.js';
// exam-package@2 (#1172)。ファイルの読み書き (exam/examPackageV2.ts) の外から要る packageHash だけを出す
export { computeExamPackageHashV2 } from './examPackage.js';
export type { ExamPackageAssistV2, ExamPackageInputV2, ExamPackageSebV2 } from './examPackage.js';
