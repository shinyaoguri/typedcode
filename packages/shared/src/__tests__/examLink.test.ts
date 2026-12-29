/**
 * 試験を開くリンクの符号化 (#1603 / ADR-1603)。届く値は誰でも作れるので、壊れた値・大きすぎる値で throw も停止もしないことを見る。
 */

import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodeExamLinkHash, encodeExamLinkHash, isExamLinkHash, MAX_EXAM_LINK_LENGTH } from '../exam/examLink.js';

const JSON_TEXT = JSON.stringify({ kind: 'exam-package', examId: '中間試験', body: 'ÿ>?~'.repeat(200) });
const hashOf = (bytes: Uint8Array) => `#tcexam=${Buffer.from(bytes).toString('base64url')}`;
/** 圧縮で縮まない文字列 */
const noise = (length: number) => {
  let state = 1;
  return Array.from({ length }, () => {
    state = (state * 48271) % 2147483647;
    return String.fromCharCode(33 + (state % 90));
  }).join('');
};

describe('exam link', () => {
  it('returns the same text after a round trip, using only characters that need no escaping in a URL', async () => {
    const hash = (await encodeExamLinkHash(JSON_TEXT))!;
    expect([/^#tcexam=[\w-]+$/.test(hash), new URL(`https://example.com/exam${hash}`).hash === hash]).toEqual([
      true,
      true,
    ]);
    expect(await decodeExamLinkHash(hash)).toBe(JSON_TEXT);
  });

  it('reads a link made by another gzip implementation', async () => {
    expect(await decodeExamLinkHash(hashOf(gzipSync(JSON_TEXT)))).toBe(JSON_TEXT);
  });

  it('recognizes only its own fragment', () => {
    expect(['#tcexam=x', '#tcexam=', '#tcexam', '#other=x', ''].map(isExamLinkHash)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
  });

  it.each([
    ['empty', '#tcexam='],
    ['another fragment', '#section'],
    ['not base64', '#tcexam=%%%'],
    ['not gzip', hashOf(new TextEncoder().encode(JSON_TEXT))],
    ['cut in the middle', hashOf(gzipSync(JSON_TEXT)).slice(0, -20)],
    ['not UTF-8', hashOf(gzipSync(new Uint8Array([0xff, 0xfe, 0xfd])))],
  ])('returns null for a fragment that is %s', async (_name, hash) => {
    expect(await decodeExamLinkHash(hash)).toBeNull();
  });

  it('stops expanding a small fragment that grows past the limit', async () => {
    const bomb = hashOf(gzipSync(new Uint8Array(5 * 1024 * 1024).fill(0x20)));
    expect(bomb.length).toBeLessThan(MAX_EXAM_LINK_LENGTH);
    expect(await decodeExamLinkHash(bomb)).toBeNull();
  });

  it('offers no link when it would be too long, and does not read one that is', async () => {
    expect(await encodeExamLinkHash(noise(MAX_EXAM_LINK_LENGTH))).toBeNull();
    const long = hashOf(gzipSync(noise(MAX_EXAM_LINK_LENGTH)));
    expect(long.length).toBeGreaterThan(MAX_EXAM_LINK_LENGTH);
    expect(await decodeExamLinkHash(long)).toBeNull();
  });
});
