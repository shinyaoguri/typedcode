// @vitest-environment happy-dom
/**
 * チャートのイベント選択の一覧 (#1194)。
 * EVENT_CATEGORY_MAP の全イベント型が、一覧の同じ分類にちょうど 1 回ずつ出る。
 * 一覧に無い型は、チャートに出す・隠すを切り替えられない。
 */

import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ChartEventSelector } from '../ChartEventSelector.js';
import { EVENT_CATEGORIES, EVENT_CATEGORY_MAP } from '../../types/chartVisibility.js';
import type { ChartEventVisibility } from '../../types/chartVisibility.js';
import { t } from '../../i18n/index.js';

describe('EVENT_CATEGORIES と EVENT_CATEGORY_MAP の対応 (#1194)', () => {
  it('EVENT_CATEGORY_MAP の全イベント型が、同じ分類にちょうど 1 回ずつ出る', () => {
    for (const [type, category] of Object.entries(EVENT_CATEGORY_MAP)) {
      const holders = EVENT_CATEGORIES.filter((c) => (c.events as string[]).includes(type));
      expect(
        holders.map((c) => c.id),
        type
      ).toEqual([category]);
      const info = EVENT_CATEGORIES.find((c) => c.id === category);
      expect(
        ((info?.events ?? []) as string[]).filter((e) => e === type),
        type
      ).toHaveLength(1);
    }
  });

  it('一覧に出るイベント型は、すべて EVENT_CATEGORY_MAP にある', () => {
    for (const c of EVENT_CATEGORIES) {
      for (const e of c.events) expect(EVENT_CATEGORY_MAP[e], e).toBe(c.id);
    }
  });
});

describe('ChartEventSelector の一覧 (#1194)', () => {
  let dropdown: HTMLElement;
  let onChange: Mock<(v: ChartEventVisibility) => void>;

  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '<button id="b"></button><div id="d"></div>';
    dropdown = document.getElementById('d') as HTMLElement;
    onChange = vi.fn<(v: ChartEventVisibility) => void>();
    new ChartEventSelector({
      button: document.getElementById('b') as HTMLElement,
      dropdown,
      onVisibilityChange: onChange,
    });
  });

  function item(category: string, label: string): HTMLInputElement {
    const el = [...dropdown.querySelectorAll(`[data-category="${category}"] .event-item`)].find(
      (i) => i.querySelector('.event-item-label')?.textContent === label
    );
    expect(el, `${category}/${label}`).toBeTruthy();
    return el!.querySelector('input') as HTMLInputElement;
  }

  it('「システム」に言語の記録、「認証」に振り返りのメモが出る', () => {
    item('system', t('charts.events.languageSet'));
    item('auth', t('charts.events.reflectionNote'));
  });

  it('2 つを個別に切り替えられる', () => {
    const lang = item('system', t('charts.events.languageSet'));
    expect(lang.checked).toBe(false);
    lang.checked = true;
    lang.dispatchEvent(new Event('change'));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ events: { languageSet: true } }));

    const note = item('auth', t('charts.events.reflectionNote'));
    expect(note.checked).toBe(true);
    note.checked = false;
    note.dispatchEvent(new Event('change'));
    const last = onChange.mock.calls.at(-1)?.[0] as ChartEventVisibility;
    expect(last.events).toEqual({ languageSet: true, reflectionNote: false });
  });
});
