/**
 * 授業の配布物との照合のカードに出す、SEB (Safe Exam Browser) の記録と Config Key の照合の行 (#1639)。
 *
 * 値は shared の `withClassSebEvidence` の結果だけで、ここでは決めない。参考の表示で、総合判定には効かない。
 *
 * - 「合わない」「外で開いた」「記録が無い」「照合の対象外」を別の言葉で出す。対象外は知らせることではないので、警告の色にしない
 * - 一致でも緑にしない (Config Key は .seb から計算できるので、SEB で受けた証明ではない。試験の行 = #1053 と同じ)
 * - SEB を指定していない配布物では、何も出さない (SEB を使わない授業の教員に関係の無い行を見せない)
 */

import { escapeHtml, type ClassSebEvidence } from '@typedcode/shared';
import { t } from '../i18n/index.js';
import { listed, resultRow } from './inputConditionsRows.js';

/** 知らせることがある照合の結果か (照合したうえで、一致しなかった) */
export const sebNeedsAttention = (seb: ClassSebEvidence | undefined): boolean =>
  seb?.status === 'evaluated' && seb.code !== 'seb-match';

const positions = (key: 'mismatched' | 'absent' | 'untrusted', indexes: readonly number[]): string =>
  indexes.length > 0 ? resultRow(t(`classMaterials.seb.${key}`), listed(indexes.map((index) => `#${index}`))) : '';

export function classSebRows(seb: ClassSebEvidence): string {
  if (seb.code === 'seb-not-specified') return '';
  const attention = sebNeedsAttention(seb);
  const value = t(`classMaterials.seb.codes.${seb.code}`);
  const row = resultRow(t('classMaterials.seb.title'), value, attention ? 'warning' : '');
  if (seb.status !== 'evaluated') return `<div id="class-materials-seb" data-code="${seb.code}">${row}</div>`;
  const { matchedEventIndexes, mismatchedEventIndexes, absentEventIndexes, untrustedEnvironmentEventIndexes } = seb;
  return `
    <div id="class-materials-seb" data-code="${seb.code}" data-matched="${matchedEventIndexes.length}" data-mismatched="${mismatchedEventIndexes.length}" data-absent="${absentEventIndexes.length}" data-untrusted="${untrustedEnvironmentEventIndexes.length}">
      ${row}
      ${positions('mismatched', mismatchedEventIndexes)}
      ${positions('absent', absentEventIndexes)}
      ${positions('untrusted', untrustedEnvironmentEventIndexes)}
      <p class="class-materials-note">${escapeHtml(t(`classMaterials.seb.${attention ? 'attentionNote' : 'matchNote'}`))}</p>
    </div>`;
}
