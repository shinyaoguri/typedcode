import { describe, expect, it } from 'vitest';
import { isSessionTokenV2, tokenProofSpec } from '../sessionToken.js';

const legacyToken = {
  payload: { version: 1, sessionId: 's', fingerprintHash: 'f', issuedAt: 1, expiresAt: 2 },
  signature: 'sig',
  keyId: 'k',
};

describe('tokenProofSpec', () => {
  it('tells a legacy token from a session-token@2 envelope (#1175)', () => {
    const v2Token = { payload: { kind: 'session-token', specVersion: 2, proofSpec: 'typing-proof@2' } };

    expect([legacyToken, v2Token].map(tokenProofSpec)).toEqual(['legacy', 'typing-proof@2']);
    expect([legacyToken, v2Token].map((token) => isSessionTokenV2(token as never))).toEqual([false, true]);
  });

  it.each([
    ['an empty object', {}],
    ['null', null],
    [
      'a token whose version and proof spec disagree',
      { payload: { kind: 'session-token', specVersion: 2, proofSpec: 'typing-proof@1' } },
    ],
    [
      'a session-token@1, which is no longer read (#1403)',
      { payload: { kind: 'session-token', specVersion: 1, proofSpec: 'typing-proof@1' } },
    ],
    ['a newer token version', { payload: { kind: 'session-token', specVersion: 3, proofSpec: 'typing-proof@3' } }],
  ])('names no spec for %s instead of assuming legacy (#1175)', (_label, value) => {
    expect(tokenProofSpec(value)).toBeNull();
  });
});
