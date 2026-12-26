/**
 * 新仕様 typing-proof@2 の proof の型 (#1141、system-spec §4.12 / §5.3)。
 *
 * legacy 1.2.0 の `ExportedProof` / `ExamProofBlock` / `SessionStartToken` は変えず、別の型として持つ。式と payload の型は
 * `specs/typingProofV2/` が正本で、ここはそれを組み合わせた proof の形と、書き手 (`TypingProof.initializeV2`。#1175) が
 * 受け取って保存する値の形だけ。
 */

import type { ProofModeV1 } from '../specs/typingProofV1/constants.js';
import type { FinalHashInputV1 } from '../specs/typingProofV1/formulas.js';
import type { SignedEnvelopeV1 } from '../specs/typingProofV1/payloads.js';
import type { EXAM_PACKAGE_SPEC_V2 } from '../specs/typingProofV2/constants.js';
import type { EditV2 } from '../specs/typingProofV2/events.js';
import type { SessionTokenPayloadV2, SignedCheckpointPayloadV2 } from '../specs/typingProofV2/payloads.js';
import type { FingerprintComponents } from './fingerprint.js';
import type { CheckpointData, StoredEvent } from './proof.js';

/** TypingProof が記録する仕様 (`spec` フィールド)。既定は legacy 1.2.0 */
export type ProofWriterSpec = 'legacy' | 'typing-proof@2';

/**
 * typing-proof@2 の root の anchor の元 (`initializeV2` に渡す)。
 * root の anchor (`RootAnchorOf`) に、proof に載せる値 (token の envelope・exam の識別子) を足したもの。
 */
export type TypingProofV2AnchorSource =
  | { type: 'none' }
  | {
      type: 'session';
      /** session-token@2 の payload.serverNonce (root に焼く) */
      serverNonce: string;
      /** proof の `sessionStartToken` に載せる envelope */
      sessionStartToken: SignedEnvelopeV1<SessionTokenPayloadV2>;
    }
  | {
      type: 'exam';
      /** exam-package@2 の packageHash (`computeExamPackageHashV2`) */
      packageHash: string;
      examId: string;
      problemId: string;
      variant: string | null;
      /** 監督コード (正準形) */
      startToken: string;
      /** その問題の `computeBundleProblemHash` */
      problemContentHash: string;
    };

/** 記録状態の保存 (`SerializedProofState` / `LightweightProofState`) に載せる typing-proof@2 の文脈 */
export interface TypingProofV2Context {
  mode: ProofModeV1;
  anchor: TypingProofV2AnchorSource;
}

/** typing-proof@2 のイベント。PoSW は無い (`posw` のキーを持つイベントは hash を計算できず、チェーンの失敗になる) */
export interface StoredEventV2 extends Omit<StoredEvent, 'posw'> {
  /** 編集の原因。`contentChange` だけが持ち、ほかの型では null */
  edit: EditV2 | null;
}

/** typing-proof@2 の proof の `exam` (root の exam anchor の元。`rootBinding` / `examProofVersion` は持たない) */
export interface ExamProofBlockV2 {
  packageSpec: typeof EXAM_PACKAGE_SPEC_V2;
  examId: string;
  problemId: string;
  variant: string | null;
  packageHash: string;
  problemContentHash: string;
  startToken: string;
}

/** typing-proof@2 の proof の cp (署名があれば signed-checkpoint@2 の envelope) */
export interface CheckpointDataV2 extends Omit<CheckpointData, 'signature'> {
  signature?: SignedEnvelopeV1<SignedCheckpointPayloadV2>;
}

/** typing-proof@2 の proof の `proof` (legacy の `SignatureData` から鍵なしの `signature` を除いたもの) */
export interface ProofBodyV2 {
  totalEvents: number;
  finalHash: string;
  startTime: number;
  endTime: number;
  events: StoredEventV2[];
}

/**
 * typing-proof@2 の proof.json (`TypingProof.exportProofV2` の出力)。`filename` は呼び出し側が足す。
 * root は書かない (検証器が `mode`・`typingProofData`・`exam` / `sessionStartToken` から再計算する)。
 */
export interface ExportedProofV2 {
  kind: 'typing-proof';
  specVersion: 2;
  mode: ProofModeV1;
  /** 言語の履歴 (チェーンの `languageSet`) の最後 */
  language: string;
  /** `computeFinalHashV2(typingProofData)` */
  typingProofHash: string;
  typingProofData: FinalHashInputV1;
  proof: ProofBodyV2;
  /** 必須。`hash = SHA-256(UTF-8(C(components)))` (`computeFingerprintHashV1`) = `typingProofData.fingerprintHash` */
  fingerprint: {
    hash: string;
    components: FingerprintComponents;
  };
  /** hash の対象外の参考値 (legacy と同じ項目) */
  metadata: {
    userAgent: string;
    timestamp: string;
    isPureTyping: boolean;
  };
  checkpoints?: CheckpointDataV2[];
  /** anchor が session のときだけ */
  sessionStartToken?: SignedEnvelopeV1<SessionTokenPayloadV2>;
  /** anchor が exam のときだけ */
  exam?: ExamProofBlockV2;
  filename?: string;
  content: string;
}
