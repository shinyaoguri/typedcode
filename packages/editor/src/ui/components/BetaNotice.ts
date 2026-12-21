/**
 * beta のビルドであることを titlebar に出す (#1103)。どのモード・作業スペースでも同じものを出す (`main.ts` が 1 回呼ぶ)。
 *
 * 状態契約: `.titlebar [data-release-channel="beta"]`。beta でないビルドでは要素そのものが無い。
 */

import { createBetaNotice } from '@typedcode/app-ui/beta-notice';
import { getBuildInfo, isBetaVersion } from '@typedcode/shared';
import type { EntryPrefix } from '../../core/entryPrefix.js';
import { t } from '../../i18n/index.js';

/**
 * beta のビルドなら、titlebar の左端 (ロゴとモード表示) の次に印を足して返す。beta でなければ何も足さずに null を返す。
 *
 * @param entryPrefix いまの URL の接頭辞。Safe Exam Browser 用の入口 (`/seb/…`) の中には戻るボタンが無いので、安定版への
 *   リンクを出さない
 */
export function renderBetaNotice(entryPrefix: EntryPrefix): HTMLElement | null {
  const { appVersion, stableAppUrl } = getBuildInfo();
  if (!isBetaVersion(appVersion)) return null;
  const notice = createBetaNotice({
    badge: t('beta.badge'),
    message: t('beta.message'),
    stableLink: entryPrefix === '' ? { href: stableAppUrl, label: t('beta.openStable') } : null,
  });
  document.querySelector('.titlebar-left')?.after(notice);
  return notice;
}
