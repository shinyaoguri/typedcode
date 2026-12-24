/**
 * About Dialog for Verify App
 *
 * Shows version information and project details.
 *
 * 「証明フォーマット」は、検証できる仕様 (verifier の `REGISTERED_SPECS`) をすべて 1 行ずつ出す (#1336)。
 */

import {
  getBuildInfo,
  formatAppVersion,
  STORAGE_FORMAT_VERSION,
  GITHUB_URL,
  AUTHOR_GITHUB,
  type I18nInstance,
} from '@typedcode/shared';
import { REGISTERED_SPECS } from '@typedcode/verifier';

/**
 * Format ISO date string to locale date string
 */
function formatDate(isoDate: string, locale: string): string {
  if (!isoDate) return '-';
  try {
    const date = new Date(isoDate);
    return date.toLocaleDateString(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return isoDate;
  }
}

/**
 * Show the about dialog
 */
export function showAboutDialog(i18n: I18nInstance): void {
  const buildInfo = getBuildInfo();
  const locale = i18n.getLocale();

  // Create overlay
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay visible';

  // Create dialog
  const dialog = document.createElement('div');
  dialog.className = 'modal-dialog modal-about';

  dialog.innerHTML = `
    <button class="modal-close-btn" aria-label="${i18n.t('common.close')}">
      <i class="fas fa-times"></i>
    </button>
    <div class="about-dialog-content">
      <div class="about-header">
        <img src="/icon-192.png" alt="TypedCode Verify" class="about-logo">
        <div class="about-title-section">
          <h2 class="about-app-name">TypedCode Verify</h2>
          <p class="about-version">${formatAppVersion(buildInfo.appVersion)}</p>
        </div>
      </div>

      <div class="about-author">
        <a href="https://github.com/${AUTHOR_GITHUB}" target="_blank" rel="noopener noreferrer">
          <i class="fab fa-github"></i> @${AUTHOR_GITHUB}
        </a>
      </div>

      <div class="about-info-grid">
        <div class="about-info-row">
          <span class="about-info-label">${i18n.t('about.appVersion')}</span>
          <span class="about-info-value">${buildInfo.appVersion}</span>
        </div>
        <div class="about-info-row">
          <span class="about-info-label">${i18n.t('about.proofVersion')}</span>
          <span class="about-info-value">${REGISTERED_SPECS.join('<br>')}</span>
        </div>
        <div class="about-info-row">
          <span class="about-info-label">${i18n.t('about.storageVersion')}</span>
          <span class="about-info-value">${STORAGE_FORMAT_VERSION}</span>
        </div>
        <div class="about-info-row">
          <span class="about-info-label">${i18n.t('about.commit')}</span>
          <span class="about-info-value">
            <a href="${GITHUB_URL}/commit/${buildInfo.gitCommit}" target="_blank" rel="noopener noreferrer">
              ${buildInfo.gitCommit}
            </a>
          </span>
        </div>
        <div class="about-info-row">
          <span class="about-info-label">${i18n.t('about.lastUpdate')}</span>
          <span class="about-info-value">${formatDate(buildInfo.gitCommitDate, locale)}</span>
        </div>
        <div class="about-info-row">
          <span class="about-info-label">${i18n.t('about.buildDate')}</span>
          <span class="about-info-value">${formatDate(buildInfo.buildDate, locale)}</span>
        </div>
      </div>

      <div class="about-links">
        <a href="${GITHUB_URL}" target="_blank" rel="noopener noreferrer" class="about-github-link">
          <i class="fab fa-github"></i> ${i18n.t('about.viewOnGithub')}
        </a>
      </div>
    </div>
  `;

  overlay.appendChild(dialog);
  document.body.appendChild(overlay);

  // Close handlers
  // Escape 用のリスナーは document に付くので、閉じる経路 (Escape / 閉じるボタン / overlay クリック)
  // に関わらず closeModal で必ず外す。冪等にして、二重に呼ばれても安全にする。
  let closed = false;
  const closeModal = (): void => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', handleEscape);
    overlay.classList.remove('visible');
    setTimeout(() => overlay.remove(), 200);
  };

  // Escape key to close
  const handleEscape = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      closeModal();
    }
  };
  document.addEventListener('keydown', handleEscape);

  // Close button
  const closeBtn = dialog.querySelector('.modal-close-btn');
  if (closeBtn) {
    closeBtn.addEventListener('click', closeModal);
  }

  // Click outside to close
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) {
      closeModal();
    }
  });
}
