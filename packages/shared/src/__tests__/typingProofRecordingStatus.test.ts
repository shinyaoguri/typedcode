/**
 * TypingProof.getRecordingStatus (#1080) のテスト。
 *
 * editor のステータスバーは打鍵のたびに件数・現在のハッシュ・PoSW 待ちの件数を読む。以前は `getStats()` で
 * 読んでいて、種別の集計のために events を全件たどっていた (2 万件で 1 回の更新ごとに 2 万回 `type` を読む)。
 * `getRecordingStatus()` は events を読まずに返すこと、そして記録の各時点で `getStats()` の同名のフィールドと
 * 同じ値を返すこと (表示が従来と同じ時点で同じ値を出し、100 件ごとのスナップショットの判定も変わらない) を固定する。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { TypingProof } from '../typingProof.js';
import type { FingerprintComponents, RecordingStatus, StoredEvent } from '../types.js';

const components: FingerprintComponents = {
  userAgent: 'Mozilla/5.0 (RecordingStatus Test)',
  language: 'en',
  languages: ['en'],
  platform: 'TestOS',
  hardwareConcurrency: 4,
  deviceMemory: 8,
  screen: {
    width: 1440,
    height: 900,
    availWidth: 1440,
    availHeight: 860,
    colorDepth: 24,
    pixelDepth: 24,
    devicePixelRatio: 2,
  },
  timezone: 'UTC',
  timezoneOffset: 0,
  canvas: 'mock-canvas',
  webgl: { vendor: 'Mock', renderer: 'Mock' },
  fonts: ['Arial'],
  cookieEnabled: true,
  doNotTrack: 'unspecified',
  maxTouchPoints: 0,
};

async function initProof(): Promise<TypingProof> {
  const proof = new TypingProof();
  await proof.initialize('test-fingerprint', components);
  return proof;
}

/** 従来の取得 (`getStats()`) のうち、ステータスバーが読む 3 値 */
function statusFieldsOfGetStats(proof: TypingProof): RecordingStatus {
  const { totalEvents, currentHash, pendingCount } = proof.getStats();
  return { totalEvents, currentHash, pendingCount };
}

/** ある時点で読んだ新旧の値 */
interface Reading {
  status: RecordingStatus;
  stats: RecordingStatus;
}

function read(proof: TypingProof): Reading {
  return { status: proof.getRecordingStatus(), stats: statusFieldsOfGetStats(proof) };
}

describe('TypingProof.getRecordingStatus cost (#1080)', () => {
  it('reads no recorded event, so its cost does not grow with the history', async () => {
    const proof = await initProof();
    let typeReads = 0;
    let elementReads = 0;
    const history = Array.from({ length: 20_000 }, (_, i) => {
      const event = { sequence: i, hash: `h${i}` } as unknown as StoredEvent;
      Object.defineProperty(event, 'type', {
        get: () => {
          typeReads += 1;
          return 'keyDown';
        },
      });
      return event;
    });
    // 添字での読み取り (走査・slice・spread・reduce) を数える。length だけは数えない
    proof.events = new Proxy(history, {
      get(target, property, receiver) {
        if (typeof property === 'string' && /^\d+$/.test(property)) elementReads += 1;
        return Reflect.get(target, property, receiver);
      },
    });

    const status = proof.getRecordingStatus();

    expect({ totalEvents: status.totalEvents, typeReads, elementReads }).toEqual({
      totalEvents: 20_000,
      typeReads: 0,
      elementReads: 0,
    });
  });
});

describe('TypingProof.getRecordingStatus agrees with getStats (#1080)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('matches getStats on an initialized proof with no events', async () => {
    const proof = await initProof();

    const { status, stats } = read(proof);

    expect(status).toEqual(stats);
  });

  it('matches getStats right after an event is accepted, while its PoSW is still pending', async () => {
    const proof = await initProof();

    const recording = proof.recordEvent({ type: 'contentChange', data: 'a' });
    const accepted = read(proof);
    await recording;

    expect(accepted.stats.pendingCount).toBe(1);
    expect(accepted.status).toEqual(accepted.stats);
  });

  it('matches getStats inside the commit notification, when the event is on the chain but still counted as pending', async () => {
    const proof = await initProof();
    const readings: Reading[] = [];
    proof.setOnEventCommitted(() => readings.push(read(proof)));

    await proof.recordEvent({ type: 'contentChange', data: 'a' });

    expect(readings).toHaveLength(1);
    expect(readings[0]!.status).toEqual(readings[0]!.stats);
  });

  // 確定の後、pendingEvents からの削除の通知は待ち数の減算より先に来る。待ち数を pendingEvents.length で
  // 代用すると、この通知の中で 0 を返して getStats (1) とずれる
  it('matches getStats when the pending list has already dropped the committed event but the queue count has not', async () => {
    const proof = await initProof();
    const readings: Array<Reading & { pendingListLength: number }> = [];
    proof.setOnPendingEventChange((pending) => readings.push({ ...read(proof), pendingListLength: pending.length }));

    await proof.recordEvent({ type: 'contentChange', data: 'a' });

    const removal = readings.at(-1)!;
    expect(removal.pendingListLength).toBe(0);
    expect(removal.status).toEqual(removal.stats);
  });

  it('matches getStats after queued events have all committed', async () => {
    const proof = await initProof();

    await Promise.all([
      proof.recordEvent({ type: 'contentChange', data: 'a' }),
      proof.recordEvent({ type: 'contentChange', data: 'b' }),
      proof.recordEvent({ type: 'contentChange', data: 'c' }),
    ]);
    const { status, stats } = read(proof);

    expect(stats.totalEvents).toBe(3);
    expect(status).toEqual(stats);
  });

  it('matches getStats after a recording fails and the event is dropped from the chain', async () => {
    const proof = await initProof();
    await proof.recordEvent({ type: 'contentChange', data: 'a' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const internals = proof as unknown as { poswManager: { computePoSW: (...args: unknown[]) => Promise<unknown> } };
    vi.spyOn(internals.poswManager, 'computePoSW').mockRejectedValueOnce(new Error('boom'));

    const result = await proof.recordEvent({ type: 'contentChange', data: 'b' });
    const { status, stats } = read(proof);

    expect(result.recorded).toBe(false);
    expect(status).toEqual(stats);
  });

  it('matches getStats on a proof restored by restoreState', async () => {
    const original = await initProof();
    await original.recordEvent({ type: 'contentChange', data: 'a' });
    await original.recordEvent({ type: 'contentChange', data: 'b' });
    const restored = new TypingProof();
    restored.restoreState(original.serializeState());

    const { status, stats } = read(restored);

    expect(stats.totalEvents).toBe(2);
    expect(status).toEqual(stats);
  });
});
