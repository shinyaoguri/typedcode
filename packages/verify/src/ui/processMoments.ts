/**
 * プロセス要約の節目 (shared の `ProcessKeyMoment`) の名前と値の文。値は数え直さず、shared が出したものをそのまま書く。
 */

import type { ProcessKeyMoment } from '@typedcode/shared';
import { t } from '../i18n/index.js';
import { formatDuration } from './formatDuration.js';

const KIND_KEY: Record<ProcessKeyMoment['kind'], string> = {
  'first-run': 'process.kindFirstRun',
  'first-failed-run': 'process.kindFirstFailedRun',
  'first-success-after-failure': 'process.kindFirstSuccessAfterFailure',
  'longest-pause': 'process.kindLongestPause',
  'largest-deletion': 'process.kindLargestDeletion',
  'largest-insertion': 'process.kindLargestInsertion',
  'focus-return-burst': 'process.kindFocusBurst',
  'external-input': 'process.kindExternalInput',
};

/** 節目の名前。出所を確認できない内部ペーストは、外部入力と別の言葉にする */
export function momentKindLabel(moment: ProcessKeyMoment): string {
  return t(moment.unverifiedInternalPaste ? 'process.kindUnverifiedInternalPaste' : KIND_KEY[moment.kind]);
}

/** 節目の値 (停止の長さか文字数)。値の無い節目では空 */
export function momentValueLabel(moment: ProcessKeyMoment): string {
  if (moment.value === undefined) return '';
  if (moment.kind === 'longest-pause') return formatDuration(moment.value);
  return `${moment.value.toLocaleString()} ${t('process.chars')}`;
}
