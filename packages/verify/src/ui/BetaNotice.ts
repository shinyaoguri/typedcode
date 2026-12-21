/**
 * beta のビルドであることを、画面の最上部の帯に出す (#1103)。検証 Web にはヘッダが無いので、`#app` の先頭に足す。
 *
 * 学生と採点者が beta の画面を安定版と取り違えないように、いつも見えていて、閉じるボタンは持たない。editor と `/author` は
 * 同じ形のものを titlebar に出す (`packages/app-ui/src/betaNotice.ts`。検証 Web は app-ui に依存しないので自分で持つ)。
 *
 * 状態契約: `#app > [data-release-channel="beta"]` と、その中のリンクの `data-action="open-stable"`。beta でないビルドでは
 * 要素そのものが無い。
 */

import { escapeHtml, getBuildInfo, isBetaVersion } from '@typedcode/shared';
import { t } from '../i18n/index.js';

/** beta のビルドなら、`#app` の先頭に帯を足して返す。beta でなければ何も足さずに null を返す。 */
export function renderBetaNotice(): HTMLElement | null {
  const { appVersion, stableAppUrl } = getBuildInfo();
  if (!isBetaVersion(appVersion)) return null;
  const notice = document.createElement('header');
  notice.className = 'beta-notice';
  notice.dataset.releaseChannel = 'beta';
  // リンクは新しいタブで開く: 読み込んだファイルと検証結果のある画面から離れさせない
  notice.innerHTML = `
    <strong class="beta-notice-badge">${escapeHtml(t('beta.badge'))}</strong>
    <span class="beta-notice-message">${escapeHtml(t('beta.message'))}</span>
    <a class="beta-notice-link" data-action="open-stable" href="${escapeHtml(stableAppUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t('beta.openStable'))}</a>`;
  document.getElementById('app')?.prepend(notice);
  return notice;
}
