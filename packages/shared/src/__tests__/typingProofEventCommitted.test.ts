/**
 * TypingProof.setOnEventCommitted (#877) のテスト。
 *
 * editor はこの通知を受けて、記録の入口によらず確定順に IndexedDB へ append する
 * (editor の不変条件 5)。通知の順・内容・タイミングと、復元では来ないことを固定する。
 */

import { describe, expect, it, vi } from 'vitest';
import { TypingProof } from '../typingProof.js';
import type { FingerprintComponents, StoredEvent } from '../types.js';

const components: FingerprintComponents = {
  userAgent: 'Mozilla/5.0 (EventCommitted Test)',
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

describe('TypingProof.setOnEventCommitted (#877)', () => {
  it('notifies each committed event once, in chain order, with its index', async () => {
    const proof = await initProof();
    const seen: Array<{ index: number; sequence: number }> = [];
    proof.setOnEventCommitted((event, index) => seen.push({ index, sequence: event.sequence }));

    // 待たずに積む (recordQueue が直列に確定させる)
    const pending = [
      proof.recordEvent({ type: 'contentChange', data: 'a' }),
      proof.recordEvent({ type: 'contentChange', data: 'b' }),
      proof.recordEvent({ type: 'contentChange', data: 'c' }),
    ];
    await Promise.all(pending);

    expect(seen).toEqual([
      { index: 0, sequence: 0 },
      { index: 1, sequence: 1 },
      { index: 2, sequence: 2 },
    ]);
  });

  it('fires after the push, so the hook can read events[index] as the notified event', async () => {
    const proof = await initProof();
    const readBack: Array<StoredEvent | undefined> = [];
    const notified: StoredEvent[] = [];
    proof.setOnEventCommitted((event, index) => {
      notified.push(event);
      readBack.push(proof.events[index]);
    });

    await proof.recordEvent({ type: 'contentChange', data: 'a' });

    expect(readBack).toEqual(notified);
  });

  it('runs the rest of the commit (checkpoint creation) even when the hook throws', async () => {
    const proof = await initProof();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    proof.setOnEventCommitted(() => {
      throw new Error('hook failed');
    });

    // DEFAULT_MAX_EVENTS_PER_CHECKPOINT (100) を超えて記録すると、件数で checkpoint が作られる
    for (let i = 0; i <= 100; i++) {
      await proof.recordEvent({ type: 'contentChange', data: `e${i}` });
    }
    error.mockRestore();

    expect(proof.checkpoints.length).toBeGreaterThan(0);
  });

  it('does not notify the events restored by restoreState', async () => {
    const original = await initProof();
    await original.recordEvent({ type: 'contentChange', data: 'a' });
    const serialized = original.serializeState();

    const restored = new TypingProof();
    const hook = vi.fn();
    restored.setOnEventCommitted(hook);
    restored.restoreState(serialized);

    expect(hook).not.toHaveBeenCalled();
  });

  it('stops notifying after the hook is cleared with null', async () => {
    const proof = await initProof();
    const hook = vi.fn();
    proof.setOnEventCommitted(hook);
    proof.setOnEventCommitted(null);

    await proof.recordEvent({ type: 'contentChange', data: 'a' });

    expect(hook).not.toHaveBeenCalled();
  });
});
