/**
 * セッション開始 token の仕様ごとの扱い (#935)。
 *
 * legacy の `SessionStartToken` (`version: 1`) と、新仕様 typing-proof@1 の `session-token@1` は別の形で、
 * 署名 cp の署名も別の仕様になる。1 つのセッションに両方のタブが同居しうるので、token は「セッション × 仕様」で
 * 解決する (別の仕様の token を署名に使うと Worker が `SPEC_MISMATCH` で拒否する)。
 */

import { typingProofV1 } from '@typedcode/shared';
import type { SessionStartToken } from '@typedcode/shared';
import { LEGACY_PROOF_SPEC, TYPING_PROOF_V1_SPEC, type TabProofSpec } from '../config/proofSpec.js';

/** typing-proof@1 の session-token@1 (envelope) */
export type SessionTokenV1 = typingProofV1.SignedEnvelopeV1<typingProofV1.SessionTokenPayloadV1>;

/** どちらかの仕様の token。両方に共通する項目 (`payload.sessionId` / `issuedAt` / `signature` / `keyId`) だけを共通に読む */
export type AnySessionToken = SessionStartToken | SessionTokenV1;

/**
 * token の仕様。shared の `sessionTokenSpecOf` (payload の識別子で判別。署名は見ない) が session-token@1 と
 * 判別したものだけ新仕様で、それ以外 (legacy の `version: 1`・判別できない形) は legacy として扱う。
 */
export function tokenProofSpec(token: unknown): TabProofSpec {
  return typingProofV1.sessionTokenSpecOf(token) === typingProofV1.TYPING_PROOF_SPEC_V1
    ? TYPING_PROOF_V1_SPEC
    : LEGACY_PROOF_SPEC;
}

/** token が session-token@1 か (型の絞り込み) */
export function isSessionTokenV1(token: AnySessionToken | null | undefined): token is SessionTokenV1 {
  return token != null && tokenProofSpec(token) === TYPING_PROOF_V1_SPEC;
}
