/**
 * 書き出す証明から撮影の記録を集めるところ (`collectRecordedCaptures`。#1215)。
 */

import { describe, expect, it } from 'vitest';
import { collectChainImageHashes, type StoredEvent } from '@typedcode/shared';
import { collectRecordedCaptures } from '../recordedCaptures.js';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

const event = (type: string, data: unknown): StoredEvent => ({ type, data }) as unknown as StoredEvent;

describe('collectRecordedCaptures (#1215)', () => {
  it('collects the hash and the storage key of every capture across the proofs', () => {
    const proofs = [
      [event('contentChange', 'x'), event('screenshotCapture', { imageHash: A, storageKey: 'key-a' })],
      [event('screenshotCapture', { imageHash: B })],
    ];

    expect(collectRecordedCaptures(proofs)).toEqual([
      { imageHash: A, storageKey: 'key-a' },
      { imageHash: B, storageKey: undefined },
    ]);
  });

  it('reads the same hashes as the verifier, skipping the records that have none', () => {
    const malformed = [null, {}, { imageHash: '' }, { imageHash: 1 }, { storageKey: 'key-only' }];
    const proofs = [[...malformed, { imageHash: A, storageKey: 7 }].map((data) => event('screenshotCapture', data))];

    const hashes = new Set(collectRecordedCaptures(proofs).map((capture) => capture.imageHash));

    expect(hashes).toEqual(collectChainImageHashes(proofs));
    expect([...hashes]).toEqual([A]);
  });
});
