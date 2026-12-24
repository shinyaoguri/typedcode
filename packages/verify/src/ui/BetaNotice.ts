/**
 * beta のビルドであることを、画面の最上部の帯に出す (#1103)。検証 Web にはヘッダが無いので、`#app` の先頭に足す。
 *
 * 学生と採点者が beta の画面を安定版と取り違えないように、いつも見えていて、閉じるボタンは持たない。印そのものは editor と
 * `/author` の titlebar と同じ app-ui の `createBetaNotice` が作り、ここは beta かの判定と置き場所だけを持つ。
 *
 * 状態契約: `#app > [data-release-channel="beta"]` と、その中のリンクの `data-action="open-stable"`。beta でないビルドでは
 * 要素そのものが無い。
 */

import { createBetaNotice } from '@typedcode/app-ui/beta-notice';
import { getBuildInfo, isBetaVersion } from '@typedcode/shared';
import { t } from '../i18n/index.js';

/** beta のビルドなら、`#app` の先頭に帯を足して返す。beta でなければ何も足さずに null を返す。 */
export function renderBetaNotice(): HTMLElement | null {
  const { appVersion, stableAppUrl } = getBuildInfo();
  if (!isBetaVersion(appVersion)) return null;
  const notice = createBetaNotice({
    // titlebar の中ではなくページの先頭に単独で置くので、帯そのものを header (ランドマーク) にする
    tagName: 'header',
    badge: t('beta.badge'),
    message: t('beta.message'),
    stableLink: { href: stableAppUrl, label: t('beta.openStable') },
  });
  document.getElementById('app')?.prepend(notice);
  return notice;
}
