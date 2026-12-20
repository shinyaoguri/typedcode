// @vitest-environment happy-dom
/**
 * プロセス要約のカードの、外部入力と「出所を確認できない内部ペースト」の分け方。数え方は shared の
 * `internalPasteOrigin.test.ts` が見る。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { summarizeProcess, type ProcessSummary } from '@typedcode/shared';
import { t } from '../../i18n/index.js';
import { ProcessSummaryCard } from '../ProcessSummaryCard.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

const content = () => document.getElementById('process-summary-content')!;
const render = (overrides: Partial<ProcessSummary>) =>
  new ProcessSummaryCard().render({ ...summarizeProcess([]), ...overrides });

function stats(): Record<string, string> {
  return Object.fromEntries(
    [...content().querySelectorAll('.process-stat')].map((stat) => [
      stat.querySelector('.process-stat-label')!.textContent,
      stat.querySelector('.process-stat-value')!.textContent,
    ])
  );
}

beforeEach(() => mountVerifyIndexHtml());

describe('ProcessSummaryCard', () => {
  it('counts internal pastes of unverified origin apart from external input', () => {
    render({ externalInputCount: 3, unverifiedInternalPasteCount: 1 });
    expect(stats()).toMatchObject({
      [t('process.externalInputs')]: '2',
      [t('process.unverifiedInternalPastes')]: '1',
    });
  });

  it('adds no count for unverified internal pastes when there is none', () => {
    render({ externalInputCount: 2, unverifiedInternalPasteCount: 0 });
    expect(stats()[t('process.externalInputs')]).toBe('2');
    expect(Object.keys(stats())).not.toContain(t('process.unverifiedInternalPastes'));
  });

  it('labels the moment of an unverified internal paste apart from that of an external input', () => {
    render({
      moments: [
        { kind: 'external-input', fromEventIndex: 1, timestamp: 100, unverifiedInternalPaste: true },
        { kind: 'external-input', fromEventIndex: 2, timestamp: 200 },
      ],
    });
    expect([...content().querySelectorAll('.process-moment-kind')].map((kind) => kind.textContent)).toEqual([
      t('process.kindUnverifiedInternalPaste'),
      t('process.kindExternalInput'),
    ]);
  });
});
