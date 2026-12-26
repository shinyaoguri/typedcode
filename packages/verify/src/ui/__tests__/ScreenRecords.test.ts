// @vitest-environment happy-dom
/**
 * 「画面の記録」の画像の一覧 (#1442)。確かめられなかった画像を、確かめた画像と同じに見せない。画像の URL の解放は
 * `screenshotsPerTab.test.ts` が見る。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../../i18n/index.js';
import type { VerifyScreenshot } from '../../types.js';
import { ScreenRecords, screenRecordState } from '../ScreenRecords.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

const shot = (overrides: Partial<VerifyScreenshot> = {}): VerifyScreenshot =>
  ({
    id: 'ss-0',
    timestamp: 65_000,
    captureType: 'periodic',
    verified: true,
    missing: false,
    tampered: false,
    ...overrides,
  }) as VerifyScreenshot;

const records = () => document.getElementById('screen-records')!;
const items = () => [...records().querySelectorAll<HTMLElement>('.screen-record')];

beforeEach(() => mountVerifyIndexHtml());

describe('ScreenRecords', () => {
  it.each([
    ['verified', {}],
    ['missing', { verified: false, missing: true }],
    ['mismatch', { verified: false, tampered: true }],
    ['unverified', { verified: false }],
  ] as const)('says in words that an image is %s', (state, flags) => {
    new ScreenRecords().render([shot(flags)]);

    expect(items()[0]!.dataset.state).toBe(state);
    expect(items()[0]!.querySelector('.screen-record-state')!.textContent).toBe(t(`screens.${state}`));
  });

  it('never calls an image verified that is missing or does not match, whatever else is set', () => {
    expect(screenRecordState(shot({ verified: true, missing: true }))).toBe('missing');
    expect(screenRecordState(shot({ verified: true, tampered: true }))).toBe('mismatch');
  });

  it('calls no image verified or mismatching when the proof it is compared with was not evaluated', () => {
    new ScreenRecords().render([shot(), shot({ verified: false, tampered: true }), shot({ missing: true })], false);

    expect(items().map((item) => item.dataset.state)).toEqual(['unverified', 'unverified', 'missing']);
  });

  it('shows the time of each image and hands over the selected one', () => {
    const view = new ScreenRecords();
    view.onSelect = vi.fn();
    const second = shot({ id: 'ss-1', timestamp: 125_000 });
    view.render([shot(), second]);

    expect(items().map((item) => item.querySelector('.screen-record-time')!.textContent)).toEqual(['1:05', '2:05']);
    items()[1]!.click();
    expect(view.onSelect).toHaveBeenCalledExactlyOnceWith(second);
  });

  it.each([[undefined], [[]]])('leaves no image of the previous answer when the next one has %s', (next) => {
    const view = new ScreenRecords();
    view.render([shot()]);

    view.render(next);

    expect(items()).toEqual([]);
    expect(records().textContent).toBe(t('screens.none'));
    expect(document.getElementById('screen-records-count')!.hidden).toBe(true);
  });
});
