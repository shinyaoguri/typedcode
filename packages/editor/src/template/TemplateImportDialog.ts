/**
 * TemplateImportDialog - テンプレートインポートダイアログ
 * ファイル選択と確認ダイアログを提供
 */

import { escapeHtml, type ParsedTemplate } from '@typedcode/shared';
import { t } from '../i18n/index.js';
import { attachDialogA11y } from '@typedcode/app-ui/dialog-a11y';

export class TemplateImportDialog {
  /**
   * ファイル選択ダイアログを表示
   */
  async selectFile(): Promise<File | null> {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.yaml,.yml';

      input.addEventListener('change', () => {
        const file = input.files?.[0] ?? null;
        resolve(file);
      });

      // キャンセル時
      input.addEventListener('cancel', () => {
        resolve(null);
      });

      input.click();
    });
  }

  /**
   * 確認ダイアログを表示
   * @param template - パース済みテンプレート
   * @param hasExistingTabs - 既存タブがあるか
   * @returns 確認結果
   */
  async showConfirmation(template: ParsedTemplate, hasExistingTabs: boolean): Promise<boolean> {
    return new Promise((resolve) => {
      // モーダル要素を作成
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay';
      // 状態契約 (packages/editor/AGENTS.md「状態契約」)。閉じると DOM から外れる。
      overlay.dataset.dialog = 'template-import';

      const modal = document.createElement('div');
      modal.className = 'modal-dialog template-import-modal';

      const templateName = template.metadata.name ?? t('template.unnamedTemplate');

      // ファイルリストを生成
      const fileList = template.files.map((f) => `<li>${escapeHtml(f.filename)} (${f.language})</li>`).join('');

      const row = (label: string, value: string): string => `<dt>${label}</dt><dd>${escapeHtml(value)}</dd>`;
      const { author, description } = template.metadata;

      modal.innerHTML = `
        <div class="modal-header">
          <i class="codicon codicon-go-to-file" aria-hidden="true"></i>
          <h3>${t('template.confirmTitle')}</h3>
        </div>
        <div class="modal-body">
          <dl class="template-meta">
            ${row(t('template.templateName'), templateName)}
            ${row(t('template.fileCount'), String(template.files.length))}
            ${author ? row(t('template.author'), author) : ''}
            ${description ? row(t('template.description'), description) : ''}
          </dl>
          <p class="template-files-label" id="template-files-label">${t('template.filesToCreate')}</p>
          <ul class="template-files" aria-labelledby="template-files-label">${fileList}</ul>
          ${
            hasExistingTabs
              ? `<p class="modal-note modal-note-warning"><i class="codicon codicon-warning" aria-hidden="true"></i><span>${t('template.warningExistingTabs')}</span></p>`
              : ''
          }
        </div>
        <div class="modal-footer">
          <button id="template-cancel-btn" class="btn btn-secondary">${t('common.cancel')}</button>
          <button id="template-confirm-btn" class="btn btn-primary">${t('template.import')}</button>
        </div>
      `;

      overlay.appendChild(modal);
      document.body.appendChild(overlay);

      // イベントハンドラ
      const confirmBtn = modal.querySelector<HTMLElement>('#template-confirm-btn');
      const cancelBtn = modal.querySelector<HTMLElement>('#template-cancel-btn');

      // a11y (#305): どの経路 (ボタン・overlay・Escape) で閉じても finish を通り、リスナー解放は 1 回。
      // 既存タブへの影響を警告しているときは、取り消し側から始める
      const a11y = attachDialogA11y(modal, {
        labelledBy: modal.querySelector<HTMLElement>('h3')!,
        initialFocus: hasExistingTabs ? cancelBtn : confirmBtn,
        onRequestClose: () => finish(false),
      });

      let finished = false;
      const finish = (confirmed: boolean): void => {
        if (finished) return;
        finished = true;
        a11y.close();
        overlay.remove();
        resolve(confirmed);
      };

      confirmBtn?.addEventListener('click', () => finish(true));
      cancelBtn?.addEventListener('click', () => finish(false));

      // オーバーレイクリックでキャンセル
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
          finish(false);
        }
      });
    });
  }

  /**
   * 進捗表示を更新するためのモーダルを表示
   */
  showProgress(): { update: (current: number, total: number, filename: string) => void; close: () => void } {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    // 状態契約 (packages/editor/AGENTS.md「状態契約」)。close で DOM から外れる。
    overlay.dataset.dialog = 'template-progress';

    const modal = document.createElement('div');
    modal.className = 'modal-dialog template-progress-modal';

    modal.innerHTML = `
      <div class="modal-header">
        <i class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></i>
        <h3>${t('template.importing')}</h3>
      </div>
      <div class="modal-body">
        <p>
          <span id="template-progress-current">0</span> / <span id="template-progress-total">0</span>
          <span class="template-progress-filename" id="template-progress-filename"></span>
        </p>
        <div class="modal-progress">
          <div class="modal-progress-bar" id="template-progress-bar"></div>
        </div>
      </div>
    `;

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    const currentEl = modal.querySelector('#template-progress-current') as HTMLElement;
    const totalEl = modal.querySelector('#template-progress-total') as HTMLElement;
    const filenameEl = modal.querySelector('#template-progress-filename') as HTMLElement;
    const progressBar = modal.querySelector('#template-progress-bar') as HTMLElement;

    // 進行表示で閉じられないので Escape は無視する。操作できる要素が無いのでダイアログ自身がフォーカスを持つ (#305)
    const a11y = attachDialogA11y(modal, {
      labelledBy: modal.querySelector<HTMLElement>('h3')!,
      closeOnEscape: false,
      onRequestClose: () => {},
    });

    return {
      update: (current: number, total: number, filename: string) => {
        currentEl.textContent = String(current);
        totalEl.textContent = String(total);
        filenameEl.textContent = filename;
        progressBar.style.width = `${(current / total) * 100}%`;
      },
      close: () => {
        a11y.close();
        overlay.remove();
      },
    };
  }
}

// シングルトンエクスポート
export const templateImportDialog = new TemplateImportDialog();
