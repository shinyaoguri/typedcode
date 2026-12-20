/**
 * 書き出し用の撮影の取り出し (`ScreenshotStorageService.getForExport`。#1181)。
 *
 * 渡したハッシュの撮影だけを、画像と明細の組で、端末からの 1 回の読み取りで返す。端末に残した画像は消さない
 * (閉じたタブを開き直すと、その画像がまた要る)。fake-indexeddb で、本物の SessionStorageService を通す。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { setStorageNamespace } from '../../core/storageKeys.js';
import { ScreenshotStorageService } from '../ScreenshotStorageService.js';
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

  function save(imageHash: string, timestamp: number): Promise<string> {
    return storage.save({
      imageHash,
      imageBlob: new Blob([`image at ${timestamp}`], { type: 'image/jpeg' }),
      captureType: 'focusLost',
      timestamp,
      createdAt: CREATED_AT + timestamp,
      displayInfo,
      eventSequence: 42,
    });
  }

  it('returns only the captures whose hash is in the given set, numbered from zero', async () => {
    await save(A, 1);
    await save(B, 2);

    const shots = await storage.getForExport(new Set([B]));

    expect(shots.map(({ entry }) => [entry.index, entry.imageHash])).toEqual([[0, B]]);
  });

  it('pairs each image with its manifest entry, named by event sequence and capture time', async () => {
    await save(A, 1);

    const [shot] = await storage.getForExport(new Set([A]));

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
    await save(A, 1);
    await save(A, 2);

    const shots = await storage.getForExport(new Set([A]));

    expect(shots.map(({ entry }) => [entry.index, entry.timestamp])).toEqual([
      [0, 1],
      [1, 2],
    ]);
  });

  it('leaves the captures it does not return in the storage', async () => {
    await save(A, 1);
    await save(B, 2);

    await storage.getForExport(new Set([B]));

    expect((await storage.getAll()).map((shot) => shot.imageHash)).toEqual([A, B]);
  });

  it('reads the stored captures once per export', async () => {
    await save(A, 1);
    const read = vi.spyOn(session, 'getScreenshotsBySession');

    await storage.getForExport(new Set([A]));

    expect(read).toHaveBeenCalledTimes(1);
  });

  it('does not read the storage when no capture is wanted', async () => {
    const read = vi.spyOn(session, 'getScreenshotsBySession');

    expect(await storage.getForExport(new Set())).toEqual([]);

    expect(read).not.toHaveBeenCalled();
  });
});
