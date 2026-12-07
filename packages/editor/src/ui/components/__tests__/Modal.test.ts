// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { showCountdownDialog, showLockOverlay } from '../Modal.js';

/** 状態契約 (#433): 「開いている」= `[data-dialog]` が DOM にあって `.hidden` が付いていない */
function openDialogNames(): string[] {
  return [...document.querySelectorAll<HTMLElement>('[data-dialog]')]
    .filter((el) => !el.classList.contains('hidden'))
    .map((el) => el.dataset.dialog!);
}

describe('dialog state contract', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('puts the dialogName of countdown dialogs and lock overlays on their overlay', () => {
    void showCountdownDialog({
      title: 'T',
      message: 'M',
      seconds: 30,
      continueButtonText: 'Go',
      dialogName: 'countdown',
    });
    showLockOverlay({
      overlayId: 'lock',
      title: 'T',
      description: 'D',
      buttonText: 'Go',
      onResume: () => {},
      dialogName: 'lock',
    });

    expect(openDialogNames()).toEqual(['countdown', 'lock']);
  });
});
