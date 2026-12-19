/**
 * 署名の記録 (KV の session record) の期限をまたいだ課題の再開 (#1010) のテスト。
 *
 * 本物の `handleSignCheckpoint` と、editor の本物の `SignedCheckpointService` をつなぐ (どちらか片方のモックでは、
 * 「Worker が別の firstSeenAt で署名 → editor が破棄 → 次の cp が 409 で衝突」という組み合わせの失敗が現れない)。
 * 模擬するのは KV だけで、`put` の `expirationTtl` を時計に従って守る。外部へは何も送らない。
 *
 * - 最後の署名から 30 日までは、同じ firstSeenAt で署名が続く (7 日の直前・直後と 8 日後を含む)
 * - 30 日を過ぎたら、誤った署名を作らず、409 の衝突も繰り返さず、未署名の範囲を残して署名を止める
 * - 記録が見えないだけ (KV の伝播遅れ。#151) なら、再送で署名が続く
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeCheckpointLinkHashV1, issueSessionTokenV1 } from '@typedcode/shared/checkpoint';
import type {
  CheckpointPublicKey,
  SessionTokenPayloadV1,
  SignedCheckpointPayloadV1,
  SignedEnvelopeV1,
} from '@typedcode/shared/checkpoint';
import {
  SignedCheckpointService,
  type AnySignedCheckpointEnvelope,
} from '../../../editor/src/services/SignedCheckpointService.js';
import { handleSignCheckpoint, type CheckpointEnv } from '../checkpoint.js';

const START_MS = Date.parse('2026-10-01T00:00:00.000Z');
const SECOND = 1000;
const DAY = 24 * 3600 * SECOND;
const SESSION = 'expiry-session';
const TAB = 'tab-1';
const KEY_ID = 'tcp-test-expiry';
const RECORD_KEY = `session:${SESSION}:${TAB}`;

/** `expirationTtl` を `Date.now()` に従って守る KV */
class ExpiringKv {
  private readonly store = new Map<string, { value: string; expiresAt: number }>();
  /** この回数だけ、あるはずの session record を「無い」と返す (別の拠点への伝播の遅れ) */
  hideRecordReads = 0;

  async get<T = unknown>(key: string): Promise<T | null> {
    if (key === RECORD_KEY && this.hideRecordReads > 0) {
      this.hideRecordReads--;
      return null;
    }
    const entry = this.store.get(key);
    if (!entry || Date.now() >= entry.expiresAt) return null;
    return JSON.parse(entry.value) as T;
  }

  async put(key: string, value: string, options: { expirationTtl: number }): Promise<void> {
    this.store.set(key, { value, expiresAt: Date.now() + options.expirationTtl * SECOND });
  }

  /** 期限内の session record の中身 (書き換わっていないことの検査用) */
  async record(): Promise<unknown> {
    return this.get(RECORD_KEY);
  }
}

interface Checkpoint {
  eventIndex: number;
  hash: string;
  timestamp: number;
  contentHash: string;
  signature?: AnySignedCheckpointEnvelope;
}

function hex(n: number): string {
  return n.toString(16).padStart(64, '0');
}

function checkpoint(eventIndex: number): Checkpoint {
  return { eventIndex, hash: hex(eventIndex), timestamp: eventIndex * 100, contentHash: hex(eventIndex + 1_000_000) };
}

describe('signing across the session record expiry (#1010)', () => {
  let registry: readonly CheckpointPublicKey[];
  let signer: { keyId: string; privateKey: CryptoKey };
  let env: CheckpointEnv;
  let kv: ExpiringKv;
  let token: SignedEnvelopeV1<SessionTokenPayloadV1>;
  /** 応答ごとの `200` / `409 <code>` */
  let outcomes: string[];
  /** タブの checkpoint (IndexedDB に残る分)。署名は実物の service が付ける */
  let checkpoints: Checkpoint[];
  const services: SignedCheckpointService[] = [];
  let privateJwk: string;

  beforeAll(async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    privateJwk = JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey));
    signer = { keyId: KEY_ID, privateKey: pair.privateKey };
    registry = [
      {
        keyId: KEY_ID,
        algorithm: 'ECDSA-P256',
        publicKeyJwk: await crypto.subtle.exportKey('jwk', pair.publicKey),
        status: 'active',
        validFrom: '2026-01-01T00:00:00.000Z',
        environment: 'development',
      },
    ];
  });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START_MS);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    kv = new ExpiringKv();
    env = {
      CHECKPOINT_SESSIONS: kv as unknown as KVNamespace,
      CHECKPOINT_SIGNING_KEY_JWK: privateJwk,
      CHECKPOINT_SIGNING_KEY_ID: KEY_ID,
    };
    outcomes = [];
    checkpoints = [];
    await renewToken();
  });

  afterEach(() => {
    for (const service of services.splice(0)) service.dispose();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** editor は token の期限 (30 日) が切れたら取り直す (#682)。ここでは再開のたびに新しい token を持たせる */
  async function renewToken(): Promise<void> {
    token = await issueSessionTokenV1(
      { sessionId: SESSION, fingerprintHash: 'f'.repeat(64) },
      {
        serverNonce: '0'.repeat(64),
        issuedAt: new Date(Date.now()).toISOString(),
        turnstileVerified: true,
        hostname: 'workers.test',
        action: 'session_start',
      },
      signer
    );
  }

  /** タブを開く (再開なら、保存してあった checkpoint から連鎖を組み直す) */
  async function openTab(): Promise<SignedCheckpointService> {
    const service = new SignedCheckpointService({
      apiUrl: 'https://workers.test',
      spec: 'typing-proof@1',
      sessionId: SESSION,
      tabId: TAB,
      getInitialEventChainHash: () => 'a'.repeat(64),
      getSessionStartToken: () => token,
      attachSignature: (eventIndex, envelope) => {
        const target = checkpoints.find((cp) => cp.eventIndex === eventIndex);
        if (!target) return false;
        target.signature = envelope;
        return true;
      },
      isOnline: () => true,
      now: () => performance.now(),
      fetchImpl: async (input, init) => {
        const { signal: _signal, ...rest } = init ?? {};
        const res = await handleSignCheckpoint(new Request(String(input), rest), env, { cors: () => ({}) }, registry);
        const code = res.ok ? '' : ` ${((await res.clone().json()) as { code: string }).code}`;
        outcomes.push(`${res.status}${code}`);
        return res;
      },
      backoffSchedule: [1],
      maxAttemptsPerCheckpoint: 10,
    });
    services.push(service);
    await service.restore(checkpoints as never);
    return service;
  }

  /** cp を 1 つ記録し、署名が付くか断念するまで待つ */
  async function record(service: SignedCheckpointService, eventIndex: number) {
    const cp = checkpoint(eventIndex);
    checkpoints.push(cp);
    service.handleNewCheckpoint(cp as never);
    return settle(service);
  }

  /** 書き出しと同じ待ち方で、送信が落ち着くまで待つ (偽装しているのは Date だけなので、期限は実時間の時計で測る) */
  async function settle(service: SignedCheckpointService) {
    const result = await service.waitForFlush(5000);
    if (result.outcome === 'timeout') throw new Error('signing did not settle');
    return result;
  }

  function signedEventIndexes(): number[] {
    return checkpoints.filter((cp) => cp.signature).map((cp) => cp.eventIndex);
  }

  /** 検証器が要求する連鎖 (同じ firstSeenAt・0 からの連番・前の署名へのリンク) */
  async function expectUnbrokenChain(): Promise<void> {
    const payloads = checkpoints
      .filter((cp) => cp.signature)
      .map((cp) => cp.signature!.payload as unknown as SignedCheckpointPayloadV1);
    let previous: string | null = null;
    for (const [i, payload] of payloads.entries()) {
      expect(payload.firstSeenAt).toBe(new Date(START_MS).toISOString());
      expect(payload.checkpointIndex).toBe(i);
      expect(payload.previousSignedCheckpointHash).toBe(previous);
      previous = await computeCheckpointLinkHashV1(payload);
    }
  }

  /** 最初の cp に署名が付いたタブを閉じ、`elapsedMs` 後に開き直す */
  async function resumeAfter(elapsedMs: number): Promise<SignedCheckpointService> {
    const first = await openTab();
    expect((await record(first, 99)).outcome).toBe('complete');
    first.dispose();
    vi.setSystemTime(START_MS + elapsedMs);
    await renewToken();
    outcomes = [];
    return openTab();
  }

  it.each([
    ['just before 7 days', 7 * DAY - SECOND],
    ['just after 7 days', 7 * DAY + SECOND],
    ['8 days', 8 * DAY],
    ['just before 30 days', 30 * DAY - SECOND],
  ])('keeps signing after resuming %s later', async (_label, elapsedMs) => {
    const service = await resumeAfter(elapsedMs);

    expect((await record(service, 199)).outcome).toBe('complete');
    vi.setSystemTime(START_MS + elapsedMs + 10 * SECOND);
    expect((await record(service, 299)).outcome).toBe('complete');

    expect(outcomes).toEqual(['200', '200']);
    expect(signedEventIndexes()).toEqual([99, 199, 299]);
    await expectUnbrokenChain();
  });

  it('extends the expiry with every signature', async () => {
    const service = await resumeAfter(29 * DAY);
    expect((await record(service, 199)).outcome).toBe('complete');
    service.dispose();

    vi.setSystemTime(START_MS + 58 * DAY);
    await renewToken();
    const again = await openTab();
    expect((await record(again, 299)).outcome).toBe('complete');
    expect(signedEventIndexes()).toEqual([99, 199, 299]);
    await expectUnbrokenChain();
  });

  it.each([
    ['just after 30 days', 30 * DAY + SECOND],
    ['60 days', 60 * DAY],
  ])('stops signing without conflicts after resuming %s later', async (_label, elapsedMs) => {
    const service = await resumeAfter(elapsedMs);

    const first = await record(service, 199);
    vi.setSystemTime(START_MS + elapsedMs + 10 * SECOND);
    const second = await record(service, 299);

    // 1 回断られたら、再送も後続の送信もしない
    expect(outcomes).toEqual(['409 SESSION_RECORD_MISSING']);
    // 書き出しの警告につながる区分で、署名の不足が分かる
    expect(first).toMatchObject({ outcome: 'abandoned', abandoned: 1 });
    expect(second).toMatchObject({ outcome: 'unavailable', remaining: 1, abandoned: 1 });
    // 既存の署名は残り、未署名の範囲は cp で分かる
    expect(signedEventIndexes()).toEqual([99]);
    await expectUnbrokenChain();
    // Worker は別の firstSeenAt の記録を作らない
    expect(await kv.record()).toBeNull();

    // 開き直しても、断られる要求は 1 回だけ
    service.dispose();
    outcomes = [];
    const reopened = await openTab();
    expect(await settle(reopened)).toMatchObject({ outcome: 'abandoned', abandoned: 2 });
    expect(outcomes).toEqual(['409 SESSION_RECORD_MISSING']);
  });

  it('recovers by resending when the record is only hidden by KV propagation (#151)', async () => {
    const service = await resumeAfter(30 * SECOND);
    const before = await kv.record();
    kv.hideRecordReads = 3;

    expect((await record(service, 199)).outcome).toBe('complete');

    expect(outcomes).toEqual([...Array(3).fill('409 SESSION_RECORD_MISSING'), '200']);
    expect(before).not.toBeNull();
    expect(signedEventIndexes()).toEqual([99, 199]);
    await expectUnbrokenChain();
  });
});
