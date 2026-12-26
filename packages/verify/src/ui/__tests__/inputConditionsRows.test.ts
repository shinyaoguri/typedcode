// @vitest-environment happy-dom
/**
 * 試験束縛のカードの入力条件の照合 (`#exam-input-conditions`。#1324) の状態契約と文言。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { ExternalInputCheck, InputConditionsEvidence, TypingAssistCheck } from '@typedcode/shared';
import { getI18n, t } from '../../i18n/index.js';
import { renderInputConditions } from '../inputConditionsRows.js';

const NONE: ExternalInputCheck = { code: 'external-input-none', eventIndexes: [], unconfirmedInternalPastes: [] };
const NOT_SPECIFIED: TypingAssistCheck = { code: 'assist-not-specified', turnedOff: [], differences: [] };
const evaluated = (
  externalInput: Partial<ExternalInputCheck> = {},
  assist: Partial<TypingAssistCheck> = {}
): InputConditionsEvidence => ({
  status: 'evaluated',
  externalInput: { ...NONE, ...externalInput },
  assist: { ...NOT_SPECIFIED, ...assist },
});

let container: HTMLElement;
const dataOf = (id: string) => ({ ...container.querySelector<HTMLElement>(`#${id}`)!.dataset });

beforeEach(() => {
  getI18n().setLocale('ja');
  container = document.createElement('div');
});

describe('renderInputConditions', () => {
  it('puts the codes and the counts of shared on the rows, with the place of every record', () => {
    renderInputConditions(
      container,
      evaluated(
        { code: 'external-input-recorded', eventIndexes: [12, 30], unconfirmedInternalPastes: [41] },
        { code: 'assist-differs', turnedOff: ['completion'], differences: [{ eventIndex: 3, items: ['completion'] }] }
      )
    );

    expect({ ...container.dataset }).toEqual({ state: 'compared' });
    expect(dataOf('exam-external-input')).toEqual({ code: 'external-input-recorded', count: '2', unconfirmed: '1' });
    expect(dataOf('exam-assist')).toEqual({ code: 'assist-differs', turnedOff: 'completion', differences: '1' });
    expect(container.textContent).toContain('#12, #30');
    expect(container.textContent).toContain('#41');
    expect(container.textContent).toContain('#3 (');
  });

  it('lists only the first places of many records and tells how many are left', () => {
    const eventIndexes = Array.from({ length: 13 }, (_, i) => i + 1);
    renderInputConditions(container, evaluated({ code: 'external-input-recorded', eventIndexes }));

    expect(container.textContent).toContain(`#10, ${t('inputConditions.more', { count: '3' })}`);
    expect(container.textContent).not.toContain('#11');
  });

  it('says that the conditions were not compared when the binding is not verified', () => {
    renderInputConditions(container, { status: 'not-applicable', code: 'input-binding-not-verified' });

    expect({ ...container.dataset }).toEqual({ state: 'not-verified' });
    expect(container.textContent).toContain(t('inputConditions.notVerified'));
  });

  it.each<[string, InputConditionsEvidence | undefined]>([
    ['no exam package was given', { status: 'not-applicable', code: 'input-package-not-provided' }],
    ['the spec does not record them', { status: 'not-applicable', code: 'input-unsupported-spec' }],
    ['the proof was not verified', undefined],
  ])('hides the rows and drops the previous ones when %s', (_label, evidence) => {
    renderInputConditions(container, evaluated());
    expect(container.style.display).toBe('');
    renderInputConditions(container, evidence);

    expect([container.style.display, container.childElementCount, { ...container.dataset }]).toEqual(['none', 0, {}]);
  });

  it.each(['ja', 'en'] as const)('describes every result in %s without calling it misconduct', (locale) => {
    getI18n().setLocale(locale);
    const externalCodes = ['none', 'recorded', 'allowed', 'not-specified'].map(
      (code) => `external-input-${code}` as ExternalInputCheck['code']
    );
    const assistCodes = ['as-specified', 'differs', 'declaration-missing', 'allowed', 'not-specified'].map(
      (code) => `assist-${code}` as TypingAssistCheck['code']
    );
    const texts = assistCodes.flatMap((assist) =>
      externalCodes.map((code) => {
        renderInputConditions(container, evaluated({ code, unconfirmedInternalPastes: [1] }, { code: assist }));
        return container.textContent;
      })
    );

    expect(new Set(texts).size).toBe(externalCodes.length * assistCodes.length);
    for (const text of texts) {
      expect(text).not.toMatch(/不正|違反|カンニング|cheat|misconduct|violation|fraud/i);
      expect(text).not.toMatch(/inputConditions\.|operations\.|external-input-|assist-/);
    }
  });
});
