/**
 * 教材を渡せないので実行しなかったときの通知の文 (ADR-0715 / #1257)。理由 (読めない / 中身が配布時と違う) と、
 * 配布ファイルを読み込み直すことを示す。名前は配布物の文字列なので、見えない文字を符号に直して出す
 */

import { t } from '../i18n/index.js';
import { visibleFileName } from '../ui/components/RunFilesDialog.js';
import type { ClassMaterialUnavailable } from './ClassRunFiles.js';

export function classMaterialsUnavailableMessage(issues: readonly ClassMaterialUnavailable[]): string {
  const [first] = issues;
  if (!first) throw new Error('No unavailable class material to report');
  const reason = t(`notifications.classMaterialsUnavailable.${first.reason}`, { name: visibleFileName(first.path) });
  const others =
    issues.length > 1 ? t('notifications.classMaterialsUnavailable.others', { count: issues.length - 1 }) : '';
  return `${reason}${others}${t('notifications.classMaterialsUnavailable.reload')}`;
}
