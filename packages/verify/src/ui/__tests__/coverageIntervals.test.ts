// @vitest-environment happy-dom
/**
 * プロセス要約カードの「再生して見る場所の候補」の節 (#1019) の状態契約と言葉。
 *
 * 区間の数え方と候補の選び方は shared の `coverageIntervals.test.ts`、verify-cli と同じ値になることは
 * `specWebCliParity.test.ts` が見る。ここは集計の値を渡して、候補の並べ方と飛ぶ先・「候補が無い」「入力が無い」
 * 「試料が足りない」「集計に失敗した」が別の言葉になること・不正の判定に見える言葉を使わないことを見る。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { summarizeProcess, type CoverageInterval, type CoverageIntervalSummary } from '@typedcode/shared';
import { getI18n, t } from '../../i18n/index.js';
import { ProcessSummaryCard } from '../ProcessSummaryCard.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

/** 疑いや判定に見える言葉。「不正を意味しません」の否定の形だけは使ってよい */
const ACCUSING =
  /不正(?!を意味しません)|改ざん|改竄|疑|違反|カンニング|異常|要確認|(?<!not mean )misconduct|cheat|tamper|suspicious|violation|fraud|abnormal/i;

const checkpoint = (checkpointIndex: number) => ({
  checkpointIndex,
  serverTimestamp: new Date(Date.UTC(2026, 11, 20, 0, checkpointIndex)).toISOString(),
});

/** 10 イベントの区間。`chars` は順に、対応の取れない挿入と打鍵の文字数 */
function interval(position: number, [unattributed, keystroke]: [number, number], samples = 30): CoverageInterval {
  const fromEventIndex = position * 10;
  return {
    fromEventIndex,
    toEventIndex: fromEventIndex + 9,
    startCheckpoint: position === 0 ? null : checkpoint(position - 1),
    endCheckpoint: checkpoint(position),
    deviceDurationMs: 65_000,
    keystrokeSamples: {
      status: samples >= 30 ? 'sufficient' : 'insufficient',
      dwellSamples: samples,
      requiredDwellSamples: 30,
    },
    editEvidence: {
      insertedChars: unattributed + keystroke,
      keystrokeChars: keystroke,
      editorAssistChars: 0,
      imeChars: 0,
      recordedSeparatelyChars: 0,
      unattributedChars: unattributed,
      unattributedEdits: unattributed > 0 ? 1 : 0,
    },
    firstUnattributedEventIndex: unattributed > 0 ? fromEventIndex + 4 : null,
  };
}

const available = (...intervals: CoverageInterval[]): CoverageIntervalSummary => ({ status: 'available', intervals });
const card = () => document.getElementById('card-process-summary')!;
const section = () => card().querySelector<HTMLElement>('.coverage-intervals');
const rows = () => [...card().querySelectorAll<HTMLElement>('.replay-candidate')];
const text = (element: Element | null): string => (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
const render = (summary?: CoverageIntervalSummary) => new ProcessSummaryCard().render(summarizeProcess([]), summary);

const STATES: ReadonlyArray<[state: string, summary: CoverageIntervalSummary]> = [
  ['candidates', available(interval(0, [5, 1], 3))],
  ['no-candidates', available(interval(0, [0, 7]))],
  ['no-input', available(interval(0, [0, 0], 0))],
  ['failed', { status: 'failed' }],
];

beforeEach(() => {
  mountVerifyIndexHtml();
  getI18n().setLocale('ja');
});

afterEach(() => {
  getI18n().setLocale('ja');
});

describe('the places to look at in the replay (#1019)', () => {
  it('list the intervals with the most unmatched characters first, each with its range', () => {
    render(available(interval(0, [2, 5]), interval(1, [0, 9]), interval(2, [30, 1])));
    expect(rows().map(({ dataset }) => [dataset.from, dataset.to, dataset.unattributedChars])).toEqual([
      ['20', '29', '30'],
      ['0', '9', '2'],
    ]);
  });

  it('move the replay to the first unmatched insertion of the interval', () => {
    render(available(interval(3, [30, 1])));
    const seeks: unknown[] = [];
    const listener = (event: Event) => seeks.push((event as CustomEvent).detail);
    document.addEventListener('verify:seek-to-event', listener);
    rows()[0]!.querySelector<HTMLButtonElement>('button')!.click();
    document.removeEventListener('verify:seek-to-event', listener);
    expect(seeks).toEqual([{ eventIndex: 34 }]);
  });

  it('stop at five candidates and say how many are left out', () => {
    render(available(...Array.from({ length: 7 }, (_, position) => interval(position, [1, 0]))));
    expect(rows()).toHaveLength(5);
    expect(section()!.dataset.candidates).toBe('7');
    expect(text(section())).toContain(t('process.intervals.rest', { rest: 2 }));
  });

  it('show the signing time of the checkpoints, the length and the other evidence of the interval', () => {
    render(available(interval(1, [4, 6], 3)));
    expect([...rows()[0]!.querySelectorAll('.replay-candidate-details > span')].map(text)).toEqual([
      'イベント #10–#19: 署名チェックポイント #0 (署名の時刻 2026-12-20T00:00:00.000Z)から署名チェックポイント #1 (署名の時刻 2026-12-20T00:01:00.000Z)まで',
      '端末の時計での長さ: 1m 05s',
      '同じ区間のほかの挿入 (文字数): 打鍵 6',
      '打鍵の規則性を見る材料が足りません (試料 3 件 / 必要 30 件)。',
    ]);
  });

  it.each(STATES)('report %s as a state of its own', (state, summary) => {
    render(summary);
    expect(section()!.dataset.state).toBe(state);
  });

  it('use different words for no candidate, no input and a failed count', () => {
    const texts = STATES.slice(1).map(([, summary]) => {
      render(summary);
      return text(section());
    });
    expect(texts[0]).toContain('候補が無いことは「問題が無い」を意味しません');
    expect(texts[1]).toContain('どの区間にも入力はありません');
    expect(texts[2]).toContain('区間の集計に失敗しました');
    expect(texts.filter((value) => value.includes('候補が無いことは'))).toHaveLength(1);
  });

  it('count intervals without input apart from intervals with too few samples', () => {
    render(available(interval(0, [0, 0], 0), interval(1, [0, 3], 3), interval(2, [0, 40], 40)));
    expect([section()!.dataset.noInput, section()!.dataset.lackingSamples]).toEqual(['1', '1']);
  });

  it('are left out when the proof was not checked', () => {
    render(undefined);
    expect(section()).toBeNull();
  });

  it.each(['ja', 'en'] as const)('never read as an accusation (%s)', (locale) => {
    getI18n().setLocale(locale);
    for (const [state, summary] of STATES) {
      render(summary);
      expect(text(section()), state).not.toMatch(ACCUSING);
    }
  });

  it('do not change the badge of the card', () => {
    render(undefined);
    const before = card().querySelector('#process-summary-badge')!.outerHTML;
    render(available(interval(0, [500, 0], 0)));
    expect(card().querySelector('#process-summary-badge')!.outerHTML).toBe(before);
  });
});
