/**
 * beta のビルドであることを、タイトルバーのすぐ下の帯に出す (#1103)。
 *
 * 学生と採点者が beta の画面を安定版と取り違えないように、いつも見えていて、閉じるボタンは持たない。帯そのものは editor と
 * `/author` と同じ app-ui の `addBetaNotice` が作り、ここは beta かの判定だけを持つ。
 *
 * 状態契約: `.titlebar + [data-release-channel="beta"]` と、その中のリンクの `data-action="open-stable"`。beta でないビルドでは
 * 要素そのものが無い。
 */

import { addBetaNotice } from '@typedcode/app-ui/beta-notice';
import { getBuildInfo, isBetaVersion } from '@typedcode/shared';
import { t } from '../i18n/index.js';

/** beta のビルドなら、帯を足して返す。beta でなければ何も足さずに null を返す。 */
export function renderBetaNotice(): HTMLElement | null {
  const { appVersion, stableAppUrl } = getBuildInfo();
  if (!isBetaVersion(appVersion)) return null;
  return addBetaNotice(document, {
    badge: t('beta.badge'),
    message: t('beta.message'),
    stableLink: { href: stableAppUrl, label: t('beta.openStable') },
  });
}
