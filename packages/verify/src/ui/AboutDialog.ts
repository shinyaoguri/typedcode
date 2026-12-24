/**
 * About Dialog for Verify App
 *
 * Shows version information and project details. 骨組みと閉じ方は app-ui の `aboutDialog.ts` が持ち、ここは検証 Web の項目と
 * 文言を渡す。
 */

import {
  getBuildInfo,
  formatAppVersion,
  PROOF_FORMAT_VERSION,
  STORAGE_FORMAT_VERSION,
  GITHUB_URL,
  AUTHOR_GITHUB,
  type I18nInstance,
} from '@typedcode/shared';
import { formatAboutDate, openAboutDialog } from '@typedcode/app-ui/about-dialog';

/** Show the about dialog */
export function showAboutDialog(i18n: I18nInstance): void {
  const buildInfo = getBuildInfo();
  const locale = i18n.getLocale();
  const { gitCommit } = buildInfo;

  openAboutDialog(
    {
      appName: 'TypedCode Verify',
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
    { openClassName: 'visible', manageFocus: false }
  );
}
