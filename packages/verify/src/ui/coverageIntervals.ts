/**
 * プロセス要約カードの「再生して見る場所の候補」の節 (#1019)
 *
 * 値は shared の `summarizeCoverageIntervals` のものだけで、候補を選んで並べるのも `replayCandidates` に任せる (verify-cli の
 * `--analysis-json` と同じ位置を指す)。並べるのは先頭の数件で、残りは件数を書く。
 *
 * **判定でも所見でもない**。対応の取れない挿入は、マウスでの補完の確定・検索での置換・音声入力・支援技術でも出る。カードの
 * バッジにも総合判定にも効かせず、警告の色も付けない。「候補が無い」「入力が無い」「試料が足りない」「集計に失敗した」を
 * 別の言葉で出し、どれも「問題が無い」とは書かない。
 *
 * 状態契約 (`.coverage-intervals[data-state]` と中の `data-*`) は `docs/state-contract.md`。
 */

import {
  DISPLAYED_REPLAY_CANDIDATES,
  escapeHtml,
  replayCandidates,
  type CoverageInterval,
  type CoverageIntervalSummary,
  type ReplayCandidate,
} from '@typedcode/shared';
import { t } from '../i18n/index.js';
import { formatDuration } from './formatDuration.js';

const note = (text: string): string => `<p class="coverage-intervals-note">${escapeHtml(text)}</p>`;

/** 節の HTML。検査を実施していない proof (集計が無い) では呼ばない。ジャンプのボタンの配線はカードが持つ */
export function renderCoverageIntervals(summary: CoverageIntervalSummary): string {
  const title = `<div class="process-moments-title">${escapeHtml(t('process.intervals.title'))}</div>`;
  if (summary.status === 'failed') {
    return `
      <section class="coverage-intervals" data-state="failed">
        ${title}
        ${note(t('process.intervals.failed'))}
      </section>`;
  }

  const { intervals } = summary;
  const candidates = replayCandidates(intervals);
  const shown = candidates.slice(0, DISPLAYED_REPLAY_CANDIDATES);
  const rest = candidates.length - shown.length;
  const noInput = intervals.filter((interval) => interval.editEvidence.insertedChars === 0).length;
  const lackingSamples = intervals.filter(
    (interval) => interval.editEvidence.insertedChars > 0 && lacksSamples(interval)
  ).length;
  const state =
    candidates.length > 0 ? 'candidates' : noInput === intervals.length ? 'no-input' : ('no-candidates' as const);
  const unsplit = intervals.every(({ startCheckpoint, endCheckpoint }) => !startCheckpoint && !endCheckpoint);

  return `
    <section class="coverage-intervals" data-state="${state}" data-intervals="${intervals.length}" data-candidates="${candidates.length}" data-no-input="${noInput}" data-lacking-samples="${lackingSamples}">
      ${title}
      ${note(unsplit ? t('process.intervals.unsplit') : t('process.intervals.split', { total: intervals.length.toLocaleString() }))}
      ${state === 'candidates' ? note(t('process.intervals.candidatesNote')) : ''}
      ${state === 'no-candidates' ? note(t('process.intervals.noCandidates')) : ''}
      ${state === 'no-input' ? note(t('process.intervals.noInput')) : ''}
      ${shown.length > 0 ? `<ul class="replay-candidates">${shown.map(candidateItem).join('')}</ul>` : ''}
      ${rest > 0 ? note(t('process.intervals.rest', { rest: rest.toLocaleString() })) : ''}
      ${noInput > 0 && state !== 'no-input' ? note(t('process.intervals.noInputCount', { count: noInput.toLocaleString() })) : ''}
      ${lackingSamples > 0 ? note(t('process.intervals.lackingSamplesCount', { count: lackingSamples.toLocaleString() })) : ''}
    </section>`;
}

const lacksSamples = ({ keystrokeSamples }: CoverageInterval): boolean => keystrokeSamples.status !== 'sufficient';

function candidateItem(interval: ReplayCandidate): string {
  const { fromEventIndex: from, toEventIndex: to, editEvidence, keystrokeSamples } = interval;
  const target = interval.firstUnattributedEventIndex;
  const { unattributedChars: chars, unattributedEdits: edits } = editEvidence;
  const details = [
    boundsText(interval),
    interval.deviceDurationMs === null
      ? null
      : t('process.intervals.deviceDuration', { time: formatDuration(interval.deviceDurationMs) }),
    otherEvidenceText(interval),
    lacksSamples(interval)
      ? t('process.intervals.lackingSamples', {
          count: keystrokeSamples.dwellSamples,
          required: keystrokeSamples.requiredDwellSamples,
        })
      : null,
  ].filter((detail) => detail !== null);
  return `
    <li class="replay-candidate" data-from="${from}" data-to="${to}" data-unattributed-chars="${chars}" data-unattributed-edits="${edits}" data-keystroke-samples="${escapeHtml(keystrokeSamples.status)}">
      <div class="process-moment">
        <span class="process-moment-kind">${escapeHtml(t('process.intervals.unattributed', { chars: chars.toLocaleString(), edits: edits.toLocaleString() }))}</span>
        <button type="button" class="process-moment-jump" data-event-index="${target}">${escapeHtml(t('process.intervals.jump', { index: target }))}</button>
      </div>
      <div class="replay-candidate-details">${details.map((detail) => `<span>${escapeHtml(detail)}</span>`).join('')}</div>
    </li>`;
}

/** 区間の範囲と、区切りの署名 cp。時刻は proof 由来 (署名の検査を通った値) なので、呼び出し側が escape して出す */
function boundsText({ fromEventIndex, toEventIndex, startCheckpoint: a, endCheckpoint: b }: CoverageInterval): string {
  const checkpoint = (boundary: NonNullable<typeof a>): string =>
    t('process.intervals.checkpoint', { index: boundary.checkpointIndex, time: boundary.serverTimestamp });
  const range = t('process.intervals.events', { from: fromEventIndex, to: toEventIndex });
  if (!a && !b) return range;
  const start = a ? checkpoint(a) : t('process.intervals.recordStart');
  const end = b ? checkpoint(b) : t('process.intervals.recordEnd');
  return `${range}: ${t('process.intervals.between', { start, end })}`;
}

/** 同じ区間の、対応の取れた挿入の内訳 (1 文字以上のものだけ)。言葉は分析カードの「分析の材料」と同じ */
function otherEvidenceText({ editEvidence }: CoverageInterval): string | null {
  const shares: ReadonlyArray<[label: string, chars: number]> = [
    [t('analysis.coverage.evidenceKeystroke'), editEvidence.keystrokeChars],
    [t('analysis.coverage.evidenceEditorAssist'), editEvidence.editorAssistChars],
    [t('analysis.coverage.evidenceIme'), editEvidence.imeChars],
    [t('analysis.coverage.evidenceRecordedSeparately'), editEvidence.recordedSeparatelyChars],
  ];
  const present = shares.filter(([, chars]) => chars > 0);
  if (present.length === 0) return null;
  const list = present.map(([label, chars]) => `${label} ${chars.toLocaleString()}`).join(' / ');
  return t('process.intervals.otherEvidence', { list });
}
