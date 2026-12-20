/**
 * セッション開始 token の仕様ごとの扱い (#935)。
 *
 * legacy の `SessionStartToken` (`version: 1`)・typing-proof@1 の `session-token@1`・typing-proof@2 の `session-token@2`
 * は別の形で、署名 cp の署名も別の仕様になる。1 つのセッションに違う仕様のタブが同居しうるので、token は
 * 「セッション × 仕様」で解決する (別の仕様の token を署名に使うと Worker が `SPEC_MISMATCH` で拒否する)。
 */

import { type typingProofV2, typingProofV1 } from '@typedcode/shared';
import type { SessionStartToken } from '@typedcode/shared';
import {
  LEGACY_PROOF_SPEC,
  TYPING_PROOF_V1_SPEC,
  TYPING_PROOF_V2_SPEC,
  type TabProofSpec,
} from '../config/proofSpec.js';

/** typing-proof@1 の session-token@1 (envelope) */
export type SessionTokenV1 = typingProofV1.SignedEnvelopeV1<typingProofV1.SessionTokenPayloadV1>;

/** typing-proof@2 の session-token@2 (envelope。#1175) */
export type SessionTokenV2 = typingProofV1.SignedEnvelopeV1<typingProofV2.SessionTokenPayloadV2>;

/** どれかの仕様の token。どの仕様にもある項目 (`payload.sessionId` / `issuedAt` / `signature` / `keyId`) だけを共通に読む */
export type AnySessionToken = SessionStartToken | SessionTokenV1 | SessionTokenV2;

/**
 * token の仕様。shared の `sessionTokenSpecOf` (payload の識別子で判別。署名は見ない) に従う。
 * 判別できない形は null で、どのタブの署名にも使わない (#1175。どれかの仕様とみなすと、Worker が拒否する要求を送り続ける)
 */
export function tokenProofSpec(token: unknown): TabProofSpec | null {
  const spec = typingProofV1.sessionTokenSpecOf(token);
  switch (spec) {
    case 'legacy-typing-proof@1.2.0':
      return LEGACY_PROOF_SPEC;
    case 'typing-proof@1':
      return TYPING_PROOF_V1_SPEC;
    case 'typing-proof@2':
      return TYPING_PROOF_V2_SPEC;
    case null:
      return null;
  }
}

/** token が legacy の SessionStartToken か (型の絞り込み) */
export function isLegacySessionToken(token: AnySessionToken | null | undefined): token is SessionStartToken {
  return token != null && tokenProofSpec(token) === LEGACY_PROOF_SPEC;
}

/** token が session-token@1 か (型の絞り込み) */
export function isSessionTokenV1(token: AnySessionToken | null | undefined): token is SessionTokenV1 {
  return token != null && tokenProofSpec(token) === TYPING_PROOF_V1_SPEC;
}

/** token が session-token@2 か (型の絞り込み) */
export function isSessionTokenV2(token: AnySessionToken | null | undefined): token is SessionTokenV2 {
  return token != null && tokenProofSpec(token) === TYPING_PROOF_V2_SPEC;
}
