// @vitest-environment happy-dom
/**
 * 検証の進み具合の表示 (#1344)。段階の状態の正本は VerificationProgressView の欄で、画面はその写し。
 *
 * Worker が送る通知の並びを流し、検証の終わり方ごとに 4 つの段階の表示を固定する。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VerificationStepType } from '../../types.js';
import { t } from '../../i18n/index.js';
import { VerificationProgressView } from '../VerificationProgressView.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

interface ShownStep {
  /** 段階の行が見えるか */
  shown: boolean;
  status: string | undefined;
  text: string | null;
  /** 進捗バーの幅。バーを出していない・バーの無い段階 (complete) は null */
  bar: string | null;
}

function shownStep(step: VerificationStepType): ShownStep {
  const row = byId(`vp-step-${step}`);
  const progress = document.getElementById(`vp-progress-${step}`);
  const status = row.dataset.status;
  // アイコンと接続線は状態の写し。行の状態と食い違わないことを、読むたびに確かめる
  expect(row.querySelector('.vp-step-icon')?.className).toBe(`vp-step-icon ${status}`);
  expect(row.classList.contains('completed')).toBe(status === 'success');
  return {
    shown: row.style.display !== 'none',
    status,
    text: byId(`vp-status-${step}`).textContent,
    bar:
      !progress || progress.style.display === 'none'
        ? null
        : progress.querySelector<HTMLElement>('.vp-step-fill')!.style.width,
  };
}

function shownSteps(): Record<VerificationStepType, ShownStep> {
  return {
    metadata: shownStep('metadata'),
    chain: shownStep('chain'),
    sampling: shownStep('sampling'),
    complete: shownStep('complete'),
  };
}

const overall = () => byId('vp-overall-percent').textContent;
const done = { shown: true, status: 'success', text: t('progress.statusDone'), bar: '100%' };
const untouched = { shown: true, status: 'pending', text: '', bar: null };

let view: VerificationProgressView;

beforeEach(() => {
  vi.useFakeTimers();
  mountVerifyIndexHtml();
  view = new VerificationProgressView({ onCancel: () => {}, onRetry: () => {} });
});

afterEach(() => {
  view.stopTimer();
  vi.useRealTimers();
});

describe('steps shown at the end of a verification', () => {
  it('completes the sampling step and never shows the full-chain step when the proof has checkpoints', () => {
    view.start('main.c_proof.json');
    view.report({ phase: 'metadata', current: 1, total: 3 }, 10);
    view.report({ phase: 'segment', current: 50, total: 200, totalEvents: 1000 }, 40);
    expect(shownSteps()).toEqual({
      metadata: done,
      chain: { ...untouched, shown: false },
      sampling: { shown: true, status: 'running', text: t('progress.statusRunning'), bar: '25%' },
      complete: untouched,
    });
    expect(byId('vp-progress-sampling').querySelector('.vp-step-detail')?.textContent).toBe(
      t('progress.samplingDetailWithTotal', { current: '50', total: '200', totalEvents: '1,000' })
    );

    view.report({ phase: 'complete', current: 3, total: 3 }, 100);

    expect(shownSteps()).toEqual({
      metadata: done,
      chain: { ...untouched, shown: false },
      sampling: done,
      complete: { ...done, bar: null },
    });
    expect(overall()).toBe('100%');
  });

  it('completes the full-chain step and keeps sampling skipped when the proof falls back to checking every event', () => {
    const skipped = { shown: true, status: 'skipped', text: t('progress.statusNoCheckpoints'), bar: null };
    view.start('main.c_proof.json');
    view.report({ phase: 'metadata', current: 1, total: 3 }, 10);
    view.report({ phase: 'chain', current: 3, total: 4 }, 60);
    expect(shownSteps()).toEqual({
      metadata: done,
      chain: { shown: true, status: 'running', text: t('progress.statusFallback'), bar: '75%' },
      sampling: skipped,
      complete: untouched,
    });

    view.report({ phase: 'complete', current: 3, total: 3 }, 100);

    expect(shownSteps()).toEqual({
      metadata: done,
      chain: done,
      sampling: skipped,
      complete: { ...done, bar: null },
    });
  });

  it('puts every step back to not started and stops the clock when the verification is cancelled', () => {
    view.start('main.c_proof.json');
    view.report({ phase: 'chain', current: 3, total: 4 }, 60);
    vi.advanceTimersByTime(65_000);
    expect(byId('vp-overall-time').textContent).toBe('1:05');

    view.cancel('main.c_proof.json');
    vi.advanceTimersByTime(5_000);

    expect(shownSteps()).toEqual({
      metadata: untouched,
      chain: { ...untouched, shown: false },
      sampling: untouched,
      complete: untouched,
    });
    expect(overall()).toBe('0%');
    expect(byId('vp-overall-time').textContent).toBe('0:00');
    expect(byId('vp-title-text').textContent).toBe(t('progress.cancelled'));
  });

  it('marks the failed step, keeps the final step not started and shows the reason when the verification errors', () => {
    view.start('main.c_proof.json');
    view.report({ phase: 'chain', current: 3, total: 4 }, 60);

    view.fail('chain', 'worker crashed');

    expect(shownSteps()).toEqual({
      metadata: done,
      chain: { shown: true, status: 'error', text: t('progress.statusError'), bar: '75%' },
      sampling: { shown: true, status: 'skipped', text: t('progress.statusNoCheckpoints'), bar: null },
      complete: untouched,
    });
    expect(byId('vp-detail').style.display).toBe('block');
    expect(byId('vp-detail-text').textContent).toBe('worker crashed');
  });
});

describe('where the step state lives', () => {
  it('decides which checks ran from its own state even when the page shows the steps differently', () => {
    view.start('main.c_proof.json');
    view.report({ phase: 'chain', current: 3, total: 4 }, 60);
    // 見た目だけを変える (段階を畳む・属性を外す、のような変更)
    byId('vp-step-chain').style.display = 'none';
    delete byId('vp-step-sampling').dataset.status;

    view.report({ phase: 'complete', current: 3, total: 3 }, 100);

    expect(byId('vp-step-chain').dataset.status).toBe('success');
    expect(byId('vp-status-sampling').textContent).toBe(t('progress.statusNoCheckpoints'));
  });

  it('leaves nothing of the previous file behind when the next file starts', () => {
    view.start('first_proof.json');
    view.report({ phase: 'chain', current: 3, total: 4 }, 60);
    view.fail('chain', 'worker crashed');

    view.start('second_proof.json');
    expect(shownSteps()).toEqual({
      metadata: untouched,
      chain: { ...untouched, shown: false },
      sampling: untouched,
      complete: untouched,
    });
    expect(byId('vp-detail').style.display).toBe('none');
    expect(byId('vp-filename').textContent).toBe('second_proof.json');

    view.report({ phase: 'complete', current: 3, total: 3 }, 100);
    expect(shownStep('chain')).toEqual({ ...untouched, shown: false });
    expect(shownStep('sampling')).toEqual(done);
  });
});

describe('elements required from index.html', () => {
  const steps = ['metadata', 'chain', 'sampling', 'complete'];
  it.each([
    'result-loading',
    'vp-title-text',
    'vp-filename',
    'vp-overall-fill',
    'vp-overall-percent',
    'vp-overall-time',
    'vp-detail',
    'vp-detail-text',
    'vp-cancel-btn',
    'vp-retry-btn',
    ...steps.flatMap((step) => [`vp-step-${step}`, `vp-status-${step}`]),
    'vp-progress-metadata',
    'vp-progress-chain',
    'vp-progress-sampling',
  ])('throws an error naming #%s on creation when it is missing', (id) => {
    byId(id).removeAttribute('id');

    expect(() => new VerificationProgressView({ onCancel: () => {}, onRetry: () => {} })).toThrow(
      new RegExp(`#${id} is missing`)
    );
  });
});
