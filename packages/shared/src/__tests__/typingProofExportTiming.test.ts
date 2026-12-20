/**
 * 書き出した proof が申告する `totalTypingTime` (#1208)。
 *
 * 時計が進まないうちに続けて記録すると、後のイベントの時刻は先へ繰り上がる (`ensureMonotonicTimestamp`)。時計の刻みが
 * 粗いブラウザ (WebKit は 1ms) で「すべて置換」した直後に書き出すと、最後のイベントの時刻が時計より先にある。検証器は
 * 申告が最後のイベントの時刻より短い proof を落とすので、書き手が短く申告すると、正直な proof が落ちる。
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeHash, verifyProofBySpec } from '../index.js';
import { handleWorkerRequest } from '../poswWorker.js';
import { TypingProof } from '../typingProof/TypingProof.js';
import type { RecordEventInput, StoredEvent } from '../types.js';
import { V1_COMPONENTS, createV1TestKeys, v1Context, type V1TestKeys } from './fixtures/typingProofV1Fixtures.js';

/** `handleWorkerRequest` をそのまま呼ぶ Worker (本物の Worker と同じ手順を同じプロセスで動かす) */
class InProcessPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage(message: Parameters<typeof handleWorkerRequest>[0]): void {
    void handleWorkerRequest(message).then((data) => this.onmessage?.({ data } as MessageEvent));
  }
  terminate(): void {}
}
const worker = (): Worker => new InProcessPoswWorker() as unknown as Worker;

interface Metadata {
  totalTypingTime: number;
  averageTypingSpeed: number;
}
interface Exported {
  proof: { events: StoredEvent[] };
  typingProofData: { metadata: Metadata };
}

/** 仕様ごとの、記録の始め方と書き出し方 */
const SPECS: Record<
  string,
  { start(tp: TypingProof): Promise<void>; export(tp: TypingProof, c: string): Promise<unknown> }
> = {
  legacy: {
    start: async (tp) => tp.initialize(await computeHash(JSON.stringify(V1_COMPONENTS)), V1_COMPONENTS, worker()),
    export: async (tp, content) => ({ ...(await tp.exportProof(content)), content, language: 'c' }),
  },
  'typing-proof@1': {
    start: async (tp) => {
      await tp.initializeV1({
        mode: 'casual',
        fingerprintComponents: V1_COMPONENTS,
        anchor: { type: 'none' },
        externalWorker: worker(),
      });
      await tp.recordLanguageSet('c');
    },
    export: (tp, content) => tp.exportProofV1(content),
  },
  'typing-proof@2': {
    start: async (tp) => {
      await tp.initializeV2({ mode: 'casual', fingerprintComponents: V1_COMPONENTS, anchor: { type: 'none' } });
      await tp.recordLanguageSet('c');
    },
    export: (tp, content) => tp.exportProofV2(content),
  },
};

let keys: V1TestKeys;
beforeAll(async () => {
  keys = await createV1TestKeys();
});
// 時計は進めたときだけ進む (同じ瞬間に何件でも記録できる)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance'], now: Date.parse('2026-12-20T00:00:00.000Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

/** 1 秒書いた後に、同じ瞬間に `count` 件の編集を記録し、`waitMs` 待って書き出す */
async function exportAfterBurst(spec: string, count: number, waitMs: number): Promise<Exported> {
  const { start, export: exportProof } = SPECS[spec]!;
  const tp = new TypingProof();
  await start(tp);
  vi.advanceTimersByTime(1000);
  await Promise.all(
    Array.from({ length: count }, () =>
      tp.recordEvent({
        type: 'contentChange',
        inputType: 'insertText',
        data: 'x',
        rangeOffset: 0,
        rangeLength: 0,
        range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 },
        ...(spec === 'typing-proof@2' && { edit: { kind: 'replaceAll', group: 0, replacementSource: 'typed' } }),
      } as RecordEventInput)
    )
  );
  vi.advanceTimersByTime(waitMs);
  const exported = (await exportProof(tp, 'x'.repeat(count))) as Exported;
  tp.dispose();
  return exported;
}

const lastTimestamp = (exported: Exported): number => exported.proof.events.at(-1)!.timestamp;

describe.each(Object.keys(SPECS))('the typing time claimed by an exported %s proof (#1208)', (spec) => {
  it('covers the last event when many edits were recorded at the same instant just before the export', async () => {
    const exported = await exportAfterBurst(spec, 200, 0);
    // 前提: 最後のイベントの時刻が、書き出した時点の時計 (1,000ms) より先にある
    expect(lastTimestamp(exported)).toBeGreaterThan(1000);
    expect(exported.typingProofData.metadata.totalTypingTime).toBe(lastTimestamp(exported));

    const result = await verifyProofBySpec(exported, v1Context(keys, { mode: 'fast' }));
    expect(result.integrity).not.toBe('failed');
  }, 60_000);

  it('is the time on the clock when the clock is ahead of the last event', async () => {
    const exported = await exportAfterBurst(spec, 2, 60_000);
    expect(lastTimestamp(exported)).toBeLessThan(2000);
    expect(exported.typingProofData.metadata).toMatchObject({ totalTypingTime: 61_000, averageTypingSpeed: 2 });
  });
});
