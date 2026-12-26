// @vitest-environment happy-dom
/** ファイルの削除の確認 (#1311): 「削除」を押したときだけ true。フォーカスは取り消しの側から始まる */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { confirmDeleteFile } from '../DeleteFileDialog.js';

const dialog = () => document.querySelector<HTMLElement>('[data-dialog="delete-file"]');
const button = (action: string) => dialog()!.querySelector<HTMLElement>(`[data-action="${action}"]`)!;

beforeEach(() => {
  document.body.innerHTML = '<button id="opener">opener</button>';
  document.getElementById('opener')!.focus();
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('confirmDeleteFile', () => {
  it('names the file as text and starts on the cancel button', () => {
    void confirmDeleteFile('<img>.c');
    expect(dialog()!.textContent).toContain('<img>.c');
    expect(document.activeElement).toBe(button('cancel'));
  });

  it('resolves true only when delete is pressed', async () => {
    const answer = confirmDeleteFile('a.c');
    button('delete').click();
    expect(await answer).toBe(true);
    expect(dialog()).toBeNull();
  });

  it.each([
    ['the cancel button', () => button('cancel').click()],
    ['a click outside', () => dialog()!.click()],
    ['Escape', () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))],
  ])('resolves false via %s and returns the focus', async (_label, dismiss) => {
    const answer = confirmDeleteFile('a.c');
    dismiss();
    expect(await answer).toBe(false);
    expect(document.activeElement?.id).toBe('opener');
  });
});
