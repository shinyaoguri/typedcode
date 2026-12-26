// @vitest-environment happy-dom
/**
 * 操作の記録のカード (`#card-recorded-operations`。typing-proof@2 で増えた記録と、答案の文字の由来。#1145・#1146) の状態契約・
 * 言葉の分け方・無害化。
 *
 * 数え方は shared の `recordedOperations.test.ts`、verify-cli と同じ値になることは `specWebCliParity.test.ts` が見る。
 * ここは要約の値を渡して、記録の有無の 4 つの状態が別の言葉になること・利用者が入れた文字列が HTML にならないことを見る。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CHARACTER_ORIGINS,
  typingProofV2,
  type AvailableRecordedOperations,
  type CharacterOriginCounts,
  type RecordedOperations,
  type RecordedReplacement,
  type RecordedSearch,
} from '@typedcode/shared';
import { getI18n, t } from '../../i18n/index.js';
import { RecordedOperationsCard } from '../RecordedOperationsCard.js';
import { ResultPanel, type ResultData } from '../ResultPanel.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

/** 不正を示す言葉 (ADR-0068 の決定 3: 足りない記録を、不正の証拠に見せない) */
const ACCUSING =
  /不正|改ざん|改竄|疑|違反|カンニング|偽|剥ぎ|隠|cheat|misconduct|tamper|suspicious|violation|fraud|dishonest|forg|fake|stripped|hidden/i;

const NOTHING_RECORDED: AvailableRecordedOperations = {
  status: 'available',
  characterOrigins: {
    total: { inserted: 0, remaining: 0 },
    origins: [],
    internalCopySources: { external: { inserted: 0, remaining: 0 }, unknown: { inserted: 0, remaining: 0 } },
  },
  editCauses: [],
  replacementSources: [],
  findReplace: [],
  unrecordedReplacements: [],
  screenshotFailures: { count: 0, reasons: [] },
  lastEnvironmentProbe: null,
  typingAssist: null,
};

/** 外部から 30 文字を貼って 5 文字を消し、その 20 文字を内部で写した。写しのうち 4 文字は元が決まらない */
const ORIGINS: CharacterOriginCounts = {
  total: { inserted: 1_052, remaining: 1_045 },
  origins: [
    { origin: 'type', inserted: 1_000, remaining: 1_000 },
    { origin: 'internalCopy', inserted: 22, remaining: 20 },
    { origin: 'external', inserted: 30, remaining: 25 },
  ],
  internalCopySources: { external: { inserted: 16, remaining: 15 }, unknown: { inserted: 4, remaining: 3 } },
};

const searched = (text: string, overrides: Partial<RecordedSearch> = {}): RecordedSearch => ({
  action: 'search',
  eventIndex: 8,
  query: { text, length: text.length, truncated: false },
  querySource: 'typed',
  regex: false,
  matchCase: false,
  wholeWord: false,
  ...overrides,
});

const replaced = (overrides: Partial<RecordedReplacement> = {}): RecordedReplacement => ({
  ...searched('a'),
  action: 'replace',
  eventIndex: 9,
  replacement: { text: 'xy', length: 2, truncated: false },
  replacementSource: 'pasted',
  preserveCase: false,
  matchCount: 2,
  ...overrides,
});

const card = (): HTMLElement => document.getElementById('card-recorded-operations')!;
const badgeElement = (): HTMLElement => document.getElementById('recorded-operations-badge')!;
const badge = (): string => badgeElement().textContent;
const content = (): HTMLElement => document.getElementById('recorded-operations-content')!;
const items = (): HTMLElement[] => [...content().querySelectorAll<HTMLElement>('.recorded-operation')];
const text = (element: HTMLElement): string => element.textContent.replace(/\s+/g, ' ').trim();

const render = (operations: Partial<AvailableRecordedOperations>): void =>
  new RecordedOperationsCard().render({ ...NOTHING_RECORDED, ...operations });

beforeEach(() => {
  mountVerifyIndexHtml();
  getI18n().setLocale('ja');
});

afterEach(() => {
  getI18n().setLocale('ja');
});

describe('where the characters came from in the recorded operations card (#1146)', () => {
  const originStats = (): HTMLElement[] => [...content().querySelectorAll<HTMLElement>('[data-origin]')];

  it('comes first, with the inserted and the remaining characters of every origin', () => {
    render({ characterOrigins: ORIGINS, editCauses: [{ kind: 'type', edits: 1, insertedChars: 1 }] });

    expect(text(content())).toMatch(/^答案の文字の由来 合計/);
    expect(document.getElementById('recorded-character-origins')!.dataset.state).toBe('counted');
    expect(originStats().map((el) => [el.dataset.origin, el.dataset.inserted, el.dataset.remaining])).toEqual([
      ['total', '1052', '1045'],
      ['type', '1000', '1000'],
      ['internalCopy', '22', '20'],
      ['external', '30', '25'],
    ]);
    expect(originStats().map(text)).toEqual([
      '合計 累計 1,052 / 残り 1,045',
      '打鍵 累計 1,000 / 残り 1,000',
      'この記録の中からのコピー 累計 22 / 残り 20 うち元が外部 累計 16 / 残り 15うち元が不明 累計 4 / 残り 3',
      '外部 (貼り付け・ドロップ) 累計 30 / 残り 25',
    ]);
  });

  it('names the copies whose original is from outside even when there is none, and an unknown original only when there is one', () => {
    const none = { inserted: 0, remaining: 0 };
    render({ characterOrigins: { ...ORIGINS, internalCopySources: { external: none, unknown: none } } });
    const copySources = [...content().querySelectorAll<HTMLElement>('[data-copy-source]')];
    expect(copySources.map((el) => [el.dataset.copySource, el.dataset.inserted, el.dataset.remaining])).toEqual([
      ['external', '0', '0'],
    ]);
  });

  it('says that they could not be counted, without any origin or count, when they do not add up to the answer', () => {
    render({ characterOrigins: null });
    const section = document.getElementById('recorded-character-origins')!;
    expect(section.dataset.state).toBe('not-counted');
    expect(text(section)).toBe(t('operations.originsNotCounted'));
    expect(originStats()).toHaveLength(0);
  });
});

describe('the recorded operations card (#1145)', () => {
  it('shows the characters per cause and per origin, and what was replaced with what', () => {
    render({
      editCauses: [
        { kind: 'type', edits: 7, insertedChars: 7 },
        { kind: 'replaceAll', edits: 2, insertedChars: 4 },
      ],
      replacementSources: [{ source: 'pasted', edits: 2, insertedChars: 4 }],
      findReplace: [searched('a'), replaced({ matchCase: true })],
    });

    expect(card().dataset.state).toBe('available');
    expect(card().style.display).not.toBe('none');
    const causes = [...content().querySelectorAll<HTMLElement>('[data-edit-kind]')];
    expect(causes.map((el) => [el.dataset.editKind, el.dataset.edits, el.dataset.chars, text(el)])).toEqual([
      ['type', '7', '7', '打鍵 7 件 / +7 文字'],
      ['replaceAll', '2', '4', 'すべて置換 2 件 / +4 文字'],
    ]);
    expect(text(content().querySelector('.process-stat[data-replacement-source="pasted"]')!)).toBe(
      '外部から貼り付け・ドロップした文字 2 件 / +4 文字'
    );
    expect(items().map(text)).toEqual([
      '検索 a (打った文字) #8',
      '置換 a (打った文字) → xy (外部から貼り付け・ドロップした文字) 2 か所 / 大文字と小文字を区別 #9',
    ]);
    expect(items()[1]!.dataset).toMatchObject({
      action: 'replace',
      eventIndex: '9',
      querySource: 'typed',
      replacementSource: 'pasted',
      matchCount: '2',
      truncated: 'false',
    });
    expect(badge()).toBe('9 件');
    // 件数は記録の量で、検査に通ったことではない
    expect(badgeElement().className).toBe('result-card-badge pending');
  });

  it('asks the seek bar to jump to the event of a replacement', () => {
    render({ findReplace: [replaced()] });
    const jumps: unknown[] = [];
    const listen = (event: Event): void => void jumps.push((event as CustomEvent<unknown>).detail);
    document.addEventListener('verify:seek-to-event', listen);
    items()[0]!.querySelector<HTMLButtonElement>('button')!.click();
    document.removeEventListener('verify:seek-to-event', listen);
    expect(jumps).toEqual([{ eventIndex: 9 }]);
  });

  it('counts the failed screenshots with their reasons and shows when the environment was last checked', () => {
    render({
      screenshotFailures: {
        count: 3,
        reasons: [
          { reason: 'frame-unavailable', count: 1 },
          { reason: 'share-ended', count: 2 },
        ],
      },
      lastEnvironmentProbe: { eventIndex: 40, elapsedMs: 245_000, trigger: 'visible', status: 'failed' },
    });

    const failures = document.getElementById('recorded-screenshot-failures')!;
    expect(failures.dataset.count).toBe('3');
    expect(text(failures)).toBe('撮影の失敗 3 回 (画面の画像を取れなかった 1 / 画面共有が終わっていた 2)');
    const probe = document.getElementById('recorded-last-probe')!;
    expect(probe.dataset).toMatchObject({ status: 'failed', trigger: 'visible', eventIndex: '40' });
    expect(text(probe)).toBe('実行環境の最後の確認 開始から 4m 05s / 画面に戻ったとき / 確認できなかった');
  });

  it('shows which typing aids the editor declared as off (#1315)', () => {
    const typingAssist = { probes: 2, unreadable: 0, completion: 'off', brackets: 'on', indent: 'mixed' } as const;
    new RecordedOperationsCard().render({ ...NOTHING_RECORDED, typingAssist });

    const assist = document.getElementById('recorded-typing-assist')!;
    expect(assist.dataset).toMatchObject({ state: 'recorded', completion: 'off', brackets: 'on', indent: 'mixed' });
    expect(text(assist)).toBe(
      '入力の補助 補完: 切ってあった / 括弧の自動閉じ: 使えた / 自動インデント: 途中で変わった'
    );
  });

  it('says that the version does not record them, without any count, for a proof of an earlier version', () => {
    new RecordedOperationsCard().render({ status: 'not-recorded-by-spec' });
    expect(card().dataset.state).toBe('not-recorded-by-spec');
    expect(badge()).toBe('この版では記録しない');
    expect(text(content())).toBe(t('operations.notRecordedBySpec'));
    expect(content().querySelectorAll('.process-stat, .recorded-operation, .result-row')).toHaveLength(0);
  });

  it('says only that the check did not pass when the chain is broken', () => {
    render({ findReplace: [replaced()] });
    new RecordedOperationsCard().render({ status: 'chain-check-failed' });
    expect(card().dataset.state).toBe('chain-check-failed');
    expect(text(content())).toBe('ハッシュチェーンの検査を通らなかったため、操作の記録は表示しません。');
  });

  it('says "no record" for each part that a typing-proof@2 proof does not hold', () => {
    render({});
    expect(badge()).toBe('記録なし');
    expect(text(content()).match(/記録なし/g)).toHaveLength(6);
    expect(text(content())).not.toMatch(/\d/);
  });

  it('calls a cause, an origin and a match count that could not be decided unknown', () => {
    render({
      editCauses: [{ kind: 'unknown', edits: 1, insertedChars: 3 }],
      findReplace: [replaced({ replacementSource: 'unknown', matchCount: null })],
    });
    expect(text(content().querySelector('[data-edit-kind="unknown"]')!)).toBe('不明 1 件 / +3 文字');
    expect(items()[0]!.dataset.matchCount).toBe('unknown');
    expect(text(items()[0]!)).toBe('置換 a (打った文字) → xy (出どころは不明) 一致した数は不明 #9');
  });

  it('shows a replacement without its record as a gap, in the badge and with the place of its edits', () => {
    render({ unrecordedReplacements: [{ eventIndexes: [12, 13] }] });
    expect(badge()).toBe('内容の記録が無い置換 1 件');
    expect(items().map((el) => [el.dataset.action, el.dataset.edits, text(el)])).toEqual([
      ['unrecorded', '2', '置換 何を何に置き換えたかの記録がありません (編集 2 件) #12'],
    ]);
  });

  it('renders the text entered by the author as text, never as HTML', () => {
    const html = '<img src=x onerror=alert(1)>"\'&amp;';
    render({ findReplace: [searched(html), replaced({ replacement: { text: html, length: 40, truncated: true } })] });
    expect(content().querySelector('img')).toBeNull();
    expect([...content().querySelectorAll('.recorded-text')].map((el) => el.textContent)).toEqual([html, 'a', html]);
  });

  it('tells how much of a long text was recorded, and an empty replacement from a missing one', () => {
    const query = { text: 'b'.repeat(1_000), length: 1_234, truncated: true };
    render({ findReplace: [replaced({ query, replacement: { text: '', length: 0, truncated: false } })] });
    expect(items()[0]!.dataset.truncated).toBe('true');
    expect(text(items()[0]!)).toContain('(打った文字 / 記録は先頭の 1,000 文字だけ。元は 1,234 文字)');
    expect(text(items()[0]!)).toContain('→ (空) (');
  });

  it.each(['ja', 'en'] as const)(
    'has a word for every value and no word that suggests misconduct in any state (%s)',
    (locale) => {
      getI18n().setLocale(locale);
      const { EDIT_KINDS_V2, TEXT_SOURCES_V2, SCREENSHOT_FAILURE_REASONS_V2, PROBE_TRIGGERS_V2, PROBE_STATUSES_V2 } =
        typingProofV2;
      const states: RecordedOperations[] = [
        { status: 'not-recorded-by-spec' },
        { status: 'chain-check-failed' },
        NOTHING_RECORDED,
        { ...NOTHING_RECORDED, characterOrigins: null },
        {
          ...NOTHING_RECORDED,
          characterOrigins: {
            ...ORIGINS,
            origins: CHARACTER_ORIGINS.map((origin) => ({ origin, inserted: 1, remaining: 1 })),
          },
          editCauses: EDIT_KINDS_V2.map((kind) => ({ kind, edits: 1, insertedChars: 1 })),
          replacementSources: TEXT_SOURCES_V2.map((source) => ({ source, edits: 1, insertedChars: 1 })),
          findReplace: [
            searched('a', { regex: true, matchCase: true, wholeWord: true }),
            replaced({ preserveCase: true, matchCount: null, replacement: { text: 'x', length: 2, truncated: true } }),
            replaced({ replacement: { text: '', length: 0, truncated: false } }),
          ],
          unrecordedReplacements: [{ eventIndexes: [12] }],
          screenshotFailures: {
            count: 4,
            reasons: SCREENSHOT_FAILURE_REASONS_V2.map((reason) => ({ reason, count: 1 })),
          },
        },
        ...(['on', 'off', 'mixed', 'unknown'] as const).map((state) => ({
          ...NOTHING_RECORDED,
          typingAssist: { probes: 1, unreadable: 0, completion: state, brackets: state, indent: state },
        })),
        ...PROBE_TRIGGERS_V2.flatMap((trigger) =>
          PROBE_STATUSES_V2.map((status) => ({
            ...NOTHING_RECORDED,
            lastEnvironmentProbe: { eventIndex: 1, elapsedMs: 0, trigger, status },
          }))
        ),
      ];
      const texts = states.map((state) => {
        new RecordedOperationsCard().render(state);
        return `${badge()} ${text(content())}`;
      });
      // 翻訳の抜けはキーのまま (`operations.…`)、置き換えの抜けは `${…}` で出る
      expect(texts.filter((found) => /operations\.|\$\{/.test(found) || ACCUSING.test(found))).toEqual([]);
    }
  );
});

describe('the recorded operations card in the result panel (#1145)', () => {
  const resultData = (recordedOperations?: RecordedOperations): ResultData => ({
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
    ...(recordedOperations ? { recordedOperations } : {}),
  });

  it('disappears with its contents when the next proof was not checked, instead of keeping the previous records', () => {
    const panel = new ResultPanel();
    panel.render(resultData({ ...NOTHING_RECORDED, findReplace: [replaced()] }));
    expect([card().style.display, items().length]).toEqual(['', 1]);
    panel.render(resultData());
    panel.stopProgressTimer();
    expect(card().style.display).toBe('none');
    expect(card().dataset.state).toBeUndefined();
    expect(items()).toHaveLength(0);
  });
});
