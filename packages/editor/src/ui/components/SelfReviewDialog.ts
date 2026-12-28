/**
 * SelfReviewDialog - 提出前セルフレビュー (ADR-0022)
 *
 * export 直前に自分の制作過程 (ProcessSummary) を確認し、任意の振り返りノートを
 * 書けるモーダル。位置づけは「監視ではなく鏡」— 学生が自分の過程を先に見る。
 *
 * - ZIP に入るファイルを並べ、タブを閉じているものに印を付ける (#1311。閉じたファイルも提出に入るため)
 * - ノートは任意。空のまま進めば reflectionNote イベントは記録されない
 * - キャンセルで export 自体を中止できる
 * - 表示は中立 (疑い・判定の意味づけをしない)
 * - a11y (#305) は `dialogA11y.ts` が担う。Escape では閉じない (書きかけのノートを一つのキーで失わせない。閉じる手段はキャンセルボタン / ×)
 */

import { escapeHtml, type ProcessSummary } from '@typedcode/shared';
import { t } from '../../i18n/index.js';
import { attachDialogA11y, type DialogA11yHandle } from '@typedcode/app-ui/dialog-a11y';

export interface SelfReviewResult {
  /** export を続行するか (false = キャンセル)。 */
  proceed: boolean;
  /** 振り返りノート。空文字なら記録しない。 */
  note: string;
}

/** ZIP に入るファイル */
export interface SelfReviewFile {
  tabId: string;
  /** 拡張子込みの名前 */
  filename: string;
  /** タブの列にあるか */
  open: boolean;
}

export class SelfReviewDialog {
  private overlay: HTMLElement | null = null;
  private a11y: DialogA11yHandle | null = null;

  /**
   * ダイアログを表示し、ユーザの選択を返す。
   */
  show(summary: ProcessSummary, files: readonly SelfReviewFile[]): Promise<SelfReviewResult> {
    return new Promise((resolve) => {
      this.close();

      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay';
      overlay.dataset.dialog = 'self-review';
      overlay.innerHTML = `
        <div class="modal-dialog modal-wide self-review-dialog">
          <div class="modal-header">
            <i class="codicon codicon-export" aria-hidden="true"></i>
            <h2>${t('selfReview.title')}</h2>
            <button type="button" class="icon-btn self-review-close" data-action="cancel" aria-label="${t('selfReview.cancel')}"><i class="codicon codicon-close" aria-hidden="true"></i></button>
          </div>
          <div class="modal-body">
          <p>${t('selfReview.lead')}</p>
          <div class="self-review-stats">
            ${this.stat(t('selfReview.duration'), formatDuration(summary.durationMs))}
            ${this.stat(t('selfReview.edits'), `+${summary.insertedChars.toLocaleString()} / -${summary.deletedChars.toLocaleString()}`)}
            ${this.stat(t('selfReview.runs'), this.runsLabel(summary))}
            ${this.stat(t('selfReview.pauses'), String(summary.pauseCount))}
          </div>
          <p class="self-review-files-label" id="self-review-files-label">${t('selfReview.files', { count: files.length })}</p>
          <ul class="self-review-files" aria-labelledby="self-review-files-label">${files.map(fileItem).join('')}</ul>
          <label class="self-review-note-label" for="self-review-note">${t('selfReview.noteLabel')}</label>
          <textarea id="self-review-note" class="text-input self-review-note" rows="4"
            placeholder="${t('selfReview.notePlaceholder')}"></textarea>
          <p class="modal-hint">${t('selfReview.noteHint')}</p>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary self-review-btn-cancel" data-action="cancel">${t('selfReview.cancel')}</button>
            <button type="button" class="btn btn-primary self-review-btn-proceed" data-action="proceed">${t('selfReview.proceed')}</button>
          </div>
        </div>
      `;

      const finish = (result: SelfReviewResult): void => {
        this.close();
        resolve(result);
      };

      const textarea = overlay.querySelector<HTMLTextAreaElement>('#self-review-note')!;
      overlay
        .querySelector('.self-review-btn-proceed')!
        .addEventListener('click', () => finish({ proceed: true, note: textarea.value.trim() }));
      overlay
        .querySelector('.self-review-btn-cancel')!
        .addEventListener('click', () => finish({ proceed: false, note: '' }));
      overlay
        .querySelector('.self-review-close')!
        .addEventListener('click', () => finish({ proceed: false, note: '' }));

      this.overlay = overlay;
      document.body.appendChild(overlay);
      this.a11y = attachDialogA11y(overlay.querySelector<HTMLElement>('.modal-dialog')!, {
        labelledBy: overlay.querySelector<HTMLElement>('.modal-header h2')!,
        initialFocus: textarea,
        closeOnEscape: false,
        onRequestClose: () => {},
      });
    });
  }

  private runsLabel(summary: ProcessSummary): string {
    if (!summary.hasRunResults) return String(summary.executionCount);
    return `${summary.executionCount} (✓${summary.runSuccessCount} ✗${summary.runFailureCount})`;
  }

  private stat(label: string, value: string): string {
    return `
      <div class="self-review-stat">
        <span class="self-review-stat-label">${label}</span>
        <span class="self-review-stat-value">${value}</span>
      </div>
    `;
  }

  private close(): void {
    this.a11y?.close();
    this.a11y = null;
    this.overlay?.remove();
    this.overlay = null;
  }
}

function fileItem({ tabId, filename, open }: SelfReviewFile): string {
  const closed = open ? '' : ` <span class="self-review-file-closed">${escapeHtml(t('selfReview.fileClosed'))}</span>`;
  return `<li data-tab-id="${escapeHtml(tabId)}" data-filename="${escapeHtml(filename)}" data-open="${open}">${escapeHtml(filename)}${closed}</li>`;
}

/** ms を「1h 23m」「4m 05s」「12s」形式へ。 */
function formatDuration(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}
