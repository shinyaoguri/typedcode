/**
 * About Dialog for Verify App
 *
 * Shows version information and project details. 骨組みと閉じ方・フォーカスの扱い (#1340) は app-ui の `aboutDialog.ts` が持ち、ここは検証 Web の項目と
 * 文言を渡す。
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
import { formatAboutDate, openAboutDialog } from '@typedcode/app-ui/about-dialog';
import { THIRD_PARTY_LICENSES_URL } from '@typedcode/app-ui/third-party-licenses-path';
import { REGISTERED_SPECS } from '@typedcode/verifier';

export interface AboutDialogOptions {
  /** 閉じた後に戻すフォーカス先。開くメニューの項目は同時に消えるので、メニューを開いたボタンを渡す (#1340) */
  returnFocusTo?: HTMLElement | null;
}

/** Show the about dialog */
export function showAboutDialog(i18n: I18nInstance, options: AboutDialogOptions = {}): void {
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
        { label: i18n.t('about.proofVersion'), value: REGISTERED_SPECS },
        { label: i18n.t('about.storageVersion'), value: String(STORAGE_FORMAT_VERSION) },
        { label: i18n.t('about.commit'), value: { text: gitCommit, href: `${GITHUB_URL}/commit/${gitCommit}` } },
        { label: i18n.t('about.lastUpdate'), value: formatAboutDate(buildInfo.gitCommitDate, locale) },
        { label: i18n.t('about.buildDate'), value: formatAboutDate(buildInfo.buildDate, locale) },
      ],
      repository: { label: i18n.t('about.viewOnGithub'), url: GITHUB_URL },
      licenses: { label: i18n.t('about.licenses'), url: THIRD_PARTY_LICENSES_URL },
      closeLabel: i18n.t('common.close'),
    },
    { openClassName: 'visible', returnFocusTo: options.returnFocusTo }
  );
}
