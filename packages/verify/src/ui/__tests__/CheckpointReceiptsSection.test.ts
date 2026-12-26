// @vitest-environment happy-dom
/**
 * 時刻アンカーのカードの中の、署名チェックポイントを受け取った記録の節 (`#checkpoint-receipts`。#1147) の状態契約と言葉。
 *
 * 区間の境界と数え方は shared の `checkpointIntervals.test.ts`・`checkpointReceiptSummary.test.ts`、verify-cli と同じ値に
 * なることは `specWebCliParity.test.ts` が見る。ここは要約の値を渡して、書くのが「A の発行より後、B の発行より前」だけで
 * あること・記録の有無の 4 つの状態が別の言葉になること・絞ったことが読めることを見る。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AvailableCheckpointReceipts, CheckpointIssueInterval, CheckpointReceiptSummary } from '@typedcode/shared';
import { getI18n } from '../../i18n/index.js';
import { CheckpointReceiptsSection } from '../CheckpointReceiptsSection.js';
import { ResultPanel, type ResultData } from '../ResultPanel.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

/** 不正を示す言葉 (ADR-0068 の決定 3: 足りない記録を、不正の証拠に見せない) */
const ACCUSING =
  /不正|改ざん|改竄|疑|違反|カンニング|偽|剥ぎ|隠|cheat|misconduct|tamper|suspicious|violation|fraud|dishonest|forg|fake|stripped|hidden/i;
/** その間に何をしていたか・なぜ空いたかを推測する言葉。記録から言えるのは発行の前後だけ (受け入れ条件 5) */
const GUESSING =
  /オフライン|通信|途絶|切断|無操作|休憩|離席|中断|停止|空白|遅れ|遅延|おそらく|可能性|offline|disconnect|network|idle|inactiv|pause|break|away|absen|delay|late\b|probably|likely/i;

const issue = (checkpointIndex: number, seconds: number) => ({
  checkpointIndex,
  serverTimestamp: new Date(Date.UTC(2026, 11, 20, 0, 0, seconds)).toISOString(),
});

/** `seconds` 秒ずつあいた発行の間の区間を並べた要約 */
function withGaps(seconds: number[]): AvailableCheckpointReceipts {
  let at = 0;
  const intervals = seconds.map((gap, index): CheckpointIssueInterval => {
    const issuedAfter = issue(index, at);
    at += gap;
    return {
      fromEventIndex: index * 10,
      toEventIndex: index * 10 + 9,
      issuedAfter,
      issuedBefore: issue(index + 1, at),
    };
  });
  return {
    status: 'available',
    count: seconds.length,
    missingCheckpointEventIndexes: [],
    untrustedEnvironmentEventIndexes: [],
    intervals,
  };
}

const section = (): HTMLElement => document.getElementById('checkpoint-receipts')!;
const items = (): HTMLElement[] => [...section().querySelectorAll<HTMLElement>('.issue-interval')];
const text = (element: Element): string => element.textContent.replace(/\s+/g, ' ').trim();
const bounds = (item: HTMLElement): string[] => [...item.querySelectorAll('.issue-interval-bounds > span')].map(text);
const value = (): string => text(section().querySelector('.result-row-value')!);
const notes = (): string[] => [...section().querySelectorAll('.checkpoint-receipts-note')].map(text);

const render = (receipts: CheckpointReceiptSummary): void => new CheckpointReceiptsSection().render(receipts);

beforeEach(() => {
  mountVerifyIndexHtml();
  getI18n().setLocale('ja');
});

afterEach(() => {
  getI18n().setLocale('ja');
});

describe('the receipts of signed checkpoints in the anchoring card (#1147)', () => {
  it('say only after and before which issue each range of events was recorded', () => {
    const [middle] = withGaps([900]).intervals as [CheckpointIssueInterval];
    render({
      ...withGaps([900]),
      count: 1,
      intervals: [
        { fromEventIndex: 0, toEventIndex: 0, issuedAfter: null, issuedBefore: issue(0, 0) },
        { ...middle, fromEventIndex: 1 },
        { fromEventIndex: 10, toEventIndex: 12, issuedAfter: issue(1, 900), issuedBefore: null },
        { fromEventIndex: 13, toEventIndex: 14, issuedAfter: null, issuedBefore: null },
      ],
    });

    expect(section().closest('#card-anchoring'), 'the section belongs to the anchoring card').not.toBeNull();
    expect([section().dataset.state, section().style.display, value()]).toEqual(['available', '', '1 件']);
    expect(items().map(bounds)).toEqual([
      ['署名チェックポイント #0 (2026-12-20T00:00:00.000Z) の発行より前'],
      [
        '署名チェックポイント #0 (2026-12-20T00:00:00.000Z) の発行より後',
        '署名チェックポイント #1 (2026-12-20T00:15:00.000Z) の発行より前',
      ],
      ['署名チェックポイント #1 (2026-12-20T00:15:00.000Z) の発行より後'],
      ['どの署名チェックポイントの発行より前か後かは、記録からは分かりません'],
    ]);
    expect(items().map(({ dataset }) => [dataset.from, dataset.to, dataset.after, dataset.before])).toEqual([
      ['0', '0', 'none', '0'],
      ['1', '9', '0', '1'],
      ['10', '12', '1', 'none'],
      ['13', '14', 'none', 'none'],
    ]);
    expect(notes()).toEqual([]);
  });

  it('list only the ranges with the longest time between two issues, and say so with the total', () => {
    render(withGaps([10, 900, 11, 12, 600, 13, 14]));
    expect(items().map((item) => item.dataset.from)).toEqual(['10', '30', '40', '50', '60']);
    expect(section().querySelector<HTMLElement>('.issue-intervals')!.dataset.total).toBe('7');
    expect(notes()).toEqual(['2 つの発行の間が長い 5 件だけを並べています (全 7 件)。']);
  });

  it('say how many receipts are not counted, and why, instead of leaving them out', () => {
    render({
      ...withGaps([10]),
      count: 4,
      missingCheckpointEventIndexes: [20, 30],
      untrustedEnvironmentEventIndexes: [40],
    });
    expect(value()).toBe('4 件');
    expect(notes()).toEqual([
      '受領 2 件は、対応する署名チェックポイントがこの証明に無いため、時刻の下界に数えていません。',
      '受領 1 件は、署名チェックポイントの鍵の環境をこの検証器が信頼しないため、時刻の下界に数えていません。',
    ]);
    expect(section().querySelector<HTMLElement>('[data-missing-checkpoint]')!.dataset.missingCheckpoint).toBe('2');
    expect(section().querySelector<HTMLElement>('[data-untrusted-environment]')!.dataset.untrustedEnvironment).toBe(
      '1'
    );
  });

  it('ask the seek bar to jump to the first and the last event of a range', () => {
    render(withGaps([10]));
    const jumps: unknown[] = [];
    const listen = (event: Event): void => void jumps.push((event as CustomEvent<unknown>).detail);
    document.addEventListener('verify:seek-to-event', listen);
    for (const button of items()[0]!.querySelectorAll<HTMLButtonElement>('button')) button.click();
    document.removeEventListener('verify:seek-to-event', listen);
    expect(jumps).toEqual([{ eventIndex: 0 }, { eventIndex: 9 }]);
  });

  it.each([
    [
      'not-recorded-by-spec',
      'この版では記録しない',
      'この証明の版では、署名チェックポイントを受け取ったことを記録しません (0 件という意味ではありません)。',
    ],
    ['no-record', '記録なし', '署名チェックポイントを受け取った記録が、この証明にはありません。'],
    [
      'check-failed',
      '表示しない',
      'ハッシュチェーンか署名チェックポイントの検査を通らなかったため、受領の記録は表示しません。',
    ],
  ] as const)('are told apart from zero in the state %s', (status, shownValue, description) => {
    render(withGaps([10, 20]));
    render({ status });
    expect([section().dataset.state, value(), notes(), items()]).toEqual([status, shownValue, [description], []]);
    expect(section().querySelector('[data-count]')).toBeNull();
  });

  it.each(['ja', 'en'] as const)(
    'have a word for every state, none of which suggests misconduct or guesses what happened in between (%s)',
    (locale) => {
      getI18n().setLocale(locale);
      const [both] = withGaps([900]).intervals as [CheckpointIssueInterval];
      const states: CheckpointReceiptSummary[] = [
        { status: 'not-recorded-by-spec' },
        { status: 'check-failed' },
        { status: 'no-record' },
        withGaps([10, 900, 11, 12, 600, 13, 14]),
        {
          ...withGaps([]),
          count: 5,
          missingCheckpointEventIndexes: [1],
          untrustedEnvironmentEventIndexes: [2],
          intervals: [both, { ...both, issuedAfter: null, issuedBefore: null }],
        },
      ];
      const texts = states.map((state) => {
        render(state);
        return text(section());
      });
      // 翻訳の抜けはキーのまま (`receipts.…`)、置き換えの抜けは `${…}` で出る
      const bad = [/receipts\.[a-z]|\$\{|undefined|null/i, ACCUSING, GUESSING];
      expect(texts.filter((found) => bad.some((pattern) => pattern.test(found)))).toEqual([]);
    }
  );
});

describe('the receipts in the result panel (#1147)', () => {
  const resultData = (checkpointReceipts?: CheckpointReceiptSummary): ResultData => ({
    filename: 'main.c_proof.json',
    content: 'int x;',
    language: 'c',
    evaluated: true,
    result: { chainValid: true, pureTyping: true },
    eventCount: 10,
    typingTime: '1s',
    typingSpeed: '1',
    trustResult: { level: 'verified', issues: [] },
    headline: { finding: 'intact' },
    ...(checkpointReceipts ? { checkpointReceipts } : {}),
  });

  it('disappear when the next proof was not checked, instead of keeping those of the previous proof', () => {
    const panel = new ResultPanel();
    panel.render(resultData(withGaps([10])));
    expect([section().style.display, items().length]).toEqual(['', 1]);
    panel.render(resultData());
    panel.stopProgressTimer();
    expect([section().style.display, section().dataset.state, items().length]).toEqual(['none', undefined, 0]);
  });

  it('do not change the badge of the anchoring card', () => {
    const badge = (): string => document.getElementById('anchoring-badge')!.className;
    const panel = new ResultPanel();
    panel.render(resultData());
    const without = badge();
    panel.render(resultData({ ...withGaps([900]), missingCheckpointEventIndexes: [1] }));
    panel.stopProgressTimer();
    expect(badge()).toBe(without);
  });
});
