/**
 * `readableEvents` (#995): 対応していない版の proof も結果画面を開くので、表示・統計・チャートが events を読む前に
 * 形を確かめる。読めない形は空にして、描画を例外で止めない。
 */

import { describe, expect, it } from 'vitest';
import { readableContent, readableEvents } from '../proofEvents.js';
import type { ProofFile } from '../../types.js';

const withEvents = (events: unknown): ProofFile => ({ version: '2.0.0', proof: { events } }) as unknown as ProofFile;

describe('readableEvents', () => {
  it.each([
    ['no proof', undefined],
    ['a proof without a body', { version: '2.0.0' } as unknown as ProofFile],
    ['events that are not an array', withEvents({ length: 3 })],
    ['a null event', withEvents([null])],
    ['an event without its fields', withEvents([{ type: 'contentChange' }])],
  ])('returns no events for %s, so drawing the result never throws', (_label, proof) => {
    expect(readableEvents(proof)).toEqual([]);
  });

  it('returns the events as they are when they can be read', () => {
    const event = {
      sequence: 0,
      timestamp: 1,
      type: 'contentChange',
      inputType: 'insertText',
      data: 'a',
      previousHash: 'a'.repeat(64),
      hash: 'b'.repeat(64),
      posw: { iterations: 1, nonce: 'n', intermediateHash: 'c'.repeat(64), computeTimeMs: 1 },
    };
    expect(readableEvents(withEvents([event]))).toEqual([event]);
  });
});

describe('readableContent (#1312)', () => {
  it.each([
    ['no proof', undefined, ''],
    ['a proof without a content', {}, ''],
    ['a content that is not text', { content: { length: 3 } }, ''],
    ['an empty content', { content: '' }, ''],
    ['a text', { content: 'int main' }, 'int main'],
  ])('returns only text for %s', (_label, proof, content) => {
    expect(readableContent(proof as unknown as ProofFile | undefined)).toBe(content);
  });
});
