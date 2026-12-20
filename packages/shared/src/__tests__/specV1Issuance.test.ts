/**
 * workers 向けの発行・照合の関数 (#915、`specs/typingProofV1/issuance.ts`)。
 *
 * 発行物は #913 の検証 (`verifySessionTokenV1` / `verifySignedCheckpointV1`) が受理すること、registry での
 * 検証が検証器の `checkSessionAnchor` と同じ順で落とすこと、token の種類の判別を固定する。
 * 鍵はテストごとに作るテスト鍵で、公開鍵だけを registry に入れる。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { createSessionStartToken } from '../sessionStartToken.js';
import {
  ISSUABLE_SPEC_IDS,
  LEGACY_TYPING_PROOF_SPEC_ID,
  TYPING_PROOF_SPEC_V1,
  importVerifyKeyV1,
  isIssuableSpecId,
  issueSessionTokenV1,
  sessionTokenSpecOf,
  signCheckpointV1,
  verifySessionTokenV1,
  verifySessionTokenV1WithRegistry,
  verifySignedCheckpointV1,
  type SessionTokenPayloadV1,
  type SignedEnvelopeV1,
} from '../specs/typingProofV1/index.js';
import { REGISTERED_SPEC_IDS } from '../specs/types.js';
import { V1_ISSUED_AT, createV1TestKeys, type V1TestKeys } from './fixtures/typingProofV1Fixtures.js';

const INPUT = { sessionId: 'issuance-session', fingerprintHash: 'f'.repeat(64) };
const SERVER_CONTEXT = {
  serverNonce: 'a'.repeat(64),
  issuedAt: V1_ISSUED_AT,
  turnstileVerified: true,
  hostname: 'typedcode.dev',
  action: 'create_tab',
};

let keys: V1TestKeys;
let publicKey: CryptoKey;
let token: SignedEnvelopeV1<SessionTokenPayloadV1>;

beforeAll(async () => {
  keys = await createV1TestKeys();
  publicKey = await importVerifyKeyV1(keys.checkpointEntry.publicKeyJwk);
  token = await issueSessionTokenV1(INPUT, SERVER_CONTEXT, keys.checkpoint);
});

describe('issueSessionTokenV1', () => {
  it('issues a session-token@1 that verifySessionTokenV1 accepts', async () => {
    const verified = await verifySessionTokenV1(token, publicKey);
    expect(verified.valid).toBe(true);
  });

  it('copies the legacy session start input and server context into the payload', () => {
    expect(token.payload).toMatchObject({ ...INPUT, ...SERVER_CONTEXT });
  });
});

describe('signCheckpointV1', () => {
  const checkpointInput = {
    sessionId: 'issuance-session',
    tabId: 'tab-1',
    checkpointIndex: 0,
    eventIndex: 9,
    initialEventChainHash: 'a'.repeat(64),
    chainHash: 'b'.repeat(64),
    contentHash: 'c'.repeat(64),
    previousSignedCheckpointHash: null,
    totalEventsSincePrevious: 10,
    clientTimestamp: '2026-12-01T00:00:01.000Z',
  };
  const serverContext = { serverTimestamp: '2026-12-01T00:00:02.000Z', firstSeenAt: '2026-12-01T00:00:02.000Z' };

  it('signs a signed-checkpoint@1 that verifySignedCheckpointV1 accepts', async () => {
    const envelope = await signCheckpointV1(checkpointInput, serverContext, keys.checkpoint);
    expect((await verifySignedCheckpointV1(envelope, publicKey)).valid).toBe(true);
  });

  it('copies the legacy checkpoint input and server context into the payload', async () => {
    const envelope = await signCheckpointV1(checkpointInput, serverContext, keys.checkpoint);
    expect(envelope.payload).toMatchObject({ ...checkpointInput, ...serverContext });
  });
});

describe('verifySessionTokenV1WithRegistry', () => {
  it('accepts a token signed by a registry key and reports the key environment', async () => {
    const result = await verifySessionTokenV1WithRegistry(token, [keys.checkpointEntry]);
    expect(result).toEqual({
      valid: true,
      keyId: keys.checkpointEntry.keyId,
      environment: 'production',
      keyStatus: 'trusted',
    });
  });

  it('rejects a token whose keyId is not in the registry without checking the signature', async () => {
    const result = await verifySessionTokenV1WithRegistry({ ...token, keyId: 'not-registered' }, [
      keys.checkpointEntry,
    ]);
    expect(result).toMatchObject({ valid: false, unknownKey: true, keyStatus: 'unknown' });
  });

  it('rejects a token whose payload was changed after signing', async () => {
    const tampered = { ...token, payload: { ...token.payload, sessionId: 'other-session' } };
    const result = await verifySessionTokenV1WithRegistry(tampered, [keys.checkpointEntry]);
    expect(result.valid).toBe(false);
  });

  it('rejects a token issued before the registry key became valid', async () => {
    const notYetValid = { ...keys.checkpointEntry, validFrom: '2026-12-31T00:00:00.000Z' };
    const result = await verifySessionTokenV1WithRegistry(token, [notYetValid]);
    expect(result).toMatchObject({ valid: false, keyStatus: 'not-yet-valid' });
  });

  it('rejects a legacy version 1 token even when its signature is valid', async () => {
    const legacy = await createSessionStartToken(INPUT, SERVER_CONTEXT, keys.checkpoint);
    const result = await verifySessionTokenV1WithRegistry(legacy, [keys.checkpointEntry]);
    expect(result.valid).toBe(false);
  });

  it('rejects a value that is not an envelope as malformed, not as an unknown key', async () => {
    const result = await verifySessionTokenV1WithRegistry(null, [keys.checkpointEntry]);
    expect({ valid: result.valid, unknownKey: result.unknownKey }).toEqual({ valid: false, unknownKey: undefined });
  });

  it('rejects a token when the registry public key cannot be imported', async () => {
    const broken = { ...keys.checkpointEntry, publicKeyJwk: { kty: 'EC', crv: 'P-256', x: 'AA', y: 'AA' } };
    const result = await verifySessionTokenV1WithRegistry(token, [broken]);
    expect(result).toMatchObject({ valid: false, keyId: broken.keyId });
  });
});

describe('sessionTokenSpecOf', () => {
  it('identifies a session-token@1 as a typing-proof@1 token', () => {
    expect(sessionTokenSpecOf(token)).toBe(TYPING_PROOF_SPEC_V1);
  });

  it('identifies a version 1 token as a legacy token', async () => {
    const legacy = await createSessionStartToken(INPUT, SERVER_CONTEXT, keys.checkpoint);
    expect(sessionTokenSpecOf(legacy)).toBe(LEGACY_TYPING_PROOF_SPEC_ID);
  });

  it.each([
    ['an empty payload', { payload: {} }],
    ['an unknown version', { payload: { version: 2 } }],
    ['a missing payload', {}],
    ['a non-object', 'token'],
  ])('returns null for %s', (_label, value) => {
    expect(sessionTokenSpecOf(value)).toBeNull();
  });
});

describe('issuable spec ids', () => {
  // 期限付きの例外 (#1142): typing-proof@2 は発行が検証器 (#1141) より先にある。main に入れるのは #1141 の後で、
  // #1141 を取り込むとこのテストは落ちる。そのとき、この例外のコミットを戻して元のテストにする:
  // 発行できる仕様は、すべて検証器が読める (`ISSUABLE_SPEC_IDS` の全部が `REGISTERED_SPEC_IDS` にある)
  it('are registered spec ids that the verifier can read, except typing-proof@2 until #1141', () => {
    const registered: readonly string[] = REGISTERED_SPEC_IDS;
    expect(ISSUABLE_SPEC_IDS.filter((id) => !registered.includes(id))).toEqual(['typing-proof@2']);
  });

  it.each([['typing-proof@3'], [null], [1]])('rejects %s as an issuable spec id', (value) => {
    expect(isIssuableSpecId(value)).toBe(false);
  });
});
