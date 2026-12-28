/**
 * 既存の分析と要約に、何が加わるか (#1022)。
 *
 * 編集・削除・実行の数がどれも同じ 2 つの記録を比べる。合成した例なので、実際の答案での検出の精度は何も示さない。
 */

import { runAnalysis, summarizeProcess, type AnalysisInput, type StoredEvent } from '@typedcode/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { analyzeStructureHistory, loadCParser, type StructureParser } from '../index.js';
import { Recorder, openVerified } from './records.js';

const FINAL = `#include <stdio.h>

int main(void) {
  int sum = 0;
  for (int i = 1; i < 10; i++) {
    sum += i;
  }
  printf("total %d\\n", sum);
  return 0;
}
`;

let parser: StructureParser;
beforeAll(async () => {
  parser = await loadCParser();
});

/** `wrong` を含む形で書いて実行し、1 文字消して 1 文字打って直し、また実行する */
async function recordFixing(right: string, wrong: string): Promise<unknown> {
  const recorder = await Recorder.start();
  await recorder.type(FINAL.replace(right, wrong));
  await recorder.run('success', 0);
  const last = right.length - 1;
  await recorder.backspace(`${wrong}|`, 1);
  await recorder.type(right.slice(last), `${wrong.slice(0, -1)}|`);
  await recorder.run('success', 0);
  expect(recorder.content).toBe(FINAL);
  return recorder.exported();
}

const eventsOf = (proof: unknown): StoredEvent[] => (proof as { proof: { events: StoredEvent[] } }).proof.events;

function countsOf(proof: unknown) {
  const summary = summarizeProcess(eventsOf(proof));
  const { totalEvents, contentChangeCount, insertedChars, deletedChars, executionCount } = summary;
  return {
    counts: { totalEvents, contentChangeCount, insertedChars, deletedChars, executionCount },
    runs: [summary.runSuccessCount, summary.runFailureCount],
    moments: summary.moments.map((moment) => moment.kind),
  };
}

async function signalsOf(proof: unknown) {
  const verification = { valid: true, metadataValid: true, chainValid: true, isPureTyping: true };
  const report = await runAnalysis({ proof, verification } as unknown as AnalysisInput);
  return report.signals.map(({ analyzerId, severity, summary }) => ({ analyzerId, severity, summary }));
}

describe('what the structure history adds', () => {
  it('separates a fixed bound from a fixed message that the existing analysis and summary see as equal', async () => {
    const bound = await recordFixing('i = 1', 'i = 0');
    const message = await recordFixing('total', 'totaI');

    expect(countsOf(bound)).toEqual(countsOf(message));
    expect(await signalsOf(bound)).toEqual(await signalsOf(message));
    expect((await signalsOf(bound)).map((signal) => signal.analyzerId)).toContain('transcription-topology');

    const fixOf = async (proof: unknown) => {
      const { structure } = analyzeStructureHistory(await openVerified(proof), parser);
      if (structure.status !== 'analyzed') throw new Error(structure.status);
      return structure.changes.filter((change) => change.afterRun !== null);
    };
    expect(await fixOf(bound)).toMatchObject([
      { type: 'modified', kind: 'for', parts: [{ name: 'initializer', before: 'int i = 0;', after: 'int i = 1;' }] },
    ]);
    expect(await fixOf(message)).toMatchObject([
      {
        type: 'modified',
        kind: 'expression',
        parts: [{ before: 'printf("totaI %d\\n", sum);', after: 'printf("total %d\\n", sum);' }],
      },
    ]);
  });
});
