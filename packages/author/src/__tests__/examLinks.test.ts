import { randomBytes } from 'node:crypto';
import { decodeExamLinkHash } from '@typedcode/shared';
import { describe, expect, it } from 'vitest';
import { createExamLinks } from '../examLinks.js';

/** 書き出した試験を開くリンク (#1603) */
describe('createExamLinks', () => {
  const EDITOR = 'https://editor.example.test';
  const exam = (patch: Record<string, unknown> = {}) =>
    ({ kind: 'exam-package', examId: 'midterm', seb: null, ...patch }) as unknown as Parameters<
      typeof createExamLinks
    >[0];
  const opened = async (url: string) => {
    const { origin, pathname, search, hash } = new URL(url);
    return { at: `${origin}${pathname}${search}`, exam: JSON.parse((await decodeExamLinkHash(hash))!) };
  };

  it('makes a link for the browser and one for SEB that carry the exported exam', async () => {
    const links = await createExamLinks(exam(), EDITOR);
    if (links.status !== 'ready') throw new Error(links.status);
    expect(await opened(links.urls.browser!)).toEqual({ at: `${EDITOR}/exam`, exam: exam() });
    expect(await opened(links.urls.seb!)).toEqual({ at: `${EDITOR}/seb/exam`, exam: exam() });
  });

  it('makes only the SEB link for an exam that requires SEB', async () => {
    const links = await createExamLinks(exam({ seb: { configKeys: ['a'.repeat(64)] } }), EDITOR);
    expect(links.status === 'ready' && Object.keys(links.urls)).toEqual(['seb']);
  });

  it('makes no link for an exam that is too large or in the old format', async () => {
    const large = exam({ ciphertext: randomBytes(400_000).toString('hex') });
    expect((await createExamLinks(large, EDITOR)).status).toBe('too-long');
    const legacy = exam();
    delete (legacy as { kind?: string }).kind;
    expect((await createExamLinks(legacy, EDITOR)).status).toBe('unsupported');
  });
});
