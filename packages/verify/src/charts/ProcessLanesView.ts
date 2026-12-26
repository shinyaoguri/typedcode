/**
 * 「書いた字と消した字」の帯の図 (`#process-lanes`。#1442)。
 *
 * 書いた字を上向き、消した字を下向きの棒にし、その下に実行・コピー・画面の外の行と時刻の目盛りを並べる。値は
 * `buildProcessLanes` が作る。棒は横に伸び縮みする SVG、印は割合で置いた要素なので、幅が変わっても描き直さない。
 *
 * 押した所の時刻へ再生の位置を移す。キーボードでは、すぐ上の再生のスライダーが同じ操作になる。
 * 状態契約 (`#process-lanes[data-position]`) は `docs/state-contract.md`。
 */

import type { StoredEvent } from '@typedcode/shared';
import { t } from '../i18n/index.js';
import { elapsedText } from '../ui/elapsedText.js';
import { buildProcessLanes, LANE_BINS, laneTicks, type LaneMark, type ProcessLanes } from './processLanes.js';

/** 棒の図の高さ (viewBox の単位)。真ん中が 0 */
const HEIGHT = 100;

export class ProcessLanesView {
  private times: number[] = [];
  private durationMs = 0;
  private position = 0;
  private plot: HTMLElement | null = null;
  private playhead: HTMLElement | null = null;

  /** `onSeek` は押した所の時刻 (ms) を受け取る */
  constructor(
    private readonly container: HTMLElement,
    onSeek: (timeMs: number) => void
  ) {
    container.addEventListener('click', (e) => {
      if (!this.plot) return;
      const { left, width } = this.plot.getBoundingClientRect();
      const ratio = width > 0 ? (e.clientX - left) / width : -1;
      if (ratio >= 0 && ratio <= 1) onSeek(ratio * this.durationMs);
    });
  }

  draw(events: readonly StoredEvent[]): void {
    const lanes = buildProcessLanes(events);
    this.times = events.map(({ timestamp }) => timestamp);
    this.durationMs = lanes.durationMs;

    this.plot = element('div', 'lanes-plot');
    this.playhead = element('div', 'lanes-playhead');
    this.plot.append(this.playhead);
    this.container.replaceChildren(
      this.textRow(lanes),
      this.row('runs', t('lanes.runs'), lanes.runs, this.markElements(lanes.runs, 'lanes.runs')),
      this.row('copies', t('lanes.copies'), lanes.copies, this.markElements(lanes.copies, 'lanes.copies')),
      this.row('away', t('lanes.away'), lanes.away, this.awayElements(lanes)),
      this.axis(),
      this.plot
    );
    this.renderPosition();
  }

  /** 再生の位置 (適用済みのイベントの数) を縦の線で示す。まだ描いていなければ、描くときに使う */
  setPosition(index: number): void {
    this.position = index;
    if (this.plot) this.renderPosition();
  }

  /** 前の答案の図を残さない */
  clear(): void {
    this.times = [];
    this.position = 0;
    this.plot = null;
    this.playhead = null;
    this.container.replaceChildren();
    delete this.container.dataset.position;
  }

  private renderPosition(): void {
    const applied = Math.min(this.position, this.times.length);
    const time = applied > 0 ? this.times[applied - 1]! : 0;
    this.playhead!.style.left = this.percent(time);
    this.container.dataset.position = String(applied);
  }

  private percent(timeMs: number): string {
    const ratio = this.durationMs > 0 ? timeMs / this.durationMs : 0;
    return `${Math.min(1, Math.max(0, ratio || 0)) * 100}%`;
  }

  private textRow({ inserted, deleted }: ProcessLanes): HTMLElement {
    const label = element('div', 'lanes-label');
    label.title = t('lanes.scaleNote');
    label.append(
      this.labelLine(t('lanes.inserted'), sum(inserted), 'inserted'),
      this.labelLine(t('lanes.deleted'), sum(deleted), 'deleted')
    );
    const track = element('div', 'lanes-track');
    const peak = Math.max(1, ...inserted, ...deleted);
    track.innerHTML = `
      <svg viewBox="0 0 ${LANE_BINS} ${HEIGHT}" preserveAspectRatio="none" aria-hidden="true">
        <path class="lanes-inserted" d="${barsPath(inserted, peak, -1)}" />
        <path class="lanes-deleted" d="${barsPath(deleted, peak, 1)}" />
      </svg>`;
    return this.rowOf('text', label, track);
  }

  private labelLine(text: string, count: number, kind: string): HTMLElement {
    const line = element('div', 'lanes-label-line');
    line.dataset.kind = kind;
    line.append(element('span', 'lanes-label-text', text), element('span', 'lanes-count', count.toLocaleString()));
    return line;
  }

  private row(lane: string, text: string, items: readonly (LaneMark | object)[], marks: HTMLElement[]): HTMLElement {
    const label = element('div', 'lanes-label');
    const count = items.reduce<number>((total, item) => total + ('count' in item ? Number(item.count) : 1), 0);
    label.append(this.labelLine(text, count, lane));
    const track = element('div', 'lanes-track');
    track.append(...marks);
    return this.rowOf(lane, label, track);
  }

  private rowOf(lane: string, label: HTMLElement, track: HTMLElement): HTMLElement {
    const row = element('div', 'lanes-row');
    row.dataset.lane = lane;
    row.append(label, track);
    return row;
  }

  private markElements(marks: readonly LaneMark[], labelKey: string): HTMLElement[] {
    return marks.map(({ timeMs, count }) => {
      const mark = element('span', 'lanes-mark');
      mark.style.left = this.percent(timeMs);
      mark.title = `${elapsedText(timeMs)} ${t(labelKey)}${count > 1 ? ` ×${count}` : ''}`;
      return mark;
    });
  }

  private awayElements({ away }: ProcessLanes): HTMLElement[] {
    return away.map(({ fromMs, toMs }) => {
      const span = element('span', 'lanes-span');
      span.style.left = this.percent(fromMs);
      span.style.right = `calc(100% - ${this.percent(toMs)})`;
      span.title = `${elapsedText(fromMs)}–${elapsedText(toMs)} ${t('lanes.away')}`;
      return span;
    });
  }

  private axis(): HTMLElement {
    const track = element('div', 'lanes-track');
    for (const timeMs of laneTicks(this.durationMs)) {
      const tick = element('span', 'lanes-tick', elapsedText(timeMs));
      tick.style.left = this.percent(timeMs);
      tick.toggleAttribute('data-edge', timeMs > this.durationMs * 0.9);
      track.append(tick);
    }
    return this.rowOf('axis', element('div', 'lanes-label'), track);
  }
}

/**
 * 棒 1 組の path。`direction` は -1 が上向き。高さは文字数の平方根に比例させる: 一度に入った長い挿入 1 つのために、打った字の
 * 棒が見えなくなるのを防ぐ。1 文字でもあれば見える高さにする
 */
function barsPath(values: readonly number[], peak: number, direction: 1 | -1): string {
  const middle = HEIGHT / 2;
  return values
    .map((value, bin) => {
      if (value <= 0) return '';
      const height = Math.max(4, Math.sqrt(value / peak) * middle);
      return `M${bin} ${middle}h1v${(direction * height).toFixed(1)}h-1z`;
    })
    .join('');
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

function element(tag: string, className: string, text = ''): HTMLElement {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}
