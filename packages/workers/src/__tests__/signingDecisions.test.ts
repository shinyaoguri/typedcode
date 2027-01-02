/**
 * /api/checkpoint/sign の判定 (signingDecisions.ts) のユニットテスト。
 * KV も時計も鍵も要らない純関数なので、値だけを渡して確かめる。応答・ログ・KV との組み合わせは checkpoint.test.ts。
 */

import { describe, expect, it } from 'vitest';
import { SESSION_TOKEN_MAX_AGE_MS } from '@typedcode/shared/checkpoint';
import type { CheckpointPublicKey, SignedCheckpointInput } from '@typedcode/shared/checkpoint';
import {
  SESSION_MAX_CHECKPOINTS,
  judgeAgainstRecord,
  judgeContinuation,
  judgeTokenUse,
  type IssuedCheckpointEnvelope,
  type SessionRecord,
  type TokenUseContext,
} from '../signingDecisions.js';

const NOW_ISO = '2026-06-04T12:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);

function makeInput(overrides: Partial<SignedCheckpointInput> = {}): SignedCheckpointInput {
  return {
    sessionId: 'test-session',
    tabId: 'tab-1',
    checkpointIndex: 5,
    eventIndex: 599,
    initialEventChainHash: 'a'.repeat(64),
    chainHash: 'b'.repeat(64),
    contentHash: 'c'.repeat(64),
    previousSignedCheckpointHash: 'd'.repeat(64),
    totalEventsSincePrevious: 100,
    clientTimestamp: NOW_ISO,
    ...overrides,
  };
}

/** `makeInput()` (index 5) に署名した直後の record */
function makeRecord(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    firstSeenAt: '2026-06-04T11:00:00.000Z',
    lastCheckpointIndex: 5,
    lastServerTimestamp: '2026-06-04T11:59:50.000Z',
    signedCount: 6,
    lastEnvelope: { payload: makeInput(), signature: 'ff', keyId: 'k' } as unknown as IssuedCheckpointEnvelope,
    ...overrides,
  };
}

describe('judgeAgainstRecord', () => {
  it('proceeds to signing when the tab has no record yet', () => {
    expect(judgeAgainstRecord(makeInput({ checkpointIndex: 0 }), null)).toEqual({ kind: 'sign' });
  });

  it('proceeds to signing when the index advances', () => {
    expect(judgeAgainstRecord(makeInput({ checkpointIndex: 6 }), makeRecord())).toEqual({ kind: 'sign' });
  });

  it('replays the stored envelope for the same index and content even if clientTimestamp differs', () => {
    const record = makeRecord();
    const verdict = judgeAgainstRecord(makeInput({ clientTimestamp: '2026-06-04T12:00:09.000Z' }), record);
    expect(verdict).toEqual({ kind: 'replay', envelope: record.lastEnvelope });
  });

  it('rejects the same index with different content as CHECKPOINT_CONFLICT', () => {
    expect(judgeAgainstRecord(makeInput({ chainHash: 'e'.repeat(64) }), makeRecord())).toEqual({
      kind: 'reject',
      rejection: {
        status: 409,
        body: { error: 'checkpointIndex 5 already signed with different content', code: 'CHECKPOINT_CONFLICT' },
      },
    });
  });

  it.each([
    ['an earlier index', 4, makeRecord()],
    ['the same index when the record keeps no envelope to replay', 5, makeRecord({ lastEnvelope: undefined })],
  ])('rejects %s as NON_MONOTONIC', (_label, checkpointIndex, record) => {
    expect(judgeAgainstRecord(makeInput({ checkpointIndex }), record)).toEqual({
      kind: 'reject',
      rejection: {
        status: 409,
        body: { error: 'checkpointIndex must be strictly greater than 5', code: 'NON_MONOTONIC' },
      },
    });
  });

  it('rejects a new checkpoint once signedCount reaches the cap', () => {
    const input = makeInput({ checkpointIndex: 6 });
    expect(judgeAgainstRecord(input, makeRecord({ signedCount: SESSION_MAX_CHECKPOINTS - 1 }))).toEqual({
      kind: 'sign',
    });
    expect(judgeAgainstRecord(input, makeRecord({ signedCount: SESSION_MAX_CHECKPOINTS }))).toEqual({
      kind: 'reject',
      rejection: {
        status: 429,
        body: { error: 'Session signedCount exceeds limit (50000)', code: 'SESSION_LIMIT_EXCEEDED' },
      },
    });
  });

  it('still replays an identical retry after signedCount reached the cap', () => {
    const record = makeRecord({ signedCount: SESSION_MAX_CHECKPOINTS });
    expect(judgeAgainstRecord(makeInput(), record).kind).toBe('replay');
  });
});

describe('judgeContinuation', () => {
  it('continues a record signed under the spec of the token', () => {
    const record = makeRecord({ proofSpec: 'typing-proof@2' });
    expect(judgeContinuation(record, 6, 'typing-proof@2', NOW_ISO)).toEqual({ ok: true });
  });

  it.each([
    ['without proofSpec', undefined],
    ['that names the legacy spec', 'legacy-typing-proof@1.2.0'],
  ] as const)('does not continue a legacy record %s', (_label, proofSpec) => {
    expect(judgeContinuation(makeRecord({ proofSpec }), 6, 'typing-proof@2', NOW_ISO)).toMatchObject({
      ok: false,
      rejection: { status: 409, body: { code: 'SPEC_MISMATCH' } },
    });
  });

  it('rejects a missing record only for a non-first checkpoint, reporting the given time', () => {
    expect(judgeContinuation(null, 0, 'typing-proof@2', NOW_ISO)).toEqual({ ok: true });
    expect(judgeContinuation(null, 1, 'typing-proof@2', NOW_ISO)).toMatchObject({
      ok: false,
      rejection: { status: 409, body: { code: 'SESSION_RECORD_MISSING', serverTimestamp: NOW_ISO } },
    });
  });
});

describe('judgeTokenUse', () => {
  function context(overrides: Partial<TokenUseContext> = {}): TokenUseContext {
    return {
      tokenPayload: { sessionId: 'test-session', issuedAt: NOW_ISO },
      tokenSpec: 'typing-proof@2',
      tokenEnvironment: 'production',
      signingEntry: { environment: 'production' } as CheckpointPublicKey,
      sessionId: 'test-session',
      requestedSpec: undefined,
      nowMs: NOW_MS,
      ...overrides,
    };
  }

  it('expires a token strictly after the max age, measured from the given time', () => {
    expect(judgeTokenUse(context({ nowMs: NOW_MS + SESSION_TOKEN_MAX_AGE_MS }))).toEqual({ ok: true });
    expect(judgeTokenUse(context({ nowMs: NOW_MS + SESSION_TOKEN_MAX_AGE_MS + 1 }))).toMatchObject({
      ok: false,
      rejection: { status: 401, body: { code: 'TOKEN_EXPIRED' } },
    });
  });

  it('reports the first failing check in the order environment, sessionId, expiry, spec', () => {
    const failures: Array<[string, Partial<TokenUseContext>]> = [
      ['TOKEN_INVALID', { tokenEnvironment: 'staging' }],
      ['TOKEN_SESSION_MISMATCH', { sessionId: 'other-session' }],
      ['TOKEN_EXPIRED', { nowMs: NOW_MS + SESSION_TOKEN_MAX_AGE_MS + 1 }],
      // 発行できる仕様が 1 つの間は、要求の読み取り (readRequestedProofSpec) が先に落とすので、型の外の値で見る
      ['SPEC_MISMATCH', { requestedSpec: 'typing-proof@3' as TokenUseContext['requestedSpec'] }],
    ];
    // i 番目以降の不備をすべて重ねると、i 番目の理由で断られる
    const reported = failures.map((_, i) => {
      const use = judgeTokenUse(context(Object.assign({}, ...failures.slice(i).map(([, override]) => override))));
      return use.ok ? 'ok' : use.rejection.body.code;
    });
    expect(reported).toEqual(failures.map(([code]) => code));
  });
});
