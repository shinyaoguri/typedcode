/**
 * 試験パッケージを書き出した後の画面 (`#author-result-overlay`)。監督コード・控え・packageHash を出す。開いている間は
 * フォーカスを中に閉じ込め、閉じると書き出すボタンへ戻す (`dialogA11y`)。監督コードは閉じたら DOM から消す
 */

import { attachDialogA11y } from '@typedcode/app-ui/dialog-a11y';
import { escapeHtml } from '@typedcode/shared';
import { type ExamResultSummary, formatProctorTokenForDisplay } from '../examPackageAuthoring.js';
import { t } from '../i18n/index.js';
import { buildProctorMemo } from '../proctorMemo.js';
import { downloadFile } from './download.js';

export function showExportResult(host: HTMLElement, result: ExamResultSummary, filename: string): void {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.dataset.dialog = 'export-result';
  overlay.id = 'author-result-overlay';
  overlay.innerHTML = `
    <div class="modal-dialog modal-wide author-result">
      <div class="modal-header">
        <i class="codicon codicon-pass" aria-hidden="true"></i>
        <h3>${escapeHtml(t('author.result.title'))}</h3>
        <button type="button" class="icon-btn" id="author-result-close" title="${escapeHtml(t('common.close'))}" aria-label="${escapeHtml(t('common.close'))}"><i class="codicon codicon-close" aria-hidden="true"></i></button>
      </div>
      <div class="modal-body" id="author-result-body">
        <p class="author-result-file"><i class="codicon codicon-package" aria-hidden="true"></i> ${escapeHtml(filename)}
          <button type="button" class="btn btn-secondary" id="author-redownload-btn"><i class="codicon codicon-desktop-download" aria-hidden="true"></i> ${escapeHtml(t('author.result.redownload'))}</button></p>
        <div class="author-token-box">
          <div class="author-token-label">${escapeHtml(t('author.result.proctorCodeLabel'))}</div>
          <div class="author-token-value">${escapeHtml(formatProctorTokenForDisplay(result.proctorToken))}</div>
          <div class="author-btn-row author-token-actions">
            <button type="button" class="btn btn-primary" id="author-copy-token-btn"><i class="codicon codicon-copy" aria-hidden="true"></i> ${escapeHtml(t('author.copy'))}</button>
            <button type="button" class="btn btn-secondary" id="author-dl-memo-btn"><i class="codicon codicon-file-text" aria-hidden="true"></i> ${escapeHtml(t('author.result.downloadMemo'))}</button>
          </div>
        </div>
        <div class="author-note author-note-warn"><i class="codicon codicon-warning" aria-hidden="true"></i><span>${escapeHtml(t('author.result.proctorWarning'))}</span></div>
        <dl class="author-meta">
          <dt>${escapeHtml(t('author.result.keyId'))}</dt><dd><code>${escapeHtml(result.manifest.keyId)}</code></dd>
          <dt>${escapeHtml(t('author.result.packageHash'))}</dt><dd><code class="author-hash">${escapeHtml(result.packageHash)}</code></dd>
        </dl>
      </div>
    </div>`;
  const on = (id: string, listener: () => void) => overlay.querySelector(`#${id}`)!.addEventListener('click', listener);
  on('author-copy-token-btn', () => void navigator.clipboard?.writeText(result.proctorToken));
  on('author-dl-memo-btn', () =>
    downloadFile(
      `${result.manifest.examId || 'exam'}-proctor-code.txt`,
      buildProctorMemo(result, filename, new Date()),
      'text/plain'
    )
  );
  on('author-redownload-btn', () =>
    downloadFile(filename, `${JSON.stringify(result.manifest, null, 2)}\n`, 'application/json')
  );
  host.append(overlay);

  const close = (): void => {
    a11y.close();
    overlay.remove();
  };
  const a11y = attachDialogA11y(overlay.querySelector<HTMLElement>('.author-result')!, {
    labelledBy: overlay.querySelector('h3')!,
    onRequestClose: close,
  });
  on('author-result-close', close);
}
