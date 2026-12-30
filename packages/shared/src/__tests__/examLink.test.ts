/**
 * 試験を開くリンクの符号化 (#1603 / ADR-1603)。届く値は誰でも作れるので、壊れた値・大きすぎる値で throw も停止もしないことを見る。
 * 監督コードなしの試験 (#1630) は、暗号化の前の文字列を運び、元のファイルに戻ることと、書き換えが断られることも見る。
 */

import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { encodeExamBundle, EXAM_BUNDLE_SCHEMA } from '../exam/examBundle.js';
import { decodeExamLinkHash, encodeExamLinkHash, isExamLinkHash, MAX_EXAM_LINK_LENGTH } from '../exam/examLink.js';
import { sealExamPlaintext } from '../exam/examPackage.js';
import {
  buildExamPackageV2,
  type ExamPackageFileV2,
  parseExamPackageV2,
  verifyExamPackageFileV2WithRegistry,
} from '../exam/examPackageV2.js';
import { NO_PROCTOR_CODE_KDF_PARAMS, NO_PROCTOR_CODE_START_TOKEN } from '../exam/examWithoutProctorCode.js';
import type { ExamBundle, ExamKdfParams } from '../types/exam.js';
import { JAPANESE_EXAM } from './fixtures/examStatementsJa.js';
import {
  createTestKeys,
  TEST_FAST_KDF,
  TEST_RELEASE_TIME,
  TEST_START_TOKEN,
} from './fixtures/recordedProofFixtures.js';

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

describe('link to an exam without a proctor code (#1630)', async () => {
  const keys = await createTestKeys();
  const SHORT: ExamBundle = { schema: EXAM_BUNDLE_SCHEMA, problems: [{ problemId: 'p1', statement: '# 最大値\n' }] };
  const seal = (
    bundle = SHORT,
    startToken: string = NO_PROCTOR_CODE_START_TOKEN,
    params: ExamKdfParams = { ...NO_PROCTOR_CODE_KDF_PARAMS }
  ) =>
    buildExamPackageV2(
      {
        examId: 'exam-1',
        problemId: 'bundle',
        variant: null,
        kdf: { salt: TEST_FAST_KDF.salt, params },
        releaseTime: TEST_RELEASE_TIME,
        deadline: '2999-12-31T00:00:00.000Z',
        allowed: { languages: ['c'] },
        seb: null,
        input: null,
      },
      bundle,
      startToken,
      keys.examAuthority
    );
  const isSigned = async (json: string) => {
    const parsed = parseExamPackageV2(JSON.parse(json));
    return parsed.ok && (await verifyExamPackageFileV2WithRegistry(parsed.file, [keys.examAuthorityEntry])).valid;
  };
  /** 暗号文を運ぶ形のリンク */
  const sealedLink = (file: ExamPackageFileV2) => hashOf(gzipSync(JSON.stringify(file)));
  const contentsOf = (hash: string) =>
    JSON.parse(gunzipSync(Buffer.from(hash.slice('#tcexam='.length), 'base64url')).toString('utf8'));
  /** 暗号化の前の文字列を運ぶ形のリンクを、符号化を通さずに作る */
  const openLink = (file: ExamPackageFileV2, plaintext: unknown, patch: Record<string, unknown> = {}) => {
    const { algorithm, iv } = file.cipher;
    return hashOf(gzipSync(JSON.stringify({ ...file, cipher: { algorithm, iv, plaintext }, ...patch })));
  };

  it('carries the problems in the open and gives back the very file that was signed', async () => {
    const file = await seal();
    const hash = (await encodeExamLinkHash(JSON.stringify(file)))!;
    const { algorithm, iv } = file.cipher;
    expect(contentsOf(hash)).toEqual({ ...file, cipher: { algorithm, iv, plaintext: encodeExamBundle(SHORT) } });
    const read = (await decodeExamLinkHash(hash))!;
    expect(read).toBe(JSON.stringify(file));
    expect(await isSigned(read)).toBe(true);
  });

  it('is at most 60% as long as a link that carries the ciphertext, for 3,000 characters of Japanese', async () => {
    const characters = JAPANESE_EXAM.problems.reduce((sum, { statement }) => sum + statement.length, 0);
    expect([characters > 2_700, characters < 3_300]).toEqual([true, true]);
    const file = await seal(JAPANESE_EXAM);
    const length = (await encodeExamLinkHash(JSON.stringify(file)))!.length;
    expect(length / sealedLink(file).length).toBeLessThanOrEqual(0.6);
  });

  it('still opens a link that carries the ciphertext', async () => {
    const file = await seal();
    expect(await decodeExamLinkHash(sealedLink(file))).toBe(JSON.stringify(file));
  });

  it.each([
    ['stronger params', { memKiB: 512, iterations: 1, parallelism: 1 }],
    ['the lowest params', { ...NO_PROCTOR_CODE_KDF_PARAMS }],
  ])('does not change the link to an exam that needs a code, sealed with %s', async (_name, params) => {
    const file = await seal(SHORT, TEST_START_TOKEN, params);
    const hash = (await encodeExamLinkHash(JSON.stringify(file)))!;
    expect(hash).toBe(sealedLink(file));
    expect(await decodeExamLinkHash(hash)).toBe(JSON.stringify(file));
  });

  it('keeps the ciphertext when sealing again would not give the same one', async () => {
    const file = await seal();
    // 復号した文字列からは BOM が落ちるので、封印し直すと別の暗号文になる
    file.cipher = await sealExamPlaintext(file.kdf, `\uFEFF${JSON.stringify(SHORT)}`, NO_PROCTOR_CODE_START_TOKEN);
    expect(await encodeExamLinkHash(JSON.stringify(file))).toBe(sealedLink(file));
  });

  it('offers no link for problems that compress well but expand past what the reader accepts', async () => {
    // JSON の中の JSON では引用符 1 つが 4 文字になるので、ファイルは上限に収まっても、展開した中身は超える
    const file = await seal({ ...SHORT, problems: [{ problemId: 'p1', statement: '"'.repeat(1_100_000) }] });
    expect(await encodeExamLinkHash(JSON.stringify(file))).toBeNull();
  });

  it('gives no file that would be larger than a link with the ciphertext can carry', async () => {
    const link = openLink(await seal(), 'a'.repeat(3.5 * 1024 * 1024));
    expect(link.length).toBeLessThan(MAX_EXAM_LINK_LENGTH);
    expect(await decodeExamLinkHash(link)).toBeNull();
  });

  it('gives a file that fails the signature check when the problems in the link were changed', async () => {
    const changed = encodeExamBundle(SHORT).replace('最大値', '最小値');
    const read = await decodeExamLinkHash(openLink(await seal(), changed));
    expect(read).not.toBeNull();
    expect(await isSigned(read!)).toBe(false);
  });

  it('does not seal with stronger params than the published ones', async () => {
    const params = { memKiB: 512, iterations: 1, parallelism: 1 };
    const file = await seal(SHORT, NO_PROCTOR_CODE_START_TOKEN, params);
    expect(await decodeExamLinkHash(openLink(file, JSON.stringify(SHORT)))).toBeNull();
  });

  it.each<[string, unknown, Record<string, unknown>]>([
    ['problems that are not a string', { schema: EXAM_BUNDLE_SCHEMA }, {}],
    ['no kdf', JSON.stringify(SHORT), { kdf: undefined }],
    ['no params', JSON.stringify(SHORT), { kdf: { algorithm: 'argon2id', salt: TEST_FAST_KDF.salt } }],
    ['no salt', JSON.stringify(SHORT), { kdf: { algorithm: 'argon2id', params: { ...NO_PROCTOR_CODE_KDF_PARAMS } } }],
    ['no IV', JSON.stringify(SHORT), { cipher: { algorithm: 'AES-256-GCM', plaintext: JSON.stringify(SHORT) } }],
  ])('returns null for a link that carries %s', async (_name, plaintext, patch) => {
    expect(await decodeExamLinkHash(openLink(await seal(), plaintext, patch))).toBeNull();
  });
});
