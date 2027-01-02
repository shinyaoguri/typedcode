// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExamLinks } from '../../examLinks.js';
import { t } from '../../i18n/index.js';
import { showExportResult } from '../exportResult.js';

/** 書き出した後の画面の「試験を開くリンク」 (#1603) */
describe('showExportResult exam link', () => {
  const RESULT = {
    manifest: { examId: 'mid<b>', keyId: 'key-1' },
    packageHash: 'ab'.repeat(32),
    proctorToken: 'ABCD2345',
  };
  const SEB = 'https://editor.example.test/seb/exam#tcexam=abc';
  const show = (links: ExamLinks) => showExportResult(document.body, RESULT, 'mid.tcexam', links, 'trusted');
  const state = () => document.querySelector<HTMLElement>('.author-link')?.dataset.linkState;
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('[data-exam-link]')];
  const copied = () => document.querySelector<HTMLElement>('.author-link [role="status"]')!.dataset.copied;

  afterEach(() => {
    document.querySelector<HTMLElement>('#author-result-close')?.click();
    vi.unstubAllGlobals();
  });

  function clipboard(write: (items: { data: Record<string, string> }[]) => Promise<void>) {
    vi.stubGlobal(
      'ClipboardItem',
      class {
        constructor(readonly data: Record<string, string>) {}
      }
    );
    vi.stubGlobal('navigator', { clipboard: { write } });
  }

  it('copies the link as text and as an anchor that opens in a new window, without the proctor code', async () => {
    const write = vi.fn(async (_items: { data: Record<string, string> }[]) => undefined);
    clipboard(write);
    show({ status: 'ready', urls: { seb: SEB } });
    expect(buttons().map((button) => button.dataset.examLink)).toEqual(['seb']);

    buttons()[0]!.click();
    await vi.waitFor(() => expect(copied()).toBe('seb'));
    const { data } = write.mock.calls[0]![0][0]!;
    expect(data['text/plain']).toBe(SEB);
    const pasted = document.createElement('div');
    pasted.innerHTML = data['text/html']!;
    const anchor = pasted.firstElementChild as HTMLAnchorElement;
    expect([anchor.href, anchor.target, anchor.children.length]).toEqual([SEB, '_blank', 0]);
    expect(anchor.textContent).toContain('mid<b>');
    expect(JSON.stringify(data)).not.toContain(RESULT.proctorToken);
  });

  it('shows where to put an exam without a proctor code instead of a code to copy (#1624)', () => {
    const omitted = { ...RESULT, proctorToken: 'N0C0DE' };
    showExportResult(document.body, omitted, 'mid.tcexam', { status: 'ready', urls: { seb: SEB } }, 'trusted');
    const text = document.querySelector('#author-result-body')!.textContent!;
    expect([text.includes('N0C0'), text.includes(t('author.token.omittedNotice'))]).toEqual([false, true]);
    expect(text).toContain(t('author.result.linkHintOmitted'));
    expect(document.querySelector('#author-copy-token-btn')).toBeNull();
  });

  it('says so when the clipboard refuses', async () => {
    clipboard(() => Promise.reject(new Error('denied')));
    show({ status: 'ready', urls: { seb: SEB } });
    buttons()[0]!.click();
    await vi.waitFor(() => expect(copied()).toBe('failed'));
  });

  it('offers no copy when the exam does not fit in a link, and no section for a format that links cannot open', () => {
    show({ status: 'too-long' });
    expect([state(), buttons().length]).toEqual(['too-long', 0]);
    document.querySelector<HTMLElement>('#author-result-close')!.click();
    show({ status: 'unsupported' });
    expect(state()).toBeUndefined();
  });
});
