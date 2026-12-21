/**
 * beta のビルドであることを作問画面の titlebar に出す (#1103)。
 *
 * 状態契約: `.titlebar [data-release-channel="beta"]`。beta でないビルドでは要素そのものが無い。
 */

import { createBetaNotice } from '@typedcode/app-ui/beta-notice';
import { getBuildInfo, isBetaVersion } from '@typedcode/shared';
import { t } from '../i18n/index.js';

/** beta のビルドなら、`root` の titlebar に印を足して返す。beta でなければ何も足さずに null を返す。 */
export function renderBetaNotice(root: ParentNode): HTMLElement | null {
  const { appVersion, stableAppUrl } = getBuildInfo();
  if (!isBetaVersion(appVersion)) return null;
  const notice = createBetaNotice({
    badge: t('beta.badge'),
    message: t('beta.message'),
    stableLink: { href: stableAppUrl, label: t('beta.openStable') },
  });
  root.querySelector('.titlebar-left')?.after(notice);
  return notice;
}
