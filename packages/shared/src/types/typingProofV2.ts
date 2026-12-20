/**
 * 新仕様 typing-proof@2 の proof の型 (#1141、system-spec §4.12 / §5.3)。
 *
 * typing-proof@1 の proof (`typingProofV1.ts`) との違いは、イベントが `posw` を持たず `edit` を持つこと、イベント型が
 * 増えること、token・署名 cp・問題パッケージが `@2` のものであること。式と payload の型は `specs/typingProofV2/` が正本で、
 * ここはそれを組み合わせた proof の形だけ。書き手 (`TypingProof` の v2 モード) は #1143 で、まだ無い。
 */

import type { EXAM_PACKAGE_SPEC_V2, AddedEventTypeV2 } from '../specs/typingProofV2/constants.js';
import type { EditV2, EventDataByTypeV2 } from '../specs/typingProofV2/events.js';
import type { SessionTokenPayloadV2, SignedCheckpointPayloadV2 } from '../specs/typingProofV2/payloads.js';
import type { SignedEnvelopeV1 } from '../specs/typingProofV1/payloads.js';
import type { EventType } from './events.js';
import type { CheckpointData, StoredEvent } from './proof.js';
import type { ExamProofBlockV1, ExportedProofV1, ProofBodyV1 } from './typingProofV1.js';

/** typing-proof@2 のイベント。PoSW は無い (`posw` のキーを持つイベントは hash を計算できず、チェーンの失敗になる) */
export interface StoredEventV2 extends Omit<StoredEvent, 'type' | 'data' | 'posw'> {
  type: EventType | AddedEventTypeV2;
  data: StoredEvent['data'] | EventDataByTypeV2[keyof EventDataByTypeV2];
  /** 編集の原因。`contentChange` だけが持ち、ほかの型では null */
  edit: EditV2 | null;
}

/** typing-proof@2 の proof の `exam` */
export interface ExamProofBlockV2 extends Omit<ExamProofBlockV1, 'packageSpec'> {
  packageSpec: typeof EXAM_PACKAGE_SPEC_V2;
}

/** typing-proof@2 の proof の cp (署名があれば signed-checkpoint@2 の envelope) */
export interface CheckpointDataV2 extends Omit<CheckpointData, 'signature'> {
  signature?: SignedEnvelopeV1<SignedCheckpointPayloadV2>;
}

/** typing-proof@2 の proof の `proof` */
export interface ProofBodyV2 extends Omit<ProofBodyV1, 'events'> {
  events: StoredEventV2[];
}

/** typing-proof@2 の proof.json。最上位のキーは typing-proof@1 と同じ */
export interface ExportedProofV2
  extends Omit<ExportedProofV1, 'specVersion' | 'proof' | 'checkpoints' | 'sessionStartToken' | 'exam'> {
  specVersion: 2;
  proof: ProofBodyV2;
  checkpoints?: CheckpointDataV2[];
  /** anchor が session のときだけ */
  sessionStartToken?: SignedEnvelopeV1<SessionTokenPayloadV2>;
  /** anchor が exam のときだけ */
  exam?: ExamProofBlockV2;
}
