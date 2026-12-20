import { describe, expect, it } from 'vitest';
import { isSessionTokenV1, tokenProofSpec } from '../sessionToken.js';

const legacyToken = {
  version: 1,
  payload: { sessionId: 's', fingerprintHash: 'f', issuedAt: 1, expiresAt: 2 },
  signature: 'sig',
  keyId: 'k',
};

describe('tokenProofSpec', () => {
  it('tells a legacy token from a session-token@1 envelope', () => {
    const v1Token = {
      ...legacyToken,
      payload: {
        ...legacyToken.payload,
        spec: 'typing-proof@1',
        kind: 'session-token',
        specVersion: 1,
        proofSpec: 'typing-proof@1',
      },
    };
    expect(tokenProofSpec(legacyToken)).toBe('legacy');
    expect(tokenProofSpec(v1Token)).toBe('typing-proof@1');
    expect(isSessionTokenV1(v1Token as never)).toBe(true);
    expect(isSessionTokenV1(legacyToken as never)).toBe(false);
  });

  it('treats an unrecognizable value as legacy', () => {
    expect(tokenProofSpec({})).toBe('legacy');
    expect(tokenProofSpec(null)).toBe('legacy');
  });
});
