/**
 * 入力条件 (外からの貼り付けと入力の補助) の照合の行 (#1315・#1324)。
 *
 * 補助の行は、授業の配布物との照合のカード (`ClassMaterialsCard`) と試験束縛のカード (`ResultPanel`) が同じものを出す。値は
 * shared の照合の結果だけで、ここでは決めない。参考の表示で、総合判定には効かない。状態契約は `docs/state-contract.md`。
 */

import {
  escapeHtml,
  type ExternalInputCheck,
  type InputConditionsEvidence,
  type TypingAssistCheck,
  type TypingAssistItem,
} from '@typedcode/shared';
import { t } from '../i18n/index.js';

/** 位置を並べる件数。貼り付けの数もタブへ戻った数も、いくらでも多くなる */
const MAX_POSITIONS = 10;

const ASSIST_WARNINGS: ReadonlySet<TypingAssistCheck['code']> = new Set([
  'assist-differs',
  'assist-declaration-missing',
]);

/** 知らせることがある照合の結果か (指定と違う・確かめられない) */
export const needsAttention = (check: TypingAssistCheck | undefined): boolean =>
  check !== undefined && ASSIST_WARNINGS.has(check.code);

export function resultRow(label: string, value: string, tone: '' | 'warning' = ''): string {
  return `
    <div class="result-row">
      <span class="result-row-label">${escapeHtml(label)}</span>
      <span class="result-row-value${tone === 'warning' ? ' text-warning' : ''}">${escapeHtml(value)}</span>
    </div>`;
}

/** 先頭だけを並べ、残りは件数にする */
export function listed(positions: readonly string[]): string {
  const shown = positions.slice(0, MAX_POSITIONS);
  const rest = positions.length - shown.length;
  if (rest > 0) shown.push(t('inputConditions.more', { count: rest.toLocaleString() }));
  return shown.join(', ');
}

const itemNames = (items: readonly TypingAssistItem[]): string =>
  items.map((item) => t(`operations.assistItems.${item}`)).join(' / ');

/** 補助の指定と記録の照合。食い違いは事実だけを書く */
export function assistRows(check: TypingAssistCheck, id: string): string {
  const { code, turnedOff, differences } = check;
  const positions = differences.map(({ eventIndex, items }) => `#${eventIndex} (${itemNames(items)})`);
  return `
    <div id="${id}" data-code="${code}" data-turned-off="${turnedOff.join(' ')}" data-differences="${differences.length}">
      ${resultRow(t('operations.typingAssist'), t(`inputConditions.assistCodes.${code}`), needsAttention(check) ? 'warning' : '')}
      ${turnedOff.length > 0 ? resultRow(t('inputConditions.assistTurnedOff'), itemNames(turnedOff)) : ''}
      ${positions.length > 0 ? resultRow(t('inputConditions.assistDifferences'), listed(positions)) : ''}
    </div>`;
}

function externalInputRows({ code, eventIndexes, unconfirmedInternalPastes }: ExternalInputCheck): string {
  const recorded = code === 'external-input-recorded';
  const value = t(`inputConditions.externalCodes.${code}`, { count: eventIndexes.length.toLocaleString() });
  const positions = (indexes: readonly number[]): string => listed(indexes.map((index) => `#${index}`));
  return `
    <div id="exam-external-input" data-code="${code}" data-count="${eventIndexes.length}" data-unconfirmed="${unconfirmedInternalPastes.length}">
      ${resultRow(t('inputConditions.externalInput'), value, recorded ? 'warning' : '')}
      ${recorded ? resultRow(t('inputConditions.externalPositions'), positions(eventIndexes)) : ''}
      ${unconfirmedInternalPastes.length > 0 ? resultRow(t('inputConditions.unconfirmedPastes'), positions(unconfirmedInternalPastes)) : ''}
    </div>`;
}

/**
 * 試験束縛のカードに、出題者の指定した入力条件との照合を出す (#1324 / ADR-1017 決定 5)。照合したときと、渡されたパッケージへの束縛を
 * 確かめられないときだけ出し、それ以外 (パッケージを渡していない・記録しない仕様) では隠して属性も外す。
 */
export function renderInputConditions(container: HTMLElement, evidence: InputConditionsEvidence | undefined): void {
  const notVerified = evidence?.status === 'not-applicable' && evidence.code === 'input-binding-not-verified';
  container.style.display = 'none';
  container.replaceChildren();
  delete container.dataset.state;
  if (evidence?.status === 'evaluated') {
    container.dataset.state = 'compared';
    container.innerHTML = externalInputRows(evidence.externalInput) + assistRows(evidence.assist, 'exam-assist');
  } else if (notVerified) {
    container.dataset.state = 'not-verified';
    container.innerHTML = resultRow(t('inputConditions.title'), t('inputConditions.notVerified'), 'warning');
  } else {
    return;
  }
  container.style.display = '';
}
