/**
 * 試験を開くリンク (#1603 / ADR-1603) が、ファイルを選んだときと同じ形で作業スペースへ渡ることと、渡らない理由。
 * 署名の検査は `moveTo` (examWorkspace.test.ts) が見る。
 */

import {
  buildExamPackage,
  buildExamPackageV2,
  encodeExamLinkHash,
  EXAM_BUNDLE_SCHEMA,
  type ExamPackageFileV2,
} from '@typedcode/shared';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { examWorkspaceFor } from '../../core/workspace.js';
import type { ExamGatePlace } from '../../ui/components/ExamStartGate.js';
import { openExamLink } from '../examLink.js';

const input = (examId: string, variant: string | null) => ({
  examId,
  problemId: 'bundle',
  variant,
  kdf: { salt: '00112233445566778899aabbccddeeff', params: { memKiB: 256, iterations: 1, parallelism: 1 } },
  releaseTime: '2026-12-01T00:00:00.000Z',
  deadline: '2026-12-01T02:00:00.000Z',
  allowed: { languages: ['c'] },
});
const bundle = { schema: EXAM_BUNDLE_SCHEMA, problems: [{ problemId: 'p1', statement: '# P1' }] };
let signer: { keyId: string; privateKey: CryptoKey };

const sealed = (examId: string, variant: string | null = null): Promise<ExamPackageFileV2> =>
  buildExamPackageV2({ ...input(examId, variant), seb: null, input: null }, bundle, 'ABCD2345', signer);
const linkOf = async (json: unknown): Promise<string> => (await encodeExamLinkHash(JSON.stringify(json)))!;
const mover = (result: Awaited<ReturnType<ExamGatePlace['moveTo']>> = 'moved') =>
  vi.fn<ExamGatePlace['moveTo']>(async () => result);

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  signer = { keyId: 'author-test-1', privateKey: pair.privateKey };
});

describe('openExamLink', () => {
  it.each([
    [null, 'midterm.tcexam'],
    ['B', 'midterm-B.tcexam'],
  ] as const)('hands the sealed exam of variant %s to its workspace', async (variant, filename) => {
    const file = await sealed('midterm', variant);
    const moveTo = mover();

    expect(await openExamLink(await linkOf(file), moveTo)).toBe('moved');
    expect(moveTo).toHaveBeenCalledWith({ filename, file }, examWorkspaceFor('midterm', variant));
  });

  it('refuses a cut link, a value that is not an exam and an unusable id without moving', async () => {
    const moveTo = mover();
    const link = await linkOf(await sealed('midterm'));

    expect(await openExamLink(link.slice(0, -40), moveTo)).toBe('invalid-link');
    expect(await openExamLink('#tcexam=', moveTo)).toBe('invalid-link');
    expect(await openExamLink(await linkOf({ schema: 'tcclass/1' }), moveTo)).toBe('invalid-link');
    expect(await openExamLink(await linkOf(await sealed('..')), moveTo)).toBe('unusable-id');
    const legacy = await buildExamPackage(
      {
        ...input('midterm', null),
        formatVersion: 1,
        kdf: { algorithm: 'argon2id', ...input('midterm', null).kdf },
        keyId: signer.keyId,
        algorithm: 'ECDSA-P256',
      },
      JSON.stringify(bundle),
      'ABCD2345',
      signer
    );
    expect(await openExamLink(await linkOf(legacy), moveTo)).toBe('legacy-format');
    expect(moveTo).not.toHaveBeenCalled();
  });

  it('reports why the move did not happen, also when it throws', async () => {
    const link = await linkOf(await sealed('midterm'));

    expect(await openExamLink(link, mover('untrusted'))).toBe('untrusted');
    expect(await openExamLink(link, vi.fn().mockRejectedValue(new Error('no storage')))).toBe('move-failed');
  });
});
