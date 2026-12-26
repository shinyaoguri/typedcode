/** 署名のテストで使う、使い捨ての鍵・token・要求 (#1453)。鍵はメモリにだけ置く */

import { createSessionStartToken } from '@typedcode/shared/checkpoint';
import type { CheckpointPublicKey, SessionStartToken, SignedCheckpointInput } from '@typedcode/shared/checkpoint';

export interface SigningFixture {
  registry: CheckpointPublicKey[];
  keyId: string;
  /** Worker の env に渡す秘密 JWK */
  privateJwk: string;
  key: CryptoKey;
  tokenFor(sessionId: string): Promise<SessionStartToken>;
}

export async function createSigningFixture(keyId: string): Promise<SigningFixture> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return {
    registry: [
      {
        keyId,
        algorithm: 'ECDSA-P256',
        publicKeyJwk: await crypto.subtle.exportKey('jwk', pair.publicKey),
        status: 'active',
        validFrom: '2020-01-01T00:00:00.000Z',
        environment: 'staging',
      },
    ],
    keyId,
    privateJwk: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)),
    key: pair.privateKey,
    tokenFor: (sessionId) =>
      createSessionStartToken(
        { sessionId, fingerprintHash: 'f'.repeat(64) },
        {
          serverNonce: '0'.repeat(64),
          issuedAt: new Date(Date.now() - 60_000).toISOString(),
          turnstileVerified: true,
          hostname: 'editor.test',
          action: 'session_start',
        },
        { keyId, privateKey: pair.privateKey }
      ),
  };
}

export function checkpointInput(overrides: Partial<SignedCheckpointInput> = {}): SignedCheckpointInput {
  return {
    sessionId: 'session-under-test',
    tabId: 'tab-1',
    checkpointIndex: 0,
    eventIndex: 99,
    initialEventChainHash: 'a'.repeat(64),
    chainHash: 'b'.repeat(64),
    contentHash: 'c'.repeat(64),
    previousSignedCheckpointHash: null,
    totalEventsSincePrevious: 100,
    clientTimestamp: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}
