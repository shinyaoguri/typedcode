/**
 * About Dialog Component
 *
 * Shows version information and project details. 骨組みと閉じ方・フォーカスの扱い (#305) は app-ui の `aboutDialog.ts` が持ち、
 * ここは editor の項目と文言を渡す。
 *
 * 作者と GitHub へのリンクは別のページへ移るだけの項目なので `data-page-exit` を付け、SEB の中では CSS が隠す (#1054。
 * `app/pageExits.ts`)。コミットのリンクは値なので文字として残る。
 */

import {
  getBuildInfo,
  formatAppVersion,
  PROOF_FORMAT_VERSION,
  STORAGE_FORMAT_VERSION,
  GITHUB_URL,
  AUTHOR_GITHUB,
} from '@typedcode/shared';
import type { I18nInstance } from '@typedcode/shared';
import { formatAboutDate, openAboutDialog } from '@typedcode/app-ui/about-dialog';

export interface AboutDialogOptions {
  /** 閉じた後に戻すフォーカス先。About は設定メニューの項目から開くが、メニューは開くと同時に閉じるので、メニューを開いたボタンを渡す */
  returnFocusTo?: HTMLElement | null;
}

/** Show the about dialog */
export function showAboutDialog(i18n: I18nInstance, options: AboutDialogOptions = {}): void {
  const buildInfo = getBuildInfo();
  const locale = i18n.getLocale();
  const { gitCommit } = buildInfo;

  openAboutDialog(
    {
      appName: 'TypedCode',
      version: formatAppVersion(buildInfo.appVersion),
      author: { name: `@${AUTHOR_GITHUB}`, url: `https://github.com/${AUTHOR_GITHUB}` },
      rows: [
        { label: i18n.t('about.appVersion'), value: buildInfo.appVersion },
        { label: i18n.t('about.proofVersion'), value: PROOF_FORMAT_VERSION },
        { label: i18n.t('about.storageVersion'), value: String(STORAGE_FORMAT_VERSION) },
        { label: i18n.t('about.commit'), value: { text: gitCommit, href: `${GITHUB_URL}/commit/${gitCommit}` } },
        { label: i18n.t('about.lastUpdate'), value: formatAboutDate(buildInfo.gitCommitDate, locale) },
        { label: i18n.t('about.buildDate'), value: formatAboutDate(buildInfo.buildDate, locale) },
      ],
      repository: { label: i18n.t('about.viewOnGithub'), url: GITHUB_URL },
      closeLabel: i18n.t('common.close'),
    },
    { markPageExits: true, returnFocusTo: options.returnFocusTo }
  );
}
