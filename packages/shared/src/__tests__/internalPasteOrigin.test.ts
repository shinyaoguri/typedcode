/**
 * 内部貼り付けの記録はあるが、この証明だけでは出所を確認できない挿入 (別のタブの自分のコードなど) の区別。
 *
 * editor は貼り付けを「貼ったことの記録」と「実際の挿入」の 2 件で残す。1 つの証明には 1 つのタブしか無いので、別のタブから
 * 貼った文字列は再生しても見つからない。Pure Typing と外部入力の件数は変えずに、理由だけを分けることをここで固定する。
 * 内部という記録は editor の申告なので、それだけで「確認済み」にも、後の無関係な挿入の言い訳にもしない。
 */

import { describe, expect, it } from 'vitest';
import { inputOriginOf, runAnalysis, summarizeProcess } from '../index.js';
import { pureTypingAnalyzer } from '../analysis/analyzers/pureTypingAnalyzer.js';
import type { AnalysisInput } from '../analysis/types.js';
import type { EditKindV2 } from '../specs/typingProofV2/constants.js';
import { evaluatePureTyping } from '../typingProof/structuralEdit.js';
import type { InputType, StoredEvent } from '../types.js';

type Spec = 'typing-proof@1' | 'typing-proof@2';
const SPECS: readonly Spec[] = ['typing-proof@1', 'typing-proof@2'];

const TWO_LINES = 'int a;\nint b;';
const OTHER_LINES = 'int x;\nint y;';
const LONG_LINE = `int z = ${'1 + '.repeat(40)}1;`;

/** 1 つのタブの記録。`typing-proof@1` のイベントは `posw` を、`typing-proof@2` のイベントは編集の原因 `edit` を持つ */
class Tab {
  readonly events: StoredEvent[] = [];
  private content = '';
  private group = 0;

  constructor(private readonly spec: Spec = 'typing-proof@1') {}

  record(type: StoredEvent['type'], fields: Partial<StoredEvent> = {}, kind?: EditKindV2): this {
    const edit = kind ? { kind, group: this.group++, replacementSource: null } : null;
    this.events.push({
      sequence: this.events.length,
      timestamp: this.events.length * 100,
      type,
      inputType: null,
      data: null,
      rangeOffset: null,
      rangeLength: null,
      ...fields,
      ...(this.spec === 'typing-proof@1' ? { posw: { iterations: 1000 } } : { edit }),
    } as unknown as StoredEvent);
    return this;
  }

  /** 末尾に入る挿入 1 件 (`replacing` = 末尾の何文字を置き換えるか) */
  insert(data: string, kind: EditKindV2, inputType: InputType, replacing = 0): this {
    const rangeOffset = this.content.length - replacing;
    this.content = this.content.slice(0, rangeOffset) + data;
    return this.record('contentChange', { inputType, data, rangeOffset, rangeLength: replacing }, kind);
  }

  type(text: string): this {
    for (const key of text) this.insert(key, 'type', key === '\n' ? 'insertLineBreak' : 'insertText');
    return this;
  }

  copy(text: string): this {
    return this.record('copyOperation', { data: text });
  }

  /** 内部貼り付けの記録 (範囲が無く、本文は変えない) */
  internalPasteRecord(text: string): this {
    return this.record(
      'contentChange',
      { inputType: 'insertFromInternalPaste', data: text, rangeLength: text.length },
      'unknown'
    );
  }

  externalPasteRecord(text: string): this {
    return this.record('externalInput', { inputType: 'insertFromPaste', data: text, rangeLength: text.length });
  }

  /** 複数行をまとめて入れる挿入。既定の原因は貼り付け */
  bulk(text: string, kind: EditKindV2 = 'paste'): this {
    return this.insert(text, kind, 'insertParagraph');
  }

  /** 同じタブでコピーした文字列の貼り付け */
  pasteOwn(text: string): this {
    return this.copy(text).internalPasteRecord(text).bulk(text);
  }

  /** 別のタブでコピーした文字列の貼り付け (コピーの記録は、このタブの証明には無い) */
  pasteFromAnotherTab(text: string): this {
    return this.internalPasteRecord(text).bulk(text);
  }

  pasteFromOutside(text: string): this {
    return this.externalPasteRecord(text).bulk(text);
  }

  externalMomentIndexes(): number[] {
    const external = summarizeProcess(this.events).moments.filter(({ kind }) => kind === 'external-input');
    return external.map(({ fromEventIndex }) => fromEventIndex);
  }

  summary() {
    const { externalInputCount, unverifiedInternalPasteCount, verifiedInternalPasteCount, inputOrigin } =
      summarizeProcess(this.events);
    return {
      pureTyping: evaluatePureTyping(this.events).isPureTyping,
      external: externalInputCount,
      unverified: unverifiedInternalPasteCount,
      verified: verifiedInternalPasteCount,
      origin: inputOrigin,
    };
  }
}

describe.each(SPECS)('the origin of a multi-line paste in a %s proof', (spec) => {
  const tab = () => new Tab(spec);

  it('is verified when the text was copied in the same tab', () => {
    expect(tab().type(TWO_LINES).pasteOwn(TWO_LINES).summary()).toEqual({
      pureTyping: true,
      external: 0,
      unverified: 0,
      verified: 1,
      origin: 'pure-typing',
    });
  });

  it('is unverified, not external, when only the internal paste record vouches for it', () => {
    expect(tab().pasteFromAnotherTab(TWO_LINES).summary()).toEqual({
      pureTyping: false,
      external: 1,
      unverified: 1,
      verified: 0,
      origin: 'unverified-internal-paste',
    });
  });

  it('is external when an external paste was recorded', () => {
    expect(tab().pasteFromOutside(TWO_LINES).summary()).toEqual({
      pureTyping: false,
      external: 2,
      unverified: 0,
      verified: 0,
      origin: 'external',
    });
  });

  it('is mixed when the tab holds both an unverified internal paste and an external paste', () => {
    expect(tab().pasteFromAnotherTab(TWO_LINES).pasteFromOutside(OTHER_LINES).summary()).toMatchObject({
      external: 3,
      unverified: 1,
      origin: 'mixed',
    });
  });

  it('is external for a bulk insertion with no paste record at all', () => {
    expect(tab().bulk(TWO_LINES, 'unknown').summary()).toMatchObject({
      external: 1,
      unverified: 0,
      origin: 'external',
    });
  });
});

// 改行の無い複数文字の挿入を、editor は禁止された種類 (insertReplacementText) で残す
describe.each(SPECS)('the origin of a pasted line over the completion limit in a %s proof', (spec) => {
  const insertLongLine = (tab: Tab) => tab.insert(LONG_LINE, 'paste', 'insertReplacementText');
  const pasteLongLine = (tab: Tab) => insertLongLine(tab.internalPasteRecord(LONG_LINE));
  const pasteFromOutside = (tab: Tab) => insertLongLine(tab.externalPasteRecord(LONG_LINE));
  const typedAndCopied = () => new Tab(spec).type(LONG_LINE).copy(LONG_LINE);

  it('is not counted as external input when the line was copied in the same tab', () => {
    expect(pasteLongLine(typedAndCopied()).summary()).toEqual({
      pureTyping: true,
      external: 0,
      unverified: 0,
      verified: 1,
      origin: 'pure-typing',
    });
  });

  it('is not listed among the external-input moments when the line was copied in the same tab', () => {
    expect(pasteLongLine(typedAndCopied()).externalMomentIndexes()).toEqual([]);
  });

  it('is counted once and listed as a moment when the proof does not hold the line', () => {
    const tab = pasteLongLine(new Tab(spec));
    expect(tab.summary()).toMatchObject({ pureTyping: false, external: 1, unverified: 1 });
    expect(tab.externalMomentIndexes()).toEqual([1]);
  });

  it('is counted when only a copy record without the text in the document vouches for it', () => {
    expect(pasteLongLine(new Tab(spec).copy(LONG_LINE)).summary()).toMatchObject({ pureTyping: false, external: 1 });
  });

  it.each<InputType>(['insertFromPaste', 'insertFromDrop', 'insertFromYank', 'insertFromPasteAsQuotation'])(
    'is counted for %s even though the proof holds the line',
    (inputType) => {
      const tab = typedAndCopied();
      const index = tab.events.length;
      tab.insert(LONG_LINE, 'paste', inputType);
      expect(tab.summary().external).toBe(1);
      expect(tab.externalMomentIndexes()).toEqual([index]);
    }
  );

  it('keeps the record of an external paste counted even though the proof holds the line', () => {
    const tab = typedAndCopied().externalPasteRecord(LONG_LINE);
    expect(tab.summary()).toMatchObject({ pureTyping: false, external: 1, origin: 'external' });
  });

  it('is counted in full for each of two external pastes of the same line', () => {
    const tab = pasteFromOutside(pasteFromOutside(new Tab(spec)));
    expect(tab.summary().external).toBe(4);
  });

  it('is counted in full for an external paste of a line that was also typed here', () => {
    expect(pasteFromOutside(new Tab(spec).type(LONG_LINE)).summary().external).toBe(2);
  });

  it('is counted at every cursor of an external paste', () => {
    const tab = insertLongLine(pasteFromOutside(new Tab(spec)));
    expect(tab.summary().external).toBe(3);
  });

  it('stays in the recomputed bulkInsertEvents of a proof that holds the line', () => {
    const tab = pasteLongLine(typedAndCopied());
    expect(evaluatePureTyping(tab.events).suspiciousBulkInsertEventIndexes).toEqual([tab.events.length - 1]);
  });
});

describe('which insertion an internal paste record explains', () => {
  it('explains one insertion, so a second bulk insertion after it stays external', () => {
    expect(new Tab().pasteFromAnotherTab(TWO_LINES).bulk(OTHER_LINES).summary()).toMatchObject({
      external: 2,
      unverified: 1,
      origin: 'mixed',
    });
  });

  it('does not explain an insertion of another text', () => {
    expect(new Tab().internalPasteRecord(TWO_LINES).bulk(OTHER_LINES).summary().origin).toBe('external');
  });

  it('does not explain the same text inserted after another edit came first', () => {
    expect(new Tab().internalPasteRecord(TWO_LINES).type('x').bulk(TWO_LINES).summary().origin).toBe('external');
  });

  it('gives way to an external paste record of the same text that came later', () => {
    const tab = new Tab().internalPasteRecord(TWO_LINES).pasteFromOutside(TWO_LINES);
    expect(tab.summary()).toMatchObject({ unverified: 0, origin: 'external' });
  });

  it('survives events that do not insert text between the record and the insertion', () => {
    const tab = new Tab().internalPasteRecord(TWO_LINES).record('keyUp').record('mousePositionChange').bulk(TWO_LINES);
    expect(tab.summary().origin).toBe('unverified-internal-paste');
  });

  it('does not explain an insertion that was itself recorded as an external paste', () => {
    const tab = new Tab().internalPasteRecord(TWO_LINES).insert(TWO_LINES, 'paste', 'insertFromPaste');
    expect(tab.summary().origin).toBe('external');
  });

  it('matches a clipboard text with CRLF to an insertion that the editor normalized to LF', () => {
    const tab = new Tab().internalPasteRecord(TWO_LINES.replaceAll('\n', '\r\n')).bulk(TWO_LINES);
    expect(tab.summary().origin).toBe('unverified-internal-paste');
  });

  it.each<[EditKindV2, string]>([
    ['paste', 'unverified-internal-paste'],
    ['unknown', 'unverified-internal-paste'],
    ['suggest', 'external'],
    ['inlineCompletion', 'external'],
    ['program', 'external'],
  ])('reads a typing-proof@2 insertion whose recorded cause is %s as %s', (kind, origin) => {
    const tab = new Tab('typing-proof@2').internalPasteRecord(TWO_LINES).bulk(TWO_LINES, kind);
    expect(tab.summary().origin).toBe(origin);
  });

  it('ignores a cause written into a proof whose hashes do not cover it', () => {
    const { events } = new Tab('typing-proof@2').internalPasteRecord(TWO_LINES).bulk(TWO_LINES, 'suggest');
    const withPosw = events.map((event) => ({ ...event, posw: { iterations: 1000 } }) as unknown as StoredEvent);
    expect(summarizeProcess(withPosw).inputOrigin).toBe('unverified-internal-paste');
  });
});

describe('what counts as a verified internal paste', () => {
  it('never takes the record alone, even when a short paste keeps Pure Typing', () => {
    const tab = new Tab().internalPasteRecord('int a;').insert('int a;', 'paste', 'insertReplacementText');
    expect(tab.summary()).toMatchObject({ pureTyping: true, verified: 0 });
  });

  it('counts a pasted line break that was copied in the same tab', () => {
    const tab = new Tab().type(TWO_LINES).copy('\n').internalPasteRecord('\n').insert('\n', 'paste', 'insertLineBreak');
    expect(tab.summary().verified).toBe(1);
  });

  it('counts a paste at two cursors once', () => {
    expect(new Tab().type(TWO_LINES).pasteOwn(TWO_LINES).bulk(TWO_LINES).summary().verified).toBe(1);
  });

  it('does not let the first cursor of an unverified paste vouch for the second', () => {
    const tab = new Tab().pasteFromAnotherTab(TWO_LINES).bulk(TWO_LINES);
    expect(tab.summary()).toMatchObject({ unverified: 1, verified: 0 });
  });
});

describe('agreement between the input origin and Pure Typing', () => {
  it.each<[string, Tab]>([
    ['nothing recorded', new Tab()],
    ['typing only', new Tab().type(TWO_LINES)],
    ['own paste', new Tab().type(TWO_LINES).pasteOwn(TWO_LINES)],
    ['paste from another tab', new Tab().pasteFromAnotherTab(TWO_LINES)],
    ['external paste', new Tab().pasteFromOutside(TWO_LINES)],
    ['short external paste', new Tab().externalPasteRecord('x').insert('x', 'paste', 'insertText')],
    ['divergent snapshot', new Tab().type('a').record('contentSnapshot', { data: TWO_LINES })],
    ['long line without a record', new Tab().type('a').insert(LONG_LINE, 'program', 'replaceContent', 1)],
  ])('holds for %s', (_name, tab) => {
    const { pureTyping, origin } = tab.summary();
    expect(origin === 'pure-typing').toBe(pureTyping);
  });

  it('names an unverified long line that replaced a selection although it is in no count', () => {
    const tab = new Tab().type('a').internalPasteRecord(LONG_LINE).insert(LONG_LINE, 'paste', 'replaceContent', 1);
    expect(tab.summary()).toEqual({
      pureTyping: false,
      external: 0,
      unverified: 0,
      verified: 0,
      origin: 'unverified-internal-paste',
    });
  });

  it('keeps an unrecorded long line visible next to an unverified internal paste', () => {
    const tab = new Tab().pasteFromAnotherTab(TWO_LINES).insert(LONG_LINE, 'program', 'replaceContent', 1);
    expect(tab.summary()).toMatchObject({ external: 1, unverified: 1, origin: 'mixed' });
  });
});

describe('the moment of an unverified internal paste', () => {
  it('stays an external-input moment and carries a mark that tells it apart', () => {
    const { events } = new Tab().pasteFromAnotherTab(TWO_LINES).pasteFromOutside(OTHER_LINES);
    const moments = summarizeProcess(events).moments.filter(({ kind }) => kind === 'external-input');
    expect(moments.map(({ fromEventIndex, unverifiedInternalPaste }) => [fromEventIndex, unverifiedInternalPaste])) //
      .toEqual([
        [1, true],
        [2, undefined],
        [3, undefined],
      ]);
  });
});

describe('inputOriginOf', () => {
  it('follows the verifier when it says Pure Typing', () => {
    expect(inputOriginOf(true, { inputOrigin: 'external' })).toBe('pure-typing');
  });

  it('falls back to external when the summary names no reason', () => {
    expect([inputOriginOf(false, undefined), inputOriginOf(false, { inputOrigin: 'pure-typing' })]).toEqual([
      'external',
      'external',
    ]);
  });
});

const signalOf = async (tab: Tab) => {
  const input = { proof: { proof: { events: tab.events } }, verification: { isPureTyping: false } };
  const { signals } = await runAnalysis(input as unknown as AnalysisInput, [pureTypingAnalyzer]);
  return signals[0]!;
};

describe('the analysis signal for an unverified internal paste', () => {
  it('describes it without calling it external input', async () => {
    const signal = await signalOf(new Tab().pasteFromAnotherTab(TWO_LINES));
    expect(signal).toMatchObject({
      summaryKey: 'analysis.summary.unverifiedInternalPaste',
      summaryParams: { paste: 0, drop: 0, bulk: 1, unverifiedInternalPaste: 1 },
      evidence: [{ fromEventIndex: 1, note: 'multiline-bulk:insertParagraph:unverified-internal-paste' }],
    });
    expect(signal.summary).toContain('cannot be verified from this proof alone');
    expect(signal.summary).not.toMatch(/external/i);
  });

  it('counts a long single line from another tab among the unverified pastes', async () => {
    const tab = new Tab().internalPasteRecord(LONG_LINE).insert(LONG_LINE, 'paste', 'insertReplacementText');
    expect((await signalOf(tab)).summaryParams).toEqual({ paste: 1, drop: 0, bulk: 0, unverifiedInternalPaste: 1 });
  });

  it('names both when an external paste is recorded too', async () => {
    const signal = await signalOf(new Tab().pasteFromAnotherTab(TWO_LINES).pasteFromOutside(OTHER_LINES));
    expect(signal.summaryKey).toBe('analysis.summary.externalInputAndUnverifiedInternalPaste');
    expect(signal.summary).toContain('External input present: 1 paste, 0 drop, 2 bulk insertion(s)');
    expect(signal.summary).toContain('1 recorded as internal paste');
  });

  it('leaves the signal of an external paste as it was', async () => {
    expect(await signalOf(new Tab().pasteFromOutside(TWO_LINES))).toMatchObject({
      summary: 'External input present: 1 paste, 0 drop, 1 bulk insertion(s)',
      summaryKey: 'analysis.summary.externalInput',
      summaryParams: { paste: 1, drop: 0, bulk: 1 },
    });
  });

  it('keeps the score and the severity of a bulk insertion', async () => {
    const [unverified, unrecorded] = await Promise.all([
      signalOf(new Tab().pasteFromAnotherTab(TWO_LINES)),
      signalOf(new Tab().bulk(TWO_LINES)),
    ]);
    const rating = ({ score, confidence, severity }: typeof unverified) => ({ score, confidence, severity });
    expect(rating(unverified)).toEqual(rating(unrecorded));
  });
});

describe('the analysis signal next to a paste of the own long line', () => {
  const insertLongLine = (tab: Tab) => tab.insert(LONG_LINE, 'paste', 'insertReplacementText');
  const ownLongLine = () => insertLongLine(new Tab().type(LONG_LINE).copy(LONG_LINE).internalPasteRecord(LONG_LINE));
  const countsOf = async (tab: Tab) => {
    const { paste, drop, bulk } = (await signalOf(tab)).summaryParams as Record<string, number>;
    return { signal: paste! + drop! + bulk!, summary: tab.summary().external };
  };

  it.each<[string, Tab, number]>([
    ['two lines from outside', ownLongLine().pasteFromOutside(TWO_LINES), 2],
    ['the same line from outside', insertLongLine(ownLongLine().externalPasteRecord(LONG_LINE)), 2],
    ['two lines from another tab', ownLongLine().pasteFromAnotherTab(TWO_LINES), 1],
  ])('counts as many insertions as the process summary after %s', async (_name, tab, count) => {
    expect(await countsOf(tab)).toEqual({ signal: count, summary: count });
  });

  it('gives no evidence for the own line', async () => {
    const tab = ownLongLine();
    const own = tab.events.length - 1;
    const { evidence } = await signalOf(tab.pasteFromOutside(TWO_LINES));
    expect(evidence.map(({ fromEventIndex }) => fromEventIndex)).toEqual([own + 1, own + 2]);
  });

  it('leaves the signal of a long line from outside as it was', async () => {
    expect(await signalOf(insertLongLine(new Tab().externalPasteRecord(LONG_LINE)))).toMatchObject({
      summaryParams: { paste: 2, drop: 0, bulk: 0 },
      evidence: [
        { fromEventIndex: 0, note: 'insertFromPaste' },
        { fromEventIndex: 1, note: 'insertReplacementText' },
      ],
    });
  });
});
