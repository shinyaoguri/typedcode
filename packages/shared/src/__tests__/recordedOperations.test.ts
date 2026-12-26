/**
 * typing-proof@2 で増えた記録の要約 `summarizeRecordedOperations` のテスト (#1145)。
 *
 * proof は小さな記録器 (`V2Recorder`) で作り、仕様別の入口 `verifyProofBySpec` に通した結果から要約する (アプリと同じ順)。
 * 見るのは、数え方が `summarizeProcess` と揃うこと・記録の有無を 4 つに分けること・検索語と置換の文字列が Tier A・S
 * (ADR-0024) の出力に出ないこと。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildAnalysisBundle,
  deriveAssurance,
  projectSpecResult,
  runAnalysis,
  summarizeProcess,
  summarizeRecordedOperations,
  toAggregateBundle,
  verifyProofBySpec,
  type AvailableRecordedOperations,
  type RecordedOperations,
  type SpecVerificationContext,
} from '../index.js';
import { truncateRecordedTextV2 } from '../specs/typingProofV2/events.js';
import type { ExportedProof, StoredEvent } from '../types.js';
import { createTestKeys, testContext, type TestKeys } from './fixtures/recordedProofFixtures.js';
import { V2Recorder } from './fixtures/typingProofV2Fixtures.js';

// happy-dom の URL は file: を扱えないので、パスは node:path で組み立てる
const FROZEN = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'frozen-proofs');
const frozen = (name: string): unknown => JSON.parse(readFileSync(join(FROZEN, name), 'utf-8'));

let keys: TestKeys;
beforeAll(async () => {
  keys = await createTestKeys();
});

/** proof のイベント (検証した後なので形を信じる) */
const eventsOf = (proof: unknown): StoredEvent[] => (proof as { proof: { events: StoredEvent[] } }).proof.events;
const contentOf = (proof: unknown): string => (proof as { content: string }).content;

async function verify(proof: unknown, overrides: Partial<SpecVerificationContext> = {}) {
  const verification = await verifyProofBySpec(proof, testContext(keys, { mode: 'fast', ...overrides }));
  return { verification, chainValid: projectSpecResult({ proof, events: [], spec: verification }).result.chainValid };
}

/** アプリと同じ順に、検証してから要約する */
async function summarize(
  proof: unknown,
  overrides: Partial<SpecVerificationContext> = {}
): Promise<RecordedOperations | null> {
  const { verification, chainValid } = await verify(proof, overrides);
  const declared = verification.support.status === 'supported' ? eventsOf(proof) : [];
  return summarizeRecordedOperations({ verification, chainValid, events: declared, content: contentOf(proof) });
}

/** 中身のある要約を取り出す (無ければテストを落とす) */
async function available(recorder: V2Recorder): Promise<AvailableRecordedOperations> {
  const summary = await summarize(recorder.exportProof());
  if (summary?.status !== 'available') throw new Error(`expected available, got ${JSON.stringify(summary)}`);
  return summary;
}

/** 言語だけを決めた、空の記録 */
function started(): V2Recorder {
  const recorder = new V2Recorder();
  recorder.language('c');
  return recorder;
}

/** `a = a;` を打つ */
function withCode(): V2Recorder {
  return started().type('a = a;\n').advance(500);
}

describe('what a typing-proof@2 proof recorded (#1145)', () => {
  it('splits the inserted characters by edit cause and lists what an external replace-all put in place of what', async () => {
    const recorder = withCode();
    recorder.replaceAll('a', 'xy', { source: 'pasted' });

    expect(await available(recorder)).toEqual({
      status: 'available',
      characterOrigins: {
        total: { inserted: 11, remaining: 9 },
        origins: [
          { origin: 'type', inserted: 7, remaining: 5 },
          { origin: 'external', inserted: 4, remaining: 4 },
        ],
        internalCopySources: { external: { inserted: 0, remaining: 0 }, unknown: { inserted: 0, remaining: 0 } },
      },
      editCauses: [
        { kind: 'type', edits: 7, insertedChars: 7 },
        { kind: 'replaceAll', edits: 2, insertedChars: 4 },
      ],
      replacementSources: [{ source: 'pasted', edits: 2, insertedChars: 4 }],
      findReplace: [
        {
          action: 'replace',
          eventIndex: 8,
          query: { text: 'a', length: 1, truncated: false },
          querySource: 'typed',
          regex: false,
          matchCase: true,
          wholeWord: false,
          replacement: { text: 'xy', length: 2, truncated: false },
          replacementSource: 'pasted',
          preserveCase: false,
          matchCount: 2,
        },
      ],
      unrecordedReplacements: [],
      screenshotFailures: { count: 0, reasons: [] },
      lastEnvironmentProbe: null,
      typingAssist: null,
    });
  });

  it('keeps the characters of an edit whose cause could not be decided apart as unknown', async () => {
    const recorder = withCode();
    recorder.change(0, 0, 'zzz', 'insertText', { kind: 'unknown', group: recorder.group(), replacementSource: null });
    expect((await available(recorder)).editCauses).toEqual([
      { kind: 'type', edits: 7, insertedChars: 7 },
      { kind: 'unknown', edits: 1, insertedChars: 3 },
    ]);
  });

  it('counts an internal paste once, not again for the audit event that does not change the document', async () => {
    const recorder = withCode();
    // editor は内部の貼り付けを、監査イベント (rangeOffset 無し・kind は unknown) と実際の挿入の 2 件で残す
    recorder.record({
      type: 'contentChange',
      inputType: 'insertFromInternalPaste',
      data: 'a = a;',
      rangeLength: 6,
      edit: { kind: 'unknown', group: recorder.group(), replacementSource: null },
    });
    recorder.change(7, 0, 'a = a;', 'insertFromInternalPaste', {
      kind: 'paste',
      group: recorder.group(),
      replacementSource: null,
    });
    expect((await available(recorder)).editCauses).toEqual([
      { kind: 'type', edits: 7, insertedChars: 7 },
      { kind: 'paste', edits: 1, insertedChars: 6 },
    ]);
  });

  it('adds up to the edits and the inserted characters of the process summary', async () => {
    const recorder = withCode();
    recorder.replaceAll('a', 'xy', { source: 'mixed' });
    recorder.change(0, 2, '', 'deleteContentBackward', {
      kind: 'delete',
      group: recorder.group(),
      replacementSource: null,
    });
    recorder.record({
      type: 'contentChange',
      inputType: 'insertFromInternalPaste',
      data: 'xy',
      rangeLength: 2,
      edit: { kind: 'unknown', group: recorder.group(), replacementSource: null },
    });
    const { editCauses } = await available(recorder);
    const total = (key: 'edits' | 'insertedChars') => editCauses.reduce((sum, cause) => sum + cause[key], 0);
    const process = summarizeProcess(eventsOf(recorder.exportProof()));
    expect([total('edits'), total('insertedChars')]).toEqual([process.contentChangeCount, process.insertedChars]);
  });

  it('keeps the original length of a text that the proof holds only in part', async () => {
    const recorder = withCode();
    const long = 'b'.repeat(1_234);
    recorder.record({
      type: 'searchPerformed',
      data: {
        query: truncateRecordedTextV2(long),
        querySource: 'unknown',
        regex: true,
        matchCase: false,
        wholeWord: true,
      },
    });
    expect((await available(recorder)).findReplace).toEqual([
      {
        action: 'search',
        eventIndex: 8,
        query: { text: long.slice(0, 1_000), length: 1_234, truncated: true },
        querySource: 'unknown',
        regex: true,
        matchCase: false,
        wholeWord: true,
      },
    ]);
  });

  it('points at the edits of a replacement that has no record of what was replaced, without failing the chain', async () => {
    const recorder = withCode();
    const { eventIndexes } = recorder.replaceAll('a', 'xy', { recorded: false });
    const summary = await available(recorder);
    expect(summary.unrecordedReplacements).toEqual([{ eventIndexes }]);
    expect(summary.findReplace).toEqual([]);
    expect(summary.editCauses.at(-1)).toEqual({ kind: 'replaceAll', edits: 2, insertedChars: 4 });
  });

  it('counts the failed screenshots by reason', async () => {
    const recorder = withCode();
    for (const reason of ['share-ended', 'frame-unavailable', 'share-ended'] as const) {
      recorder.record({ type: 'screenshotFailed', data: { captureType: 'periodic', reason } });
    }
    expect((await available(recorder)).screenshotFailures).toEqual({
      count: 3,
      reasons: [
        { reason: 'frame-unavailable', count: 1 },
        { reason: 'share-ended', count: 2 },
      ],
    });
  });

  it('reports the last environment check with the time since the first event', async () => {
    const probe = { webdriver: false, automationGlobals: [], editorAssist: null };
    const recorder = new V2Recorder().advance(1_000);
    recorder.record({ type: 'environmentProbe', data: { ...probe, trigger: 'start', status: 'ok' } });
    recorder.advance(65_000);
    recorder.record({ type: 'environmentProbe', data: { ...probe, trigger: 'visible', status: 'failed' } });
    recorder.language('c');
    expect((await available(recorder)).lastEnvironmentProbe).toEqual({
      eventIndex: 1,
      elapsedMs: 65_000,
      trigger: 'visible',
      status: 'failed',
    });
  });

  it('returns empty lists for a proof in which nothing was recorded', async () => {
    expect(await available(started())).toEqual({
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
    });
  });
});

describe('a proof whose recorded operations cannot be shown (#1145)', () => {
  it('leaves only the character origins out, not as zero, when they do not add up to the answer', async () => {
    const proof = withCode().exportProof();
    const { verification, chainValid } = await verify(proof);
    const summary = summarizeRecordedOperations({
      verification,
      chainValid,
      events: eventsOf(proof),
      content: `${proof.content}x`,
    });
    expect(summary).toMatchObject({ characterOrigins: null, editCauses: [{ kind: 'type', edits: 7 }] });
  });

  it.each(['exam-v2.proof.json', 'casual-anchored.proof.json'])(
    'says that the version of %s does not record them, instead of reporting zero',
    async (name) => {
      expect(await summarize(frozen(name))).toEqual({ status: 'not-recorded-by-spec' });
    }
  );

  it('returns nothing but the failed check when the chain of a typing-proof@2 proof is broken', async () => {
    const recorder = withCode();
    recorder.replaceAll('a', 'xy');
    const proof = recorder.exportProof();
    proof.proof.events[2]!.edit!.kind = 'suggest';
    expect(await summarize(proof)).toEqual({ status: 'chain-check-failed' });
  });

  it('returns nothing but the failed check when the content does not come from the recorded events', async () => {
    const proof = withCode().exportProof();
    proof.content += 'x';
    expect(await summarize(proof)).toEqual({ status: 'chain-check-failed' });
  });

  it('says nothing about a proof that this verifier did not check', async () => {
    const proof = { ...withCode().exportProof(), specVersion: 99 };
    expect(await summarize(proof)).toBeNull();
  });

  it('says nothing about a proof whose verification was not started because of the event limit', async () => {
    const verification = await verifyProofBySpec(
      withCode().exportProof(),
      testContext(keys, { limits: { maxEvents: 1 } })
    );
    expect(verification.notEvaluated, 'the limit applies').toBeDefined();
    expect(summarizeRecordedOperations({ verification, chainValid: false, events: [], content: '' })).toBeNull();
  });
});

describe('the outputs shared outside the course (ADR-0024, #1145, #1146)', () => {
  it('hold neither the search terms, the replacement texts nor the character origins of a typing-proof@2 proof', async () => {
    const recorder = withCode();
    recorder.record({
      type: 'searchPerformed',
      data: {
        query: truncateRecordedTextV2('SECRET-SEARCH'),
        querySource: 'typed',
        regex: false,
        matchCase: false,
        wholeWord: false,
      },
    });
    recorder.replaceAll('a', 'SECRET-REPLACEMENT', { source: 'pasted' });
    const proof = recorder.exportProof();
    const { verification, chainValid } = await verify(proof);
    const { result } = projectSpecResult({ proof, events: eventsOf(proof), spec: verification });
    // 要約そのものには入っている (無いことを確かめる相手がある)
    const own = JSON.stringify(
      summarizeRecordedOperations({ verification, chainValid, events: eventsOf(proof), content: proof.content })
    );
    expect(own).toContain('SECRET-SEARCH');
    expect(own).toContain('SECRET-REPLACEMENT');
    expect(own).toContain('characterOrigins');

    const tierA = buildAnalysisBundle({
      integrityValid: true,
      processSummary: summarizeProcess(eventsOf(proof)),
      analysis: await runAnalysis({ proof: proof as unknown as ExportedProof, verification: result }),
      assurance: deriveAssurance({
        evaluated: true,
        metadataValid: result.metadataValid,
        chainValid,
        rootAnchored: false,
        sessionTokenMismatch: false,
        isPureTyping: result.isPureTyping,
        poswSkipped: false,
      }),
    });
    expect(tierA.processSummary.externalInputCount, 'the replacement did reach the bundle as a number').toBe(2);
    for (const shared of [tierA, toAggregateBundle(tierA)]) {
      expect(JSON.stringify(shared)).not.toMatch(/SECRET|characterOrigins|internalCopy|remaining/i);
    }
  });
});
