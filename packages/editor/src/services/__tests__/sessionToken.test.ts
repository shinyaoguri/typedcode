import { describe, expect, it } from 'vitest';
import { isSessionTokenV1, isSessionTokenV2, tokenProofSpec } from '../sessionToken.js';

const legacyToken = {
  payload: { version: 1, sessionId: 's', fingerprintHash: 'f', issuedAt: 1, expiresAt: 2 },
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

  it('tells a session-token@2 envelope from a session-token@1 envelope (#1175)', () => {
    const v2Token = { payload: { kind: 'session-token', specVersion: 2, proofSpec: 'typing-proof@2' } };

    expect(tokenProofSpec(v2Token)).toBe('typing-proof@2');
    expect([isSessionTokenV1(v2Token as never), isSessionTokenV2(v2Token as never)]).toEqual([false, true]);
  });

  it.each([
    ['an empty object', {}],
    ['null', null],
    [
      'a token whose version and proof spec disagree',
      { payload: { kind: 'session-token', specVersion: 2, proofSpec: 'typing-proof@1' } },
    ],
    ['a newer token version', { payload: { kind: 'session-token', specVersion: 3, proofSpec: 'typing-proof@3' } }],
  ])('names no spec for %s instead of assuming legacy (#1175)', (_label, value) => {
    expect(tokenProofSpec(value)).toBeNull();
  });
});
