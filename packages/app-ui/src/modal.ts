/**
 * Modal Component (showModal)
 *
 * モーダルダイアログを出す。editor と author が同じ見た目・同じ a11y (`dialogA11y.ts`) で使う。
 * カウントダウン・ロック画面は editor にだけあるので、editor の `ui/components/Modal.ts` に残る。
 */

import { attachDialogA11y } from './dialogA11y.js';
import { sharedIcon } from './icons.js';

export interface ModalButton {
  /** Button text */
  text: string;
  /** Button type for styling */
  type: 'primary' | 'cancel' | 'danger';
  /** Click handler - if returns true, modal closes */
  onClick?: () => boolean | undefined | Promise<boolean | undefined>;
  /** Whether button is disabled */
  disabled?: boolean;
  /** Optional icon: full classes (such as `codicon codicon-edit`) */
  icon?: string;
  /** 状態契約の `data-action` に出す値 (E2E がボタンを翻訳テキストに依らず選ぶため) */
  action?: string;
}

export interface ModalOptions {
  /** Modal title */
  title: string;
  /** Modal body content (HTML string or text) */
  content: string;
  /** 見出しの印の色 (`_dialog.css`)。戻せない操作は danger */
  variant?: 'default' | 'warning' | 'danger';
  /** Header icon: full classes (such as `codicon codicon-edit`) */
  icon?: string;
  /** Footer buttons */
  buttons?: ModalButton[];
  /** Whether clicking overlay closes the modal */
  closeOnOverlayClick?: boolean;
  /**
   * Whether the Escape key closes the modal.
   * Defaults to `closeOnOverlayClick`: a modal that must not be dismissed from outside
   * cannot be dismissed with Escape either.
   */
  closeOnEscape?: boolean;
  /** Custom CSS class for the modal dialog */
  className?: string;
  /**
   * 状態契約の `data-dialog` に出す名前 (packages/editor/AGENTS.md「状態契約」)。
   * overlay (開閉で `.hidden` が付く・DOM から外れる要素) に付ける。
   */
  dialogName?: string;
}

const BUTTON_CLASS = {
  primary: 'btn btn-primary',
  cancel: 'btn btn-secondary',
  danger: 'btn btn-danger',
} as const satisfies Record<ModalButton['type'], string>;

/** 初期フォーカスの置き場。破壊的な操作があるときは取り消しを優先する */
function pickInitialFocus(buttons: ModalButton[], elements: HTMLButtonElement[]): HTMLButtonElement | undefined {
  const enabled = elements.flatMap((el, i) => (buttons[i]?.disabled ? [] : [{ el, type: buttons[i]!.type }]));
  const find = (type: ModalButton['type']): HTMLButtonElement | undefined => enabled.find((b) => b.type === type)?.el;
  const hasDanger = enabled.some((b) => b.type === 'danger');
  return (hasDanger ? find('cancel') : undefined) ?? find('primary') ?? enabled[0]?.el;
}

/**
 * Show a modal dialog
 *
 * a11y (#305): role / aria-modal / aria-labelledby、初期フォーカス、Tab の閉じ込め、
 * 起点へのフォーカス復帰は `dialogA11y.ts` が担う。どの経路で閉じても同じ `closeModal` を通り、
 * document のリスナーはそこで解放される。
 *
 * @param options - Modal configuration
 * @returns Promise that resolves when modal is closed
 */
export async function showModal(options: ModalOptions): Promise<void> {
  const {
    title,
    content,
    variant = 'default',
    icon = sharedIcon('info'),
    buttons = [{ text: 'OK', type: 'primary' }],
    closeOnOverlayClick = true,
    closeOnEscape = closeOnOverlayClick,
    className,
    dialogName,
  } = options;

  return new Promise((resolve) => {
    // Create overlay
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    if (dialogName) overlay.dataset.dialog = dialogName;

    // Create dialog
    const dialog = document.createElement('div');
    dialog.className = variant === 'default' ? 'modal-dialog' : `modal-dialog modal-${variant}`;
    if (className) {
      dialog.classList.add(className);
    }

    // Build dialog HTML
    dialog.innerHTML = `
      <div class="modal-header">
        <i class="${icon}" aria-hidden="true"></i>
        <h3>${title}</h3>
      </div>
      <div class="modal-body">
        ${content}
      </div>
      <div class="modal-footer"></div>
    `;

    // Add buttons
    const footer = dialog.querySelector('.modal-footer')!;
    const buttonEls: HTMLButtonElement[] = [];
    // onClick 実行中・閉じる処理中は、ボタン・Escape・overlay のどれからも新しい操作を受けない
    let busy = false;
    let closed = false;

    buttons.forEach((btn) => {
      const button = document.createElement('button');
      button.className = BUTTON_CLASS[btn.type];
      if (btn.action) button.dataset.action = btn.action;
      if (btn.disabled) {
        button.disabled = true;
      }
      button.innerHTML = btn.icon ? `<i class="${btn.icon}" aria-hidden="true"></i> ${btn.text}` : btn.text;

      button.addEventListener('click', async () => {
        // 実行中は全ボタンを disabled にするので、再クリックはここに届かない
        busy = true;
        buttonEls.forEach((el) => {
          el.disabled = true;
        });
        // disabled になった要素はフォーカスを失うので、トラップの内側に留める
        dialog.focus();
        let shouldClose: boolean | undefined = false; // onClick が例外を投げたときは閉じずに戻す
        try {
          shouldClose = btn.onClick ? await btn.onClick() : true;
        } finally {
          busy = false;
          if (shouldClose === false) {
            buttonEls.forEach((el, i) => {
              el.disabled = buttons[i]?.disabled ?? false;
            });
          }
        }
        if (shouldClose !== false) {
          closeModal();
        } else {
          button.focus();
        }
      });

      buttonEls.push(button);
      footer.appendChild(button);
    });

    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    const a11y = attachDialogA11y(dialog, {
      labelledBy: dialog.querySelector<HTMLElement>('.modal-header h3')!,
      initialFocus: pickInitialFocus(buttons, buttonEls),
      closeOnEscape,
      onRequestClose: () => {
        if (!busy) closeModal();
      },
    });

    // Close modal function (冪等: どの経路から何度呼ばれても片付けと resolve は 1 回)
    const closeModal = (): void => {
      if (closed) return;
      closed = true;
      a11y.close();
      overlay.classList.add('hidden');
      setTimeout(() => {
        overlay.remove();
        resolve();
      }, 200);
    };

    // Handle overlay click
    if (closeOnOverlayClick) {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay && !busy) {
          closeModal();
        }
      });
    }
  });
}
