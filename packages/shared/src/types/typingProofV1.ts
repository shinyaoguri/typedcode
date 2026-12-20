/**
 * 新仕様 typing-proof@1 の記録側の型 (#914、system-spec §4.11)。
 *
 * legacy 1.2.0 の `ExportedProof` / `ExamProofBlock` / `SessionStartToken` は変えず、別の型として持つ。
 * 式と payload の型は `specs/typingProofV1/` が正本で、ここはそれを組み合わせた proof の形だけ。
 */

import type {
  FinalHashInputV1,
  ProofModeV1,
  SessionTokenPayloadV1,
  SignedCheckpointPayloadV1,
  SignedEnvelopeV1,
} from '../specs/typingProofV1/index.js';
import type { FingerprintComponents } from './fingerprint.js';
import type { CheckpointData, StoredEvent } from './proof.js';

/** TypingProof が記録する仕様 (`spec` フィールド)。既定は legacy 1.2.0 */
export type ProofWriterSpec = 'legacy' | 'typing-proof@1' | 'typing-proof@2';

/**
 * typing-proof@1 の root の anchor の元 (`initializeV1` に渡す)。
 * root の anchor (`RootAnchorV1`) に、proof に載せる値 (token の envelope・exam の識別子) を足したもの。
 */
export type TypingProofV1AnchorSource =
  | { type: 'none' }
  | {
      type: 'session';
      /** session-token@1 の payload.serverNonce (root に焼く) */
      serverNonce: string;
      /** proof の `sessionStartToken` に載せる envelope */
      sessionStartToken: SignedEnvelopeV1<SessionTokenPayloadV1>;
    }
  | {
      type: 'exam';
      /** exam-package@1 の packageHash (`computeExamPackageHashV1`) */
      packageHash: string;
      examId: string;
      problemId: string;
      variant: string | null;
      /** 監督コード (正準形) */
      startToken: string;
      /** その問題の `computeBundleProblemHash` */
      problemContentHash: string;
    };

/** 記録状態の保存 (`SerializedProofState` / `LightweightProofState`) に載せる typing-proof@1 の文脈 */
export interface TypingProofV1Context {
  mode: ProofModeV1;
  anchor: TypingProofV1AnchorSource;
}

/** typing-proof@1 の proof の `exam` (root の exam anchor の元。`rootBinding` / `examProofVersion` は持たない) */
export interface ExamProofBlockV1 {
  packageSpec: 'exam-package@1';
  examId: string;
  problemId: string;
  variant: string | null;
  packageHash: string;
  problemContentHash: string;
  startToken: string;
}

/** typing-proof@1 の proof の cp (署名があれば signed-checkpoint@1 の envelope) */
export interface CheckpointDataV1 extends Omit<CheckpointData, 'signature'> {
  signature?: SignedEnvelopeV1<SignedCheckpointPayloadV1>;
}

/** typing-proof@1 の proof の `proof` (legacy の `SignatureData` から鍵なしの `signature` を除いたもの) */
export interface ProofBodyV1 {
  totalEvents: number;
  finalHash: string;
  startTime: number;
  endTime: number;
  events: StoredEvent[];
}

/**
 * typing-proof@1 の proof.json (`TypingProof.exportProofV1` の出力)。`filename` は呼び出し側が足す。
 * root は書かない (検証器が `mode`・`typingProofData`・`exam` / `sessionStartToken` から再計算する)。
 */
export interface ExportedProofV1 {
  kind: 'typing-proof';
  specVersion: 1;
  mode: ProofModeV1;
  /** 言語の履歴 (チェーンの `languageSet`) の最後 */
  language: string;
  /** `computeFinalHashV1(typingProofData)` */
  typingProofHash: string;
  typingProofData: FinalHashInputV1;
  proof: ProofBodyV1;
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
  checkpoints?: CheckpointDataV1[];
  /** anchor が session のときだけ */
  sessionStartToken?: SignedEnvelopeV1<SessionTokenPayloadV1>;
  /** anchor が exam のときだけ */
  exam?: ExamProofBlockV1;
  filename?: string;
  content: string;
}
