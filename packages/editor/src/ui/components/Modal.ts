/**
 * Modal Component
 *
 * Provides functionality for showing and managing modal dialogs.
 */

import { attachDialogA11y } from '@typedcode/app-ui/dialog-a11y';

// `showModal` の実体は app-ui (author と共有)。editor 側の呼び出し元は従来どおりここから読む
export { showModal, type ModalButton, type ModalOptions } from '@typedcode/app-ui/modal';

/**
 * 同じ id で出し直されたときに前の countdown / lock overlay の片付け (timer・keydown リスナーの解放) を
 * 呼ぶための表 (#305)。DOM から外すだけだと、前の回の interval とフォーカスの閉じ込めが残る
 */
const overlayDisposers = new Map<string, () => void>();

// ============================================================================
// Countdown Dialog
// ============================================================================

export interface CountdownDialogOptions {
  /** Dialog title */
  title: string;
  /** Message to show (above countdown) */
  message: string;
  /** Initial countdown in seconds */
  seconds: number;
  /** Button text for continue action */
  continueButtonText: string;
  /** Optional header icon */
  icon?: string;
  /** Optional dialog ID for uniqueness */
  dialogId?: string;
  /** Optional countdown label */
  countdownLabel?: string;
  /**
   * 状態契約の `data-dialog` に出す名前 (packages/editor/AGENTS.md「状態契約」)。
   * overlay (開閉で `.hidden` が付く・DOM から外れる要素) に付ける。
   */
  dialogName?: string;
}

/**
 * Show a countdown dialog
 *
 * @returns true if continue button clicked, false if timeout
 */
export function showCountdownDialog(options: CountdownDialogOptions): Promise<boolean> {
  const {
    title,
    message,
    seconds,
    continueButtonText,
    icon = 'codicon codicon-watch',
    dialogId = 'countdown-dialog-overlay',
    countdownLabel = '',
    dialogName,
  } = options;

  return new Promise((resolve) => {
    // Remove existing dialog (前の回の timer とリスナーも解放する)
    overlayDisposers.get(dialogId)?.();
    document.getElementById(dialogId)?.remove();

    let remainingSeconds = seconds;
    let countdownInterval: ReturnType<typeof setInterval> | null = null;

    const formatTime = (secs: number): string => {
      const min = Math.floor(secs / 60);
      const sec = secs % 60;
      return `${min}:${sec.toString().padStart(2, '0')}`;
    };

    // Create overlay
    const overlay = document.createElement('div');
    overlay.id = dialogId;
    overlay.className = 'modal-overlay';
    if (dialogName) overlay.dataset.dialog = dialogName;
    overlay.innerHTML = `
      <div class="modal-dialog modal-warning countdown-dialog">
        <div class="modal-header">
          <i class="${icon}" aria-hidden="true"></i>
          <h3>${title}</h3>
        </div>
        <div class="modal-body">
          <p>${message}</p>
          <div class="countdown-display">
            <span class="countdown-time">${formatTime(remainingSeconds)}</span>
            ${countdownLabel ? `<span class="countdown-label">${countdownLabel}</span>` : ''}
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-primary countdown-continue-btn">
            <i class="codicon codicon-play"></i>
            ${continueButtonText}
          </button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const countdownTimeEl = overlay.querySelector('.countdown-time');
    const continueBtn = overlay.querySelector<HTMLElement>('.countdown-continue-btn');
    const dialog = overlay.querySelector<HTMLElement>('.countdown-dialog')!;

    // a11y (#305): 名前付きの modal dialog、続行ボタンへの初期フォーカス、Tab の閉じ込め。
    // 閉じる手段は続行ボタンと時間切れだけ (Escape では閉じない = 従来どおり)
    const a11y = attachDialogA11y(dialog, {
      labelledBy: dialog.querySelector<HTMLElement>('.modal-header h3')!,
      initialFocus: continueBtn,
      closeOnEscape: false,
      onRequestClose: () => undefined,
    });

    // 冪等: 続行・時間切れ・出し直しのどれから呼ばれても片付けは 1 回
    let disposed = false;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      if (countdownInterval) {
        clearInterval(countdownInterval);
        countdownInterval = null;
      }
      if (overlayDisposers.get(dialogId) === dispose) overlayDisposers.delete(dialogId);
      a11y.close();
    };
    overlayDisposers.set(dialogId, dispose);

    const cleanup = (): void => {
      dispose();
      overlay.classList.add('hidden');
      setTimeout(() => overlay.remove(), 200);
    };

    // Start countdown
    countdownInterval = setInterval(() => {
      remainingSeconds--;
      if (countdownTimeEl) {
        countdownTimeEl.textContent = formatTime(remainingSeconds);
      }

      if (remainingSeconds <= 0) {
        cleanup();
        resolve(false); // Timeout
      }
    }, 1000);

    // Continue button click
    continueBtn?.addEventListener('click', () => {
      cleanup();
      resolve(true);
    });
  });
}

// ============================================================================
// Lock Overlay
// ============================================================================

export interface LockOverlayOptions {
  /** Overlay ID */
  overlayId: string;
  /** Main title */
  title: string;
  /** Description message */
  description: string;
  /** Optional hint text */
  hint?: string;
  /** Button text */
  buttonText: string;
  /** Icon: full classes (such as `codicon codicon-debug-pause`) */
  icon?: string;
  /** Callback when button is clicked */
  // biome-ignore lint/suspicious/noConfusingVoidType: コールバックの戻り値として「何も返さない関数」(`() => void`) も受けるため。undefined に置き換えると、呼び出し側の `() => void` 型のハンドラを渡せなくなる
  onResume: () => void | Promise<boolean | undefined>;
  /** 状態契約の `data-action` に出す値と、ボタンの印。省略時は `resume` と再生の印 */
  buttonAction?: string;
  buttonIcon?: string;
  /** Secondary button text (optional) */
  secondaryButtonText?: string;
  /** Callback when secondary button is clicked */
  // biome-ignore lint/suspicious/noConfusingVoidType: コールバックの戻り値として「何も返さない関数」(`() => void`) も受けるため。undefined に置き換えると、呼び出し側の `() => void` 型のハンドラを渡せなくなる
  onSecondaryAction?: () => void | Promise<boolean | undefined>;
  /** 省略時は `continue` と、隠す印 */
  secondaryButtonAction?: string;
  secondaryButtonIcon?: string;
  /** どの画面よりも前に出す (試験の開始や記録の停止の画面にも重ねる) */
  topmost?: boolean;
  /**
   * 状態契約の `data-dialog` に出す名前 (packages/editor/AGENTS.md「状態契約」)。
   * overlay (開閉で `.hidden` が付く・DOM から外れる要素) に付ける。
   */
  dialogName?: string;
}

/**
 * Show a fullscreen lock overlay
 *
 * @returns Object with hide method to remove the overlay
 */
export function showLockOverlay(options: LockOverlayOptions): { hide: () => void } {
  const {
    overlayId,
    title,
    description,
    hint,
    buttonText,
    icon = 'codicon codicon-debug-pause',
    onResume,
    buttonAction = 'resume',
    buttonIcon = 'codicon codicon-play',
    secondaryButtonText,
    onSecondaryAction,
    secondaryButtonAction = 'continue',
    secondaryButtonIcon = 'codicon codicon-eye-closed',
    topmost = false,
    dialogName,
  } = options;

  // Remove existing overlay (前の回のリスナーも解放する)
  overlayDisposers.get(overlayId)?.();
  document.getElementById(overlayId)?.remove();

  const overlay = document.createElement('div');
  overlay.id = overlayId;
  overlay.className = `modal-overlay modal-blocking${topmost ? ' modal-topmost' : ''}`;
  if (dialogName) overlay.dataset.dialog = dialogName;

  const secondaryButton =
    secondaryButtonText && onSecondaryAction
      ? `<button class="btn btn-secondary" data-action="${secondaryButtonAction}">
          <i class="${secondaryButtonIcon}" aria-hidden="true"></i> ${secondaryButtonText}
        </button>`
      : '';

  overlay.innerHTML = `
    <div class="modal-dialog modal-warning">
      <div class="modal-header">
        <i class="${icon}" aria-hidden="true"></i>
        <h2>${title}</h2>
      </div>
      <div class="modal-body">
        <p>${description}</p>
        ${hint ? `<p class="modal-hint">${hint}</p>` : ''}
      </div>
      <div class="modal-footer">
        ${secondaryButton}
        <button class="btn btn-primary" data-action="${buttonAction}">
          <i class="${buttonIcon}" aria-hidden="true"></i> ${buttonText}
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const content = overlay.querySelector<HTMLElement>('.modal-dialog')!;
  const resumeBtn = overlay.querySelector<HTMLElement>('.btn-primary');

  // a11y (#305): 名前付きの modal dialog、再開ボタンへの初期フォーカス、Tab の閉じ込め。
  // 閉じる手段はボタン (と呼び出し側の hide / hideLockOverlay) だけ (Escape では閉じない = 従来どおり)
  const a11y = attachDialogA11y(content, {
    labelledBy: content.querySelector<HTMLElement>('h2')!,
    initialFocus: resumeBtn,
    closeOnEscape: false,
    onRequestClose: () => undefined,
  });
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    if (overlayDisposers.get(overlayId) === dispose) overlayDisposers.delete(overlayId);
    a11y.close();
  };
  overlayDisposers.set(overlayId, dispose);

  // コールバックの実行中は、どちらのボタンからも新しい操作を受けない (showModal と同じ。#744)。
  // disabled にするとフォーカスが外れて Tab の閉じ込めに響くので、ハンドラ側で弾く。
  // false を返した・throw した後は再び押せるよう、finally で戻す
  let busy = false;
  // biome-ignore lint/suspicious/noConfusingVoidType: onResume / onSecondaryAction と同じ型を受けるため
  const runAction = async (action: () => void | Promise<boolean | undefined>): Promise<void> => {
    if (busy) return;
    busy = true;
    let result: unknown;
    try {
      result = await action();
    } finally {
      busy = false;
    }
    // If callback returns true or void, hide the overlay
    if (result !== false) {
      hide();
    }
  };

  resumeBtn?.addEventListener('click', () => runAction(onResume));

  // Secondary button handler
  if (secondaryButtonText && onSecondaryAction) {
    const secondaryBtn = overlay.querySelector('.btn-secondary');
    secondaryBtn?.addEventListener('click', () => runAction(onSecondaryAction));
  }

  const hide = (): void => {
    dispose();
    overlay.classList.add('hidden');
    setTimeout(() => overlay.remove(), 200);
  };

  return { hide };
}

/**
 * Hide a lock overlay by ID
 */
export function hideLockOverlay(overlayId: string): void {
  overlayDisposers.get(overlayId)?.();
  const overlay = document.getElementById(overlayId);
  if (overlay) {
    overlay.classList.add('hidden');
    setTimeout(() => overlay.remove(), 200);
  }
}
