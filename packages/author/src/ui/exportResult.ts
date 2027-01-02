/**
 * 試験パッケージを書き出した後の画面 (`#author-result-overlay`)。監督コード・控え・試験を開くリンク (#1603)・packageHash を
 * 出す。監督コードなしの試験 (#1624) では、コードの代わりに置き場所の案内を出す。開いている間はフォーカスを中に閉じ込め、
 * 閉じると書き出すボタンへ戻す (`dialogA11y`)。監督コードは閉じたら DOM から消す。受験者が開けない試験 (#1664) では、先頭で知らせる
 */

import { attachDialogA11y } from '@typedcode/app-ui/dialog-a11y';
import { escapeHtml, isNoProctorCodeStartToken } from '@typedcode/shared';
import type { ExamKeyTrust } from '../authorityKeyTrust.js';
import type { ExamLinks, ExamLinkTarget } from '../examLinks.js';
import { type ExamResultSummary, formatProctorTokenForDisplay } from '../examPackageAuthoring.js';
import { t } from '../i18n/index.js';
import { buildProctorMemo } from '../proctorMemo.js';
import { el } from './dom.js';
import { downloadFile } from './download.js';

export function showExportResult(
  host: HTMLElement,
  result: ExamResultSummary,
  filename: string,
  links: ExamLinks,
  keyTrust: ExamKeyTrust
): void {
  const omitted = isNoProctorCodeStartToken(result.proctorToken);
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
        ${keyTrust === 'trusted' ? '' : keyNotice(keyTrust)}
        <p class="author-result-file"><i class="codicon codicon-package" aria-hidden="true"></i> ${escapeHtml(filename)}
          <button type="button" class="btn btn-secondary" id="author-redownload-btn"><i class="codicon codicon-desktop-download" aria-hidden="true"></i> ${escapeHtml(t('author.result.redownload'))}</button></p>
        <div class="author-token-box">
          <div class="author-token-label">${escapeHtml(t('author.result.proctorCodeLabel'))}</div>
          <div class="author-token-value">${escapeHtml(omitted ? t('author.token.omitted') : formatProctorTokenForDisplay(result.proctorToken))}</div>
          <div class="author-btn-row author-token-actions">
            ${omitted ? '' : `<button type="button" class="btn btn-primary" id="author-copy-token-btn"><i class="codicon codicon-copy" aria-hidden="true"></i> ${escapeHtml(t('author.copy'))}</button>`}
            <button type="button" class="btn btn-secondary" id="author-dl-memo-btn"><i class="codicon codicon-file-text" aria-hidden="true"></i> ${escapeHtml(t('author.result.downloadMemo'))}</button>
          </div>
        </div>
        <div class="author-note author-note-warn"><i class="codicon codicon-warning" aria-hidden="true"></i><span>${escapeHtml(t(omitted ? 'author.token.omittedNotice' : 'author.result.proctorWarning'))}</span></div>
        <dl class="author-meta">
          <dt>${escapeHtml(t('author.result.keyId'))}</dt><dd><code>${escapeHtml(result.manifest.keyId)}</code></dd>
          <dt>${escapeHtml(t('author.result.packageHash'))}</dt><dd><code class="author-hash">${escapeHtml(result.packageHash)}</code></dd>
        </dl>
      </div>
    </div>`;
  const on = (id: string, listener: () => void) => overlay.querySelector(`#${id}`)!.addEventListener('click', listener);
  if (!omitted) on('author-copy-token-btn', () => void navigator.clipboard?.writeText(result.proctorToken));
  on('author-dl-memo-btn', () =>
    downloadFile(
      `${result.manifest.examId || 'exam'}-${omitted ? 'record' : 'proctor-code'}.txt`,
      buildProctorMemo(result, filename, new Date()),
      'text/plain'
    )
  );
  on('author-redownload-btn', () =>
    downloadFile(filename, `${JSON.stringify(result.manifest, null, 2)}\n`, 'application/json')
  );
  overlay.querySelector('.author-meta')!.before(...linkSection(result.manifest.examId, links, omitted));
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

function keyNotice(keyTrust: Exclude<ExamKeyTrust, 'trusted'>): string {
  const text = t(keyTrust === 'unregistered' ? 'author.result.keyUnregistered' : 'author.result.keyRejected');
  return `<div class="author-note author-note-warn" data-key-trust="${keyTrust}"><i class="codicon codicon-warning" aria-hidden="true"></i><span>${escapeHtml(text)}</span></div>`;
}

const LINK_LABELS = {
  browser: 'author.result.copyLink',
  seb: 'author.result.copySebLink',
} as const satisfies Record<ExamLinkTarget, string>;

/** 試験を開くリンク (#1603)。長いので URL は画面に出さず、コピーだけを置く。リンクで開けない形式なら何も出さない */
function linkSection(examId: string, links: ExamLinks, omitted: boolean): HTMLElement[] {
  if (links.status === 'unsupported') return [];
  const section = el('section', 'author-link');
  section.dataset.linkState = links.status;
  const heading = el('h4', undefined, t('author.result.linkHeading'));
  heading.id = 'author-link-heading';
  section.setAttribute('aria-labelledby', heading.id);
  section.append(heading);
  if (links.status === 'too-long') {
    section.append(el('p', undefined, t('author.result.linkTooLong')));
    return [section];
  }
  const status = el('span', 'author-link-status');
  status.setAttribute('role', 'status');
  const buttons = (Object.keys(LINK_LABELS) as ExamLinkTarget[]).flatMap((target) => {
    const url = links.urls[target];
    if (url === undefined) return [];
    const button = el('button', 'btn btn-secondary');
    button.type = 'button';
    button.dataset.examLink = target;
    const icon = el('i', 'codicon codicon-link');
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon, ` ${t(LINK_LABELS[target])}`);
    button.addEventListener('click', async () => {
      const copied = await copyLink(url, t('author.result.linkText', { examId }));
      status.dataset.copied = copied ? target : 'failed';
      status.textContent = t(copied ? 'author.result.linkCopied' : 'author.result.linkCopyFailed');
    });
    return [button];
  });
  const row = el('div', 'author-btn-row author-btn-wrap');
  row.append(...buttons, status);
  section.append(
    el('p', undefined, t(omitted ? 'author.result.linkHintOmitted' : 'author.result.linkHint')),
    row,
    el('p', undefined, t('author.result.linkNote'))
  );
  return [section];
}

/**
 * リンクをコピーする。文章の欄 (Moodle の説明文など) に貼ると文字に付いたリンクに、URL の欄に貼ると URL になるように、
 * HTML と文字列の両方を入れる。新しいウィンドウで開かせるのは、SEB に戻るボタンが無く、提出のページへ戻れなくなるため
 */
async function copyLink(url: string, text: string): Promise<boolean> {
  const link = el('a', undefined, text);
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener';
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': link.outerHTML, 'text/plain': url })]);
    return true;
  } catch {
    return false;
  }
}
