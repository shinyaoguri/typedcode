// @vitest-environment happy-dom
/**
 * 帯の図の、押した所の時刻への移動と、再生の位置の線 (#1442)。値の作り方は `processLanes.test.ts` が見る。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import type { StoredEvent } from '@typedcode/shared';
import { ProcessLanesView } from '../ProcessLanesView.js';

const events = [0, 1_000, 4_000].map(
  (timestamp) => ({ timestamp, type: 'contentChange', data: 'a', rangeLength: 0 }) as unknown as StoredEvent
);

let container: HTMLElement;
let sought: number[];
let view: ProcessLanesView;

const playheadLeft = () => container.querySelector<HTMLElement>('.lanes-playhead')!.style.left;

/** happy-dom には配置が無いので、図の範囲を決めておく */
function placePlot(left: number, width: number): void {
  container.querySelector('.lanes-plot')!.getBoundingClientRect = () => ({ left, width }) as DOMRect;
}

const clickAt = (clientX: number) => container.dispatchEvent(new MouseEvent('click', { clientX }));

beforeEach(() => {
  container = document.createElement('div');
  sought = [];
  view = new ProcessLanesView(container, (time) => sought.push(time));
});

describe('ProcessLanesView', () => {
  it('seeks to the time under the pointer', () => {
    view.draw(events);
    placePlot(100, 400);

    clickAt(200);

    expect(sought).toEqual([1_000]);
  });

  it('does not seek when the row labels are clicked', () => {
    view.draw(events);
    placePlot(100, 400);

    clickAt(60);

    expect(sought).toEqual([]);
  });

  it('puts the playhead at the time of the last applied event', () => {
    view.draw(events);

    view.setPosition(2);
    expect(playheadLeft()).toBe('25%');
    expect(container.dataset.position).toBe('2');

    view.setPosition(0);
    expect(playheadLeft()).toBe('0%');
  });

  it('draws at the position set while it was hidden', () => {
    view.setPosition(3);
    view.draw(events);

    expect(playheadLeft()).toBe('100%');
  });

  it('leaves nothing of the previous answer after it is cleared', () => {
    view.draw(events);
    view.setPosition(2);

    view.clear();
    clickAt(200);

    expect(container.childElementCount).toBe(0);
    expect(container.dataset.position).toBeUndefined();
    expect(sought).toEqual([]);
  });
});
