// @vitest-environment happy-dom
/**
 * ステータスバーの検証サマリ (#282)。集約の数値は `#queue-status` の data-proof-* にも出る
 * (状態契約。verify/AGENTS.md)。判定が無いとき (検証中・Ready・エラー表示) は属性を外す。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StatusBarUI } from '../StatusBarUI.js';
import { mountVerifyIndexHtml } from './verifyDom.js';
import { t } from '../../i18n/index.js';

function queueStatus(): HTMLElement {
  return document.getElementById('queue-status')!;
}

function proofAttrs() {
  const { proofTotal, proofPassed, proofFailed, proofCancelled } = queueStatus().dataset;
  return { total: proofTotal, passed: proofPassed, failed: proofFailed, cancelled: proofCancelled };
}

beforeEach(() => {
  mountVerifyIndexHtml();
});

describe('StatusBarUI.setSummary', () => {
  it('shows how many proofs were checked, the failed count and the data-proof-* attributes', () => {
    const bar = new StatusBarUI();

    bar.setSummary({ passed: 2, total: 3, failed: 1, cancelled: 0 });

    expect(proofAttrs()).toEqual({ total: '3', passed: '2', failed: '1', cancelled: '0' });
    expect(queueStatus().textContent).toContain(t('statusBar.summary', { checked: 3 }));
    expect(queueStatus().querySelector('.status-summary-failed')).not.toBeNull();
    expect(queueStatus().classList.contains('has-failure')).toBe(true);
  });

  it('shows neither a failure marker nor a success mark for a single passing proof', () => {
    const bar = new StatusBarUI();

    bar.setSummary({ passed: 1, total: 1, failed: 0, cancelled: 0 });

    expect(proofAttrs()).toEqual({ total: '1', passed: '1', failed: '0', cancelled: '0' });
    expect(queueStatus().querySelector('.status-summary-failed')).toBeNull();
    expect(queueStatus().querySelector('.fa-check-circle')).toBeNull();
    expect(queueStatus().classList.contains('has-failure')).toBe(false);
  });

  it('counts cancelled proofs apart from failures in data-proof-cancelled and the text, without the failure look', () => {
    const bar = new StatusBarUI();

    bar.setSummary({ passed: 2, total: 3, failed: 0, cancelled: 1 });

    expect(proofAttrs()).toEqual({ total: '3', passed: '2', failed: '0', cancelled: '1' });
    expect(queueStatus().querySelector('.status-summary-cancelled')).not.toBeNull();
    // 止めた 1 件は「確認した」に数えない
    expect(queueStatus().textContent).toContain(t('statusBar.summary', { checked: 2 }));
    expect(queueStatus().classList.contains('has-failure')).toBe(false);
  });

  it.each([
    ['setReady', (bar: StatusBarUI) => bar.setReady()],
    ['setVerifying', (bar: StatusBarUI) => bar.setVerifying(1, 3)],
    ['setError', (bar: StatusBarUI) => bar.setError('boom')],
    ['setMessage', (bar: StatusBarUI) => bar.setMessage('hello')],
  ])('drops the data-proof-* attributes and the failure look once %s replaces the summary', (_name, replace) => {
    const bar = new StatusBarUI();
    bar.setSummary({ passed: 0, total: 2, failed: 1, cancelled: 1 });

    replace(bar);

    expect(proofAttrs()).toEqual({ total: undefined, passed: undefined, failed: undefined, cancelled: undefined });
    expect(queueStatus().classList.contains('has-failure')).toBe(false);
    expect(queueStatus().classList.contains('clickable')).toBe(false);
  });
});

describe('StatusBarUI failed-summary click', () => {
  it('invokes the handler only while the summary contains a failure', () => {
    const bar = new StatusBarUI();
    const onClick = vi.fn();
    bar.setOnFailedClick(onClick);

    bar.setSummary({ passed: 1, total: 1, failed: 0, cancelled: 0 });
    queueStatus().click();
    expect(onClick).not.toHaveBeenCalled();

    bar.setSummary({ passed: 1, total: 2, failed: 1, cancelled: 0 });
    queueStatus().click();
    expect(onClick).toHaveBeenCalledTimes(1);

    bar.setReady();
    queueStatus().click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
