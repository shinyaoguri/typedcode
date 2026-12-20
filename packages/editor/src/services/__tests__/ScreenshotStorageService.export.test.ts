/**
 * 書き出し用の撮影の取り出し (`ScreenshotStorageService.getForExport`。#1181 / #1215)。
 *
 * 証明が記録した撮影だけを、撮ったセッションによらず、画像と明細の組で、端末からの 1 回の読み取りで返す。端末に残した
 * 画像は消さない (閉じたタブを開き直すと、その画像がまた要る)。fake-indexeddb で、本物の SessionStorageService を通す。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { setStorageNamespace } from '../../core/storageKeys.js';
import { type RecordedCapture, ScreenshotStorageService } from '../ScreenshotStorageService.js';
import { SessionStorageService } from '../SessionStorageService.js';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const CREATED_AT = Date.UTC(2026, 0, 2, 3, 4, 5, 678);
const displayInfo = { width: 1920, height: 1080, devicePixelRatio: 2, displaySurface: 'monitor' };

describe('ScreenshotStorageService.getForExport (#1181)', () => {
  let session: SessionStorageService;
  let storage: ScreenshotStorageService;

  beforeEach(async () => {
    globalThis.indexedDB = new IDBFactory();
    setStorageNamespace('');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    session = new SessionStorageService();
    await session.initialize();
    storage = new ScreenshotStorageService(session);
    storage.setSessionId((await session.createSession()).sessionId);
  });

  afterEach(() => {
    session.close();
    vi.restoreAllMocks();
  });

  /** 撮影を端末に保存し、証明に残る記録を返す */
  async function save(imageHash: string, timestamp: number, createdAt = CREATED_AT + timestamp) {
    const storageKey = await storage.save({
      imageHash,
      imageBlob: new Blob([`image at ${timestamp}`], { type: 'image/jpeg' }),
      captureType: 'focusLost',
      timestamp,
      createdAt,
      displayInfo,
      eventSequence: 42,
    });
    return { imageHash, storageKey } satisfies RecordedCapture;
  }

  /** ページを開き直して、新しいセッションで撮り始める。前のセッションの画像は端末に残る */
  async function startNextSession(): Promise<void> {
    storage.setSessionId((await session.createSession()).sessionId);
  }

  it('returns only the recorded captures, numbered from zero', async () => {
    await save(A, 1);
    const recorded = await save(B, 2);

    const shots = await storage.getForExport([recorded]);

    expect(shots.map(({ entry }) => [entry.index, entry.imageHash])).toEqual([[0, B]]);
  });

  it('returns the recorded captures of an earlier session together with those of the current one', async () => {
    const earlier = await save(A, 1);
    await startNextSession();
    const current = await save(B, 2);

    const shots = await storage.getForExport([earlier, current]);

    expect(shots.map(({ entry }) => entry.imageHash)).toEqual([A, B]);
  });

  it('leaves out a capture of an earlier session that shows the same screen but is not recorded', async () => {
    const recorded = await save(A, 1);
    await save(A, 2);
    await startNextSession();

    const shots = await storage.getForExport([recorded]);

    expect(shots.map(({ entry }) => entry.timestamp)).toEqual([1]);
  });

  it('leaves out a stored image whose hash differs from the recorded one', async () => {
    const { storageKey } = await save(A, 1);

    expect(await storage.getForExport([{ imageHash: B, storageKey }])).toEqual([]);
  });

  it('returns the remaining captures when the image of one is no longer stored', async () => {
    const lost = await save(A, 1);
    const kept = await save(B, 2);
    await storage.delete(lost.storageKey);

    const shots = await storage.getForExport([lost, kept]);

    expect(shots.map(({ entry }) => entry.imageHash)).toEqual([B]);
  });

  it('returns a capture recorded by several proofs once', async () => {
    const recorded = await save(A, 1);

    expect(await storage.getForExport([recorded, { ...recorded }])).toHaveLength(1);
  });

  it('orders the captures by wall-clock time, as the relative timestamps of two sessions do not compare', async () => {
    const earlier = await save(A, 9_000, CREATED_AT);
    await startNextSession();
    const current = await save(B, 5, CREATED_AT + 60_000);

    const shots = await storage.getForExport([current, earlier]);

    expect(shots.map(({ entry }) => [entry.index, entry.imageHash])).toEqual([
      [0, A],
      [1, B],
    ]);
  });

  it('gives each image its own file name when two sessions captured at the same clock time', async () => {
    const earlier = await save(A, 1, CREATED_AT);
    await startNextSession();
    const current = await save(B, 2, CREATED_AT);

    const shots = await storage.getForExport([earlier, current]);

    expect(new Set(shots.map(({ entry }) => entry.filename)).size).toBe(2);
  });

  it.each([undefined, ''])(
    'finds a record without a storage key (%j) by hash in the current session',
    async (storageKey) => {
      await save(A, 1);
      await startNextSession();
      await save(A, 2);
      await save(B, 3);

      const shots = await storage.getForExport([{ imageHash: A, storageKey }]);

      expect(shots.map(({ entry }) => entry.timestamp)).toEqual([2]);
    }
  );

  it('pairs each image with its manifest entry, named by event sequence and capture time', async () => {
    const [shot] = await storage.getForExport([await save(A, 1)]);

    expect(shot!.entry).toEqual({
      index: 0,
      filename: 'screenshot_000042_2026-01-02T03-04-05-679Z.jpg',
      imageHash: A,
      captureType: 'focusLost',
      eventSequence: 42,
      timestamp: 1,
      createdAt: CREATED_AT + 1,
      displayInfo,
      fileSizeBytes: shot!.imageBlob.size,
    });
    expect(await shot!.imageBlob.text()).toBe('image at 1');
  });

  it('keeps every capture of the same unchanged screen, as each has its own manifest entry', async () => {
    const shots = await storage.getForExport([await save(A, 1), await save(A, 2)]);

    expect(shots.map(({ entry }) => [entry.index, entry.timestamp])).toEqual([
      [0, 1],
      [1, 2],
    ]);
  });

  it('leaves the captures it does not return in the storage', async () => {
    await save(A, 1);

    await storage.getForExport([await save(B, 2)]);

    expect((await storage.getAll()).map((shot) => shot.imageHash)).toEqual([A, B]);
  });

  it('reads the stored captures once per export', async () => {
    const recorded = [await save(A, 1), await save(B, 2)];
    const read = vi.spyOn(session, 'getScreenshotsByIds');

    await storage.getForExport(recorded);

    expect(read).toHaveBeenCalledTimes(1);
  });

  it('does not read the storage when no capture is wanted', async () => {
    const byId = vi.spyOn(session, 'getScreenshotsByIds');
    const bySession = vi.spyOn(session, 'getScreenshotsBySession');

    expect(await storage.getForExport([])).toEqual([]);

    expect([byId, bySession].map((read) => read.mock.calls.length)).toEqual([0, 0]);
  });
});
