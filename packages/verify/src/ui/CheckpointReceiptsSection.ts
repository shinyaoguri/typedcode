/**
 * CheckpointReceiptsSection - 署名 cp を受け取った記録 (`checkpointReceived`) から読める時刻の範囲 (#1147)
 *
 * 「時刻アンカー」カード (`#card-anchoring`) の中の 1 節。値は shared の `summarizeCheckpointReceipts` のものだけで、並べる
 * 区間も `displayedIssueIntervals` が選ぶ (verify-cli と同じ値になる)。書くのは「A の発行より後、B の発行より前」だけで、その間に
 * 何をしていたか・なぜ空いたかは書かない (記録からは分からない)。カードのバッジにも総合判定にも効かない。「この版では記録しない」
 * 「記録が無い」「検査を通らなかった」を別の言葉で出す (ADR-0068 の決定 3)。
 *
 * 状態契約 (`#checkpoint-receipts[data-state]` と中の `data-*`) は `docs/state-contract.md`。
 */

import {
  displayedIssueIntervals,
  escapeHtml,
  type AvailableCheckpointReceipts,
  type CheckpointIssueInterval,
  type CheckpointReceiptSummary,
} from '@typedcode/shared';
import { t } from '../i18n/index.js';

/** 中身の無い状態の、値の欄の文言と、その下の説明のキー */
const STATUS_KEYS = {
  'not-recorded-by-spec': ['receipts.valueNotRecorded', 'receipts.notRecordedBySpec'],
  'check-failed': ['receipts.valueNotShown', 'receipts.checkFailed'],
  'no-record': ['receipts.valueNoRecord', 'receipts.noRecord'],
} as const;

export class CheckpointReceiptsSection {
  hide(): void {
    const section = document.getElementById('checkpoint-receipts');
    if (!section) return;
    section.style.display = 'none';
    delete section.dataset.state;
    section.replaceChildren();
  }

  render(receipts: CheckpointReceiptSummary): void {
    const section = document.getElementById('checkpoint-receipts');
    if (!section) return;
    section.style.display = '';
    section.dataset.state = receipts.status;
    if (receipts.status === 'available') {
      section.innerHTML = renderAvailable(receipts);
    } else {
      const [value, description] = STATUS_KEYS[receipts.status];
      section.innerHTML = `${headingRow(t(value))}${note(t(description))}`;
    }
    for (const button of section.querySelectorAll<HTMLButtonElement>('.process-moment-jump')) {
      button.addEventListener('click', () => {
        const eventIndex = Number(button.dataset.eventIndex);
        document.dispatchEvent(new CustomEvent('verify:seek-to-event', { detail: { eventIndex } }));
      });
    }
  }
}

function renderAvailable(receipts: AvailableCheckpointReceipts): string {
  const { count, intervals, missingCheckpointEventIndexes, untrustedEnvironmentEventIndexes } = receipts;
  const shown = displayedIssueIntervals(intervals);
  const [missing, untrusted] = [missingCheckpointEventIndexes.length, untrustedEnvironmentEventIndexes.length];
  return [
    headingRow(t('receipts.count', { count: count.toLocaleString() }), `data-count="${count}"`),
    shown.length > 0
      ? `<ul class="issue-intervals" data-total="${intervals.length}">${shown.map(intervalItem).join('')}</ul>`
      : '',
    shown.length < intervals.length
      ? note(t('receipts.longestOnly', { shown: shown.length, total: intervals.length.toLocaleString() }))
      : '',
    missing > 0
      ? note(t('receipts.missingCheckpoint', { count: missing }), `data-missing-checkpoint="${missing}"`)
      : '',
    untrusted > 0
      ? note(t('receipts.untrustedEnvironment', { count: untrusted }), `data-untrusted-environment="${untrusted}"`)
      : '',
  ].join('');
}

function headingRow(value: string, attributes = ''): string {
  return `
    <div class="result-row" ${attributes}>
      <span class="result-row-label">${escapeHtml(t('receipts.title'))}</span>
      <span class="result-row-value">${escapeHtml(value)}</span>
    </div>`;
}

const note = (text: string, attributes = ''): string =>
  `<p class="checkpoint-receipts-note" ${attributes}>${escapeHtml(text)}</p>`;

function intervalItem(interval: CheckpointIssueInterval): string {
  const { fromEventIndex: from, toEventIndex: to, issuedAfter, issuedBefore } = interval;
  return `
    <li class="issue-interval" data-from="${from}" data-to="${to}" data-after="${issuedAfter?.checkpointIndex ?? 'none'}" data-before="${issuedBefore?.checkpointIndex ?? 'none'}">
      <span class="issue-interval-events">
        <span>${escapeHtml(t('receipts.events', { count: (to - from + 1).toLocaleString() }))}</span>
        <button type="button" class="process-moment-jump" data-event-index="${from}">#${from}</button>${
          to > from
            ? `<span aria-hidden="true">–</span><button type="button" class="process-moment-jump" data-event-index="${to}">#${to}</button>`
            : ''
        }
      </span>
      <span class="issue-interval-bounds">${boundsText(interval)}</span>
    </li>`;
}

/** 区間の前後の発行。時刻は proof 由来 (署名の検査を通った値) なので escape して出す */
function boundsText({ issuedAfter, issuedBefore }: CheckpointIssueInterval): string {
  const bounds = [
    issuedAfter && t('receipts.after', { index: issuedAfter.checkpointIndex, time: issuedAfter.serverTimestamp }),
    issuedBefore && t('receipts.before', { index: issuedBefore.checkpointIndex, time: issuedBefore.serverTimestamp }),
  ].filter((bound) => bound !== null);
  return (bounds.length > 0 ? bounds : [t('receipts.unbounded')])
    .map((bound) => `<span>${escapeHtml(bound)}</span>`)
    .join('');
}
