// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { showCopyResult } from '../authorDialogs.js';

/** 問題のコピーの結果のダイアログ。本文は開いた後に組み立てるので、説明もそこで付く (#1665) */
describe('showCopyResult', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('describes the dialog by the message and the note, and names each path list by its own label', async () => {
    const closed = showCopyResult({
      status: 'failed',
      message: 'Copy stopped',
      lists: [{ kind: 'written', label: 'Written files', paths: ['p.md'] }],
      issues: [],
      note: 'An empty file may remain',
    });
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const text = (el: Element, name: string) =>
      (el.getAttribute(name) ?? '').split(' ').map((id) => document.getElementById(id)?.textContent);
    expect(text(dialog, 'aria-describedby')).toEqual(['Copy stopped', 'An empty file may remain']);
    expect(text(dialog.querySelector('ul')!, 'aria-labelledby')).toEqual(['Written files']);

    document.querySelector<HTMLElement>('[data-action="close"]')!.click();
    await closed;
  });
});
