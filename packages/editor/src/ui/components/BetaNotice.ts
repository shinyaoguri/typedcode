/**
 * beta のビルドであることを、画面の最上部の帯に出す (#1103)。どのモード・作業スペースでも同じものを出す (`main.ts` が 1 回呼ぶ)。
 *
 * 状態契約: `#app > [data-release-channel="beta"]`。beta でないビルドでは要素そのものが無い。
 */

import { createBetaNotice } from '@typedcode/app-ui/beta-notice';
import { getBuildInfo, isBetaVersion } from '@typedcode/shared';
import { t } from '../../i18n/index.js';

/**
 * beta のビルドなら、`#app` の先頭に帯を足して返す。beta でなければ何も足さずに null を返す。
 *
 * @param allowsPageExits 別のページへ移る導線を出してよいか (`core/mode.ts` の `allowsPageExits`)。Safe Exam Browser 用の入口
 *   (`/seb/…`) と SEB モード (#1054) には戻るボタンが無いので、安定版へのリンクを出さない
 */
export function renderBetaNotice(allowsPageExits: boolean): HTMLElement | null {
  const { appVersion, stableAppUrl } = getBuildInfo();
  if (!isBetaVersion(appVersion)) return null;
  const notice = createBetaNotice({
    // ページの先頭に単独で置くので、帯そのものを header (ランドマーク) にする (検証 Web と同じ)
    tagName: 'header',
    badge: t('beta.badge'),
    message: t('beta.message'),
    stableLink: allowsPageExits ? { href: stableAppUrl, label: t('beta.openStable') } : null,
  });
  document.getElementById('app')?.prepend(notice);
  return notice;
}
