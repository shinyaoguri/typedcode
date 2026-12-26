import type { InputConditions } from '../../core/inputConditions.js';
import { externalTextCondition, typingAssistOf } from '../../core/inputConditions.js';
import { assistItemsTurnedOff } from '../../editor/typingAssist.js';
import { t } from '../../i18n/index.js';

/**
 * 出題者が指定した入力条件を、1 行ずつ `list` に出す (#1322・#1323 / ADR-1017 の決定 3)。監督コードを入れる前の画面と、
 * 試験中の問題パネルが使う。指定が無ければ何も出さない。
 */
export function showInputConditions(list: HTMLElement, conditions: InputConditions): void {
  const lines: { condition: string; value: string; text: string }[] = [];

  const externalText = externalTextCondition(conditions);
  if (externalText === 'deny' || externalText === 'allow') {
    const key = externalText === 'deny' ? 'externalTextDenied' : 'externalTextAllowed';
    lines.push({ condition: 'external-text', value: externalText, text: t(`exam.inputConditions.${key}`) });
  }

  const assistOff = assistItemsTurnedOff(typingAssistOf(conditions));
  if (assistOff.length > 0) {
    const items = assistOff
      .map((item) => t(`exam.inputConditions.assist.${item}`))
      .join(t('exam.inputConditions.assist.separator'));
    lines.push({
      condition: 'assist-off',
      value: assistOff.join(' '),
      text: t('exam.inputConditions.assistOff', { items }),
    });
  }

  list.hidden = lines.length === 0;
  list.replaceChildren(
    ...lines.map(({ condition, value, text }) => {
      const item = document.createElement('li');
      item.dataset.condition = condition;
      item.dataset.value = value;
      item.textContent = text;
      return item;
    })
  );
}
