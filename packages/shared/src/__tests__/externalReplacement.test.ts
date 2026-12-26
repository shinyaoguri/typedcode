/**
 * 外部から貼った文字列での検索・置換を、外部からの貼り付けと同じに扱うことのテスト (#1143、ADR-0069 決定 3)。
 *
 * typing-proof@2 は、置換欄に貼った時点ではなく、置換でコードに入った時点の編集 (`edit.replacementSource`) で判断する。
 * Pure Typing・外部入力の見どころ・編集の根拠の量・分析の所見の 4 つが、同じ判定 (`isExternalReplacement`) を使う。
 */

import { describe, expect, it } from 'vitest';
import { runAnalysis, summarizeProcess } from '../index.js';
import { pureTypingAnalyzer } from '../analysis/analyzers/pureTypingAnalyzer.js';
import type { TextSourceV2 } from '../specs/typingProofV2/constants.js';
import { evaluatePureTyping } from '../typingProof/structuralEdit.js';
import type { AnalysisInput } from '../analysis/types.js';
import type { ExportedProof, StoredEvent } from '../types.js';
import { V2Recorder } from './fixtures/typingProofV2Fixtures.js';

/** `a` を 2 か所打ってから、`a` を `xy` へすべて置換した記録。置換の編集は 2 件で、入る文字は 4 文字 */
function replaced(source: TextSourceV2, { recorded = true }: { recorded?: boolean } = {}) {
  const recorder = new V2Recorder();
  recorder.language('c');
  recorder.type('a = a;\n').advance(500);
  const { eventIndexes } = recorder.replaceAll('a', 'xy', { source, recorded });
  return { events: recorder.events as unknown as StoredEvent[], eventIndexes, recorder };
}

describe('replacing code with text that came from outside (#1143)', () => {
  it.each(['pasted', 'mixed'] as const)('drops Pure Typing when the replacement text is %s', (source) => {
    expect(evaluatePureTyping(replaced(source).events).isPureTyping).toBe(false);
  });

  it.each(['typed', 'internal', 'unknown'] as const)(
    'keeps Pure Typing when the replacement text is %s, as a hand-typed replacement always did',
    (source) => {
      expect(evaluatePureTyping(replaced(source).events).isPureTyping).toBe(true);
    }
  );

  it('decides from the edits alone, so a missing replacePerformed record does not hide the external text', () => {
    expect(evaluatePureTyping(replaced('pasted', { recorded: false }).events).isPureTyping).toBe(false);
  });

  it('leaves the bulk insert count unchanged, because the verifier compares it with the declared value', () => {
    const count = (source: TextSourceV2) =>
      evaluatePureTyping(replaced(source).events).suspiciousBulkInsertEventIndexes.length;
    expect([count('pasted'), count('typed')]).toEqual([2, 2]);
  });

  it('reports one external input per replaced place with the characters that entered the code', () => {
    const { events, eventIndexes } = replaced('pasted');
    const summary = summarizeProcess(events);
    const external = summary.moments.filter((moment) => moment.kind === 'external-input');
    expect(summary.externalInputCount).toBe(2);
    expect(external.map(({ fromEventIndex, value }) => [fromEventIndex, value])).toEqual(
      eventIndexes.map((index) => [index, 2])
    );
  });

  it('reports no external input for a replacement typed by hand', () => {
    expect(summarizeProcess(replaced('typed').events).externalInputCount).toBe(0);
  });
});

describe('the analysis of an external replacement in a typing-proof@2 proof (#1143)', () => {
  const analyze = (source: TextSourceV2) => {
    const { events, recorder } = replaced(source);
    const input = {
      proof: recorder.exportProof() as unknown as ExportedProof,
      verification: { isPureTyping: evaluatePureTyping(events).isPureTyping },
    } as AnalysisInput;
    return runAnalysis(input, [pureTypingAnalyzer]);
  };

  it('points at every replaced place as an external paste', async () => {
    const report = await analyze('pasted');
    expect(report.signals.map((signal) => signal.summaryParams)).toEqual([{ paste: 2, drop: 0, bulk: 0 }]);
    expect(report.signals[0]!.evidence.map((e) => e.fromEventIndex)).toEqual(replaced('pasted').eventIndexes);
  });

  it('counts the replaced characters as recorded separately instead of as editor assistance', async () => {
    const separately = async (source: TextSourceV2) =>
      (await analyze(source)).coverage!.editEvidence.recordedSeparatelyChars;
    expect([await separately('pasted'), await separately('typed')]).toEqual([4, 0]);
  });
});

describe('an edit written into an event whose hash does not cover it (#1143)', () => {
  // legacy 1.2.0 と typing-proof@2 のイベントは必ず `posw` を持ち、`edit` は hash の対象に無い。書き足しても検証は通る
  const withPosw = (events: StoredEvent[]): StoredEvent[] =>
    events.map((event) => ({
      ...event,
      posw: { iterations: 1000, nonce: '', intermediateHash: '', computeTimeMs: 0 },
    }));

  it('does not change Pure Typing of a proof that carries PoSW', () => {
    expect(evaluatePureTyping(withPosw(replaced('pasted').events)).isPureTyping).toBe(true);
  });

  it('never reaches the analyzers of a proof that carries PoSW', async () => {
    const events = withPosw(replaced('pasted').events);
    const seen: unknown[] = [];
    await runAnalysis({ proof: { proof: { events } }, verification: {} } as unknown as AnalysisInput, [
      {
        id: 'spy',
        version: '1',
        analyze: ({ proof }) => {
          seen.push(...proof.proof.events.filter((event) => 'edit' in event));
          return [];
        },
      },
    ]);
    expect(seen).toEqual([]);
  });
});
