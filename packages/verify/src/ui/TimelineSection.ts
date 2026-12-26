/**
 * 左のサイドバーの「タイムライン」(`#timeline`。#1442)。プロセス要約の節目を時刻の順に並べ、選ぶとその時点へ移る。
 *
 * 節目は shared の `summarizeProcess` の値だけで、ここでは数えない。移る経路は分析カードと同じ `verify:seek-to-event`
 * (受け手は ChartController)。結果を表示していない間は区画ごと隠し、前の答案の節目を残さない。
 * 状態契約 (`.timeline-item` の `data-*`) は `docs/state-contract.md`。
 */

import type { ProcessKeyMoment } from '@typedcode/shared';
import { elapsedText } from './elapsedText.js';
import { momentKindLabel, momentValueLabel } from './processMoments.js';

export class TimelineSection {
  private readonly section = document.getElementById('timeline')!;
  private readonly list = document.getElementById('timeline-list')!;
  private readonly empty = document.getElementById('timeline-empty')!;

  /** 節目を並べる。`null` (結果を表示していない・読めるイベントが無い) なら、区画ごと隠す */
  render(moments: readonly ProcessKeyMoment[] | null): void {
    this.section.hidden = moments === null;
    this.empty.hidden = moments === null || moments.length > 0;
    const inOrder = [...(moments ?? [])].sort((a, b) => a.fromEventIndex - b.fromEventIndex);
    this.list.replaceChildren(...inOrder.map((moment) => this.item(moment)));
  }

  private item(moment: ProcessKeyMoment): HTMLElement {
    const { fromEventIndex: eventIndex, toEventIndex } = moment;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'timeline-item';
    button.dataset.kind = moment.unverifiedInternalPaste ? 'unverified-internal-paste' : moment.kind;
    button.dataset.eventIndex = String(eventIndex);

    const parts = [
      ['timeline-kind', momentKindLabel(moment)],
      ['timeline-value', momentValueLabel(moment)],
      ['timeline-time', elapsedText(moment.timestamp)],
    ] as const;
    for (const [className, text] of parts) {
      if (!text) continue;
      const part = document.createElement('span');
      part.className = className;
      part.textContent = text;
      // 読み上げで隣の語とつながらないように、語の間に空白を置く
      button.append(part, ' ');
    }
    const range = toEventIndex === undefined ? `#${eventIndex}` : `#${eventIndex}–${toEventIndex}`;
    button.title = `${parts
      .map(([, text]) => text)
      .filter(Boolean)
      .join(' ')} (${range})`;
    button.addEventListener('click', () => {
      document.dispatchEvent(new CustomEvent('verify:seek-to-event', { detail: { eventIndex } }));
    });

    const row = document.createElement('li');
    row.append(button);
    return row;
  }
}
