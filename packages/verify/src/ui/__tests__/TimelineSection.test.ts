// @vitest-environment happy-dom
/**
 * サイドバーのタイムラインの、節目の並び・名前・選んだときの移り先 (#1442)。どの答案の節目を出すかは
 * `chartPanelDrawing.test.ts`、選んだ後のコードと再生の位置は E2E が見る。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { t } from '../../i18n/index.js';
import { TimelineSection } from '../TimelineSection.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

const items = () => [...document.querySelectorAll<HTMLButtonElement>('#timeline .timeline-item')];

beforeEach(() => mountVerifyIndexHtml());

describe('TimelineSection', () => {
  it('lists the moments in the order they happened', () => {
    new TimelineSection().render([
      { kind: 'first-run', fromEventIndex: 9, timestamp: 900 },
      { kind: 'longest-pause', fromEventIndex: 2, toEventIndex: 3, timestamp: 200, value: 60_000 },
    ]);
    expect(items().map(({ dataset }) => dataset.eventIndex)).toEqual(['2', '9']);
  });

  it('labels the moment of an unverified internal paste apart from that of an external input', () => {
    new TimelineSection().render([
      { kind: 'external-input', fromEventIndex: 1, timestamp: 100, unverifiedInternalPaste: true },
      { kind: 'external-input', fromEventIndex: 2, timestamp: 200 },
    ]);
    expect(items().map((item) => item.querySelector('.timeline-kind')!.textContent)).toEqual([
      t('process.kindUnverifiedInternalPaste'),
      t('process.kindExternalInput'),
    ]);
  });

  it('asks to seek to the event of the selected moment', () => {
    const sought: number[] = [];
    const listen = (e: Event) => sought.push((e as CustomEvent<{ eventIndex: number }>).detail.eventIndex);
    document.addEventListener('verify:seek-to-event', listen);
    new TimelineSection().render([{ kind: 'first-run', fromEventIndex: 7, timestamp: 700 }]);

    items()[0]!.click();

    document.removeEventListener('verify:seek-to-event', listen);
    expect(sought).toEqual([7]);
  });

  it('says that there is none for an answer without moments, and disappears without an answer', () => {
    const timeline = new TimelineSection();
    const section = document.getElementById('timeline')!;
    const empty = document.getElementById('timeline-empty')!;

    timeline.render([]);
    expect([section.hidden, empty.hidden]).toEqual([false, false]);

    timeline.render(null);
    expect(section.hidden).toBe(true);
  });
});
