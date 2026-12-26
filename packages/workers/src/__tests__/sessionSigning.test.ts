/**
 * Durable Object の中の署名 (`SessionSigning`。ADR-1416) のテスト。
 *
 * 模擬するのは保存先・時計・KV の読み取りだけで、判定と署名は本物。割り込みは Node の Promise でも同じ形で起きるので
 * ここで見る。追い出し・確定・アラームの起動は `checkpointSession.workerd.test.ts` が本物の実行環境で見る。
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LEGACY_TYPING_PROOF_SPEC_ID,
  SESSION_TOKEN_MAX_AGE_MS,
  TYPING_PROOF_SPEC_V2,
} from '@typedcode/shared/checkpoint';
import type { SignedCheckpointInput } from '@typedcode/shared/checkpoint';
import { SessionSigning, type SessionSignOutcome } from '../sessionSigning.js';
import {
  SESSION_MAX_CHECKPOINTS,
  reject,
  type ErrorBody,
  type SessionRecord,
  type StageResult,
} from '../signingDecisions.js';
import { rejectStateUnavailable, type ResolvedSigner } from '../signingSteps.js';
import { FakeSessionStorage } from './fakeSessionStorage.js';
import { checkpointInput, createSigningFixture } from './signingFixtures.js';

const START_MS = Date.parse('2026-12-01T00:00:00.000Z');
const LIFETIME_MS = SESSION_TOKEN_MAX_AGE_MS;
const ROW = 'tab:tab-1';

const iso = (ms: number) => new Date(ms).toISOString();

function recordAt(lastSignedMs: number, overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    proofSpec: LEGACY_TYPING_PROOF_SPEC_ID,
    firstSeenAt: iso(START_MS - 1000),
    lastCheckpointIndex: 4,
    lastServerTimestamp: iso(lastSignedMs),
    signedCount: 5,
    ...overrides,
  };
}

describe('SessionSigning', () => {
  let signer: ResolvedSigner;
  let storage: FakeSessionStorage;
  let nowMs: number;
  /** KV にある記録 (tabId ごと)。この結果をそのまま返す */
  let kvRecords: Map<string, StageResult<SessionRecord | null>>;
  let kvReads: number;
  let signerResult: () => Promise<StageResult<ResolvedSigner>>;
  let signing: SessionSigning;
  let logged: () => string;

  beforeAll(async () => {
    const fixture = await createSigningFixture('tcp-test-session-object');
    signer = { keyId: fixture.keyId, key: fixture.key };
  });

  beforeEach(() => {
    storage = new FakeSessionStorage();
    nowMs = START_MS;
    kvRecords = new Map();
    kvReads = 0;
    signerResult = async () => ({ ok: true, value: signer });
    signing = new SessionSigning({
      storage,
      now: () => nowMs,
      resolveSigner: () => signerResult(),
      readKvRecord: async (_sessionId, tabId) => {
        kvReads++;
        return kvRecords.get(tabId) ?? { ok: true, value: null };
      },
    });
    const spies = [
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'error').mockImplementation(() => {}),
    ];
    logged = () => spies.flatMap((spy) => spy.mock.calls.flat().map(String)).join('\n');
  });

  afterEach(() => vi.restoreAllMocks());

  const sign = (
    overrides: Partial<SignedCheckpointInput> = {},
    tokenSpec: Parameters<typeof signing.sign>[0]['tokenSpec'] = LEGACY_TYPING_PROOF_SPEC_ID
  ) => signing.sign({ input: checkpointInput(overrides), tokenSpec });

  function signed(result: StageResult<SessionSignOutcome>): SessionSignOutcome {
    if (!result.ok) throw new Error(`rejected: ${result.rejection.body.code}`);
    return result.value;
  }

  function rejectedWith(result: StageResult<SessionSignOutcome>): { status: number; code: ErrorBody['code'] } {
    if (result.ok) throw new Error('signed');
    return { status: result.rejection.status, code: result.rejection.body.code };
  }

  describe('signing and saving', () => {
    it('stores the first signature of a tab together with the 30-day alarm in one write', async () => {
      const { envelope } = signed(await sign());

      expect(storage.batches).toEqual([[`put ${ROW}`, 'setAlarm']]);
      expect(storage.alarm).toBe(START_MS + LIFETIME_MS);
      expect(storage.rows.get(ROW)).toEqual({
        proofSpec: LEGACY_TYPING_PROOF_SPEC_ID,
        firstSeenAt: iso(START_MS),
        lastCheckpointIndex: 0,
        lastServerTimestamp: iso(START_MS),
        signedCount: 1,
        lastEnvelope: envelope,
      });
    });

    it('writes only the tab row for a later signature, without reading KV or moving the alarm', async () => {
      await sign();
      storage.batches = [];
      kvReads = 0;
      nowMs += 20_000;

      const { envelope } = signed(await sign({ checkpointIndex: 1 }));

      expect(envelope.payload).toMatchObject({ firstSeenAt: iso(START_MS), serverTimestamp: iso(nowMs) });
      expect(storage.batches).toEqual([[`put ${ROW}`]]);
      expect(storage.alarm).toBe(START_MS + LIFETIME_MS);
      expect(kvReads).toBe(0);
    });

    it('does not move the alarm when another tab signs for the first time', async () => {
      await sign();
      nowMs += 60_000;
      await sign({ tabId: 'tab-2' });
      expect(storage.alarm).toBe(START_MS + LIFETIME_MS);
    });

    it('hands back the record to copy to KV only for the very first signature of a tab', async () => {
      const first = signed(await sign());
      expect(first.backup).toEqual(storage.rows.get(ROW));
      expect(signed(await sign({ clientTimestamp: iso(START_MS + 1) }))).toEqual({ envelope: first.envelope });
      expect(signed(await sign({ checkpointIndex: 1 }))).not.toHaveProperty('backup');
    });

    it('replays the stored envelope for a resend and writes nothing', async () => {
      const first = signed(await sign());
      storage.batches = [];
      nowMs += 5000;
      const again = signed(await sign({ clientTimestamp: iso(nowMs) }));
      expect(again.envelope).toEqual(first.envelope);
      expect(storage.batches).toEqual([]);
    });

    it('keeps serverTimestamp strictly increasing when the clock steps back', async () => {
      await sign();
      nowMs -= 60_000;
      const next = signed(await sign({ checkpointIndex: 1 }));
      expect(next.envelope.payload.serverTimestamp).toBe(iso(START_MS + 1));
    });

    it('stores nothing when the signing key is not available', async () => {
      signerResult = async () => reject(500, { error: 'Signing key is not available', code: 'SIGNING_KEY_INVALID' });
      expect(rejectedWith(await sign())).toEqual({ status: 500, code: 'SIGNING_KEY_INVALID' });
      expect(storage.batches).toEqual([]);
    });
  });

  describe('refusing against the stored record', () => {
    it.each([
      ['a rewritten checkpoint', {}, { checkpointIndex: 4, chainHash: 'd'.repeat(64) }, 409, 'CHECKPOINT_CONFLICT'],
      ['an index behind the record', {}, { checkpointIndex: 3 }, 409, 'NON_MONOTONIC'],
      [
        'a tab at the signature limit',
        { signedCount: SESSION_MAX_CHECKPOINTS },
        { checkpointIndex: 5 },
        429,
        'SESSION_LIMIT_EXCEEDED',
      ],
      [
        'a record of another proof spec',
        { proofSpec: TYPING_PROOF_SPEC_V2 },
        { checkpointIndex: 5 },
        409,
        'SPEC_MISMATCH',
      ],
    ] as const)('refuses %s and leaves the record as it is', async (_name, stored, input, status, code) => {
      const { envelope } = signed(await sign({ checkpointIndex: 0, tabId: 'source' }));
      const lastEnvelope = { ...envelope, payload: { ...envelope.payload, tabId: 'tab-1', checkpointIndex: 4 } };
      storage.rows.set(
        ROW,
        recordAt(START_MS, { lastEnvelope: lastEnvelope as SessionRecord['lastEnvelope'], ...stored })
      );
      const before = structuredClone(storage.rows.get(ROW));
      storage.batches = [];

      expect(rejectedWith(await sign(input))).toEqual({ status, code });
      expect(storage.batches).toEqual([]);
      expect(storage.rows.get(ROW)).toEqual(before);
    });

    it('answers 503 for a malformed row instead of treating it as missing, without logging the ids', async () => {
      storage.rows.set(ROW, { firstSeenAt: 1 });
      expect(rejectedWith(await sign())).toEqual({ status: 503, code: 'SESSION_STATE_UNAVAILABLE' });
      expect(kvReads).toBe(0);
      expect(storage.batches).toEqual([]);
      expect(logged()).toContain('malformed session record');
      expect(logged()).not.toMatch(/session-under-test|tab-1/);
    });
  });

  describe('taking over a record from KV', () => {
    it('continues with the firstSeenAt of the KV record, reading KV only once', async () => {
      const inKv = recordAt(START_MS - 20_000);
      kvRecords.set('tab-1', { ok: true, value: inKv });

      const first = signed(await sign({ checkpointIndex: 5 }));
      expect(first.envelope.payload.firstSeenAt).toBe(inKv.firstSeenAt);
      // 控えは要らない (KV に記録がある)
      expect(first).not.toHaveProperty('backup');
      expect(storage.rows.get(ROW)).toMatchObject({ lastCheckpointIndex: 5, signedCount: 6 });
      expect(storage.alarm).toBe(START_MS + LIFETIME_MS);

      signed(await sign({ checkpointIndex: 6 }));
      expect(kvReads).toBe(1);
    });

    it('stores the KV record when it answers a resend, so that the next call does not read KV', async () => {
      const { envelope } = signed(await sign());
      const inKv = storage.rows.get(ROW) as SessionRecord;
      storage.rows.clear();
      storage.batches = [];
      kvRecords.set('tab-1', { ok: true, value: inKv });
      kvReads = 0;

      expect(signed(await sign())).toEqual({ envelope });
      expect(storage.batches).toEqual([[`put ${ROW}`, 'setAlarm']]);
      expect(storage.rows.get(ROW)).toEqual(inKv);
      expect(signed(await sign())).toEqual({ envelope });
      expect(kvReads).toBe(1);
    });

    it('stores nothing when it refuses a request against the KV record', async () => {
      kvRecords.set('tab-1', { ok: true, value: recordAt(START_MS) });
      expect(rejectedWith(await sign({ checkpointIndex: 2 })).code).toBe('NON_MONOTONIC');
      expect(storage.batches).toEqual([]);
    });

    it('does not remember that a record was missing, so a resend succeeds once KV shows it', async () => {
      expect(rejectedWith(await sign({ checkpointIndex: 5 }))).toEqual({ status: 409, code: 'SESSION_RECORD_MISSING' });
      expect(storage.batches).toEqual([]);

      kvRecords.set('tab-1', { ok: true, value: recordAt(START_MS) });
      expect(signed(await sign({ checkpointIndex: 5 })).envelope.payload.firstSeenAt).toBe(iso(START_MS - 1000));
    });

    it('answers 503 and signs nothing when KV cannot be read, even for a first checkpoint', async () => {
      kvRecords.set('tab-1', rejectStateUnavailable());
      expect(rejectedWith(await sign())).toEqual({ status: 503, code: 'SESSION_STATE_UNAVAILABLE' });
      expect(storage.batches).toEqual([]);
    });
  });

  describe('expiry seen by a request', () => {
    it('continues a record until 30 days after its last signature', async () => {
      storage.rows.set(ROW, recordAt(START_MS - LIFETIME_MS + 1));
      expect(signed(await sign({ checkpointIndex: 5 })).envelope.payload.firstSeenAt).toBe(iso(START_MS - 1000));
      expect(kvReads).toBe(0);
    });

    it('treats a record as missing from 30 days after its last signature, even if the alarm is late', async () => {
      storage.rows.set(ROW, recordAt(START_MS - LIFETIME_MS));
      expect(rejectedWith(await sign({ checkpointIndex: 5 })).code).toBe('SESSION_RECORD_MISSING');
      expect(kvReads).toBe(1);
      expect(signed(await sign()).envelope.payload.firstSeenAt).toBe(iso(START_MS));
    });

    it('keeps using a record whose last signature time cannot be read', async () => {
      storage.rows.set(ROW, recordAt(START_MS, { lastServerTimestamp: 'broken' }));
      expect(signed(await sign({ checkpointIndex: 5 })).envelope.payload.firstSeenAt).toBe(iso(START_MS - 1000));
    });
  });

  describe('tab limit', () => {
    beforeEach(() => {
      for (let i = 0; i < 64; i++) storage.rows.set(`tab:full-${i}`, recordAt(START_MS));
    });

    it('refuses a 65th new tab and stores nothing', async () => {
      const result = await sign({ tabId: 'one-too-many' });
      expect(result).toEqual({
        ok: false,
        rejection: { status: 429, body: { error: 'Session tab count exceeds limit (64)', code: 'TAB_LIMIT_EXCEEDED' } },
      });
      expect(storage.batches).toEqual([]);
    });

    it('accepts a new tab while there are 63', async () => {
      storage.rows.delete('tab:full-0');
      signed(await sign());
    });

    it('keeps signing known tabs and tabs taken over from KV', async () => {
      signed(await sign({ tabId: 'full-0', checkpointIndex: 5 }));
      kvRecords.set('from-kv', { ok: true, value: recordAt(START_MS) });
      signed(await sign({ tabId: 'from-kv', checkpointIndex: 5 }));
    });

    it('lets a tab whose own record has expired start again, because it adds no row', async () => {
      storage.rows.set('tab:full-0', recordAt(START_MS - LIFETIME_MS));
      signed(await sign({ tabId: 'full-0' }));
      expect(storage.rows.size).toBe(64);
    });
  });

  describe('one at a time', () => {
    it('signs once when the same checkpoint arrives twice at the same time', async () => {
      const [a, b] = await Promise.all([sign(), sign({ clientTimestamp: iso(START_MS + 1) })]);
      expect(signed(b).envelope).toEqual(signed(a).envelope);
      expect(storage.batches).toHaveLength(1);
    });

    it('refuses the later of two different checkpoints with the same index', async () => {
      const [a, b] = await Promise.all([sign(), sign({ chainHash: 'd'.repeat(64) })]);
      signed(a);
      expect(rejectedWith(b).code).toBe('CHECKPOINT_CONFLICT');
    });

    it('admits exactly 64 tabs when more start at the same time', async () => {
      const results = await Promise.all(Array.from({ length: 70 }, (_, i) => sign({ tabId: `tab-${i}` })));
      expect(results.filter(({ ok }) => ok)).toHaveLength(64);
      expect(storage.rows.size).toBe(64);
    });

    it('passes a storage failure to its own caller only, and the resend succeeds', async () => {
      storage.failNextPut = true;
      const failing = sign();
      const next = sign({ tabId: 'tab-2' });
      await expect(failing).rejects.toThrow('simulated storage failure');
      signed(await next);
      signed(await sign());
    });

    it('runs the alarm only after the signatures that arrived before it', async () => {
      storage.rows.set('tab:old', recordAt(START_MS - LIFETIME_MS));
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      signerResult = async () => {
        await gate;
        return { ok: true, value: signer };
      };

      const signature = sign();
      const alarm = signing.expire();
      // 署名の途中でアラームが鳴った状態。待ち行列を通らなければ、ここで消し終わっている
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(storage.batches).toEqual([]);
      release();
      signed(await signature);
      await alarm;
      expect([...storage.rows.keys()]).toEqual([ROW]);
    });
  });

  describe('alarm', () => {
    it('empties the storage and removes the alarm in one write once every tab has expired, also when it runs twice', async () => {
      storage.rows.set('tab:a', recordAt(START_MS - LIFETIME_MS));
      storage.rows.set('tab:b', recordAt(START_MS - LIFETIME_MS - 1));
      storage.alarm = START_MS;

      await signing.expire();
      expect(storage.batches).toEqual([['deleteAlarm', 'deleteAll']]);
      await signing.expire();
      expect(storage.rows.size).toBe(0);
      expect(storage.alarm).toBeNull();
    });

    it('keeps the live tabs and moves the alarm to the expiry of the last signed one, also when it runs twice', async () => {
      storage.rows.set('tab:expired', recordAt(START_MS - LIFETIME_MS));
      storage.rows.set('tab:live', recordAt(START_MS - 5000));
      storage.rows.set('tab:newest', recordAt(START_MS - 1000));
      storage.rows.set('tab:older', recordAt(START_MS - 9000));

      for (let run = 0; run < 2; run++) {
        await signing.expire();
        expect([...storage.rows.keys()].sort()).toEqual(['tab:live', 'tab:newest', 'tab:older']);
        expect(storage.alarm).toBe(START_MS - 1000 + LIFETIME_MS);
      }
    });

    it('does not delete a record whose last signature time cannot be read', async () => {
      storage.rows.set(ROW, recordAt(START_MS, { lastServerTimestamp: 'broken' }));
      await signing.expire();
      expect(storage.rows.has(ROW)).toBe(true);
      expect(storage.alarm).toBe(START_MS + LIFETIME_MS);
    });
  });
});
