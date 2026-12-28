/**
 * 長い記録での時間とメモリの計測 (#1022)。`npm run bench -w @typedcode/structure-history`
 *
 * 合成した記録なので、人の編集の離れ方は再現しない。編集がまとまっている場合 (約 8 打鍵ごとに別の場所へ移る) と、
 * 1 打鍵ごとに離れた場所へ移る最悪の場合の両方を測る。結果は docs/report.md に写す。
 */

import { openReplay, verifyAndOpenReplay } from '@typedcode/verifier/replay';
import { analyzeStructureHistory, loadCParser, type StructureParser } from '../src/index.js';
import { Recorder, VERIFY_OPTIONS } from '../src/__tests__/records.js';

interface Scenario {
  name: string;
  /** 本文に置く関数の数 (1 つ約 200 文字) */
  functions: number;
  edits: number;
  /** 同じ場所で続ける編集の数 */
  burst: number;
}

const SCENARIOS: Scenario[] = [
  { name: '課題 1 つ', functions: 7, edits: 3_000, burst: 8 },
  { name: '長い課題', functions: 40, edits: 15_000, burst: 8 },
  { name: '非常に長い記録', functions: 40, edits: 50_000, burst: 8 },
  { name: '長い課題・1 打鍵ごとに移動', functions: 40, edits: 15_000, burst: 1 },
];
/** 打鍵 (押す・離す) とカーソルの記録を、編集 1 件につきこの数だけ添える */
const EVENTS_PER_EDIT = 3;

const functionSource = (index: number): string => `int work_${index}(int n) {
  int total = ${index};
  for (int i = 0; i < n; i++) {
    if (i % 2 == 0) {
      total += i * ${index + 1};
    } else {
      total -= 1;
    }
  }
  printf("%d\\n", total);
  return total;
}
`;

/** 決まった列を返す擬似乱数 (計測を繰り返せるように) */
function randomOf(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state % limit;
  };
}

async function recordOf({ functions, edits, burst }: Scenario): Promise<unknown> {
  const recorder = await Recorder.start();
  const random = randomOf(7);
  const source = Array.from({ length: functions }, (_, index) => functionSource(index)).join('\n');
  await recorder.edit(0, 0, source);
  for (let done = 1; done < edits; ) {
    // 数字を打ち足し、同じ数だけ消す (本文の長さを保ち、途中で構文も壊れない)
    const digits = [...recorder.content.matchAll(/\d/g)];
    const start = digits[random(digits.length)]!.index + 1;
    const typed = Math.max(1, Math.ceil(burst / 2));
    let offset = start;
    for (let i = 0; i < typed; i++, done++) await edit(offset++, 0, '1');
    if (burst > 1 || random(2) === 0) for (let i = 0; i < typed; i++, done++) await edit(--offset, 1, '');
    if (random(20) === 0) await recorder.run('success', 0);
  }
  return recorder.exported();

  async function edit(offset: number, deleted: number, text: string): Promise<void> {
    for (let i = 0; i < EVENTS_PER_EDIT; i++) await recorder.other();
    await recorder.edit(offset, deleted, text, text ? 'insertText' : 'deleteContentBackward');
  }
}

const milliseconds = async (run: () => unknown): Promise<number> => {
  const start = performance.now();
  await run();
  return performance.now() - start;
};

/** 使っているメモリ (JS のヒープと、WASM を含む JS の外の確保)。MB */
function usedMemory(): number {
  const { heapUsed, external } = process.memoryUsage();
  return (heapUsed + external) / 1024 / 1024;
}

/** 解析のたびに使用量を見るパーサー。最大値は、まだ回収していないごみも含む上限 */
function watched(parser: StructureParser): { parser: StructureParser; peak: () => number } {
  let peak = 0;
  return {
    peak: () => peak,
    parser: {
      parse(source) {
        const parsed = parser.parse(source);
        peak = Math.max(peak, usedMemory());
        return parsed;
      },
    },
  };
}

async function measure(scenario: Scenario, parser: StructureParser): Promise<Record<string, string | number>> {
  const proof = await recordOf(scenario);
  const verify = await milliseconds(() => verifyAndOpenReplay(proof, VERIFY_OPTIONS));
  const opened = openReplay(proof);
  if (opened.status !== 'opened') throw new Error(opened.code);
  const { replay } = opened;
  const replayOnly = await milliseconds(() => {
    for (const _ of replay.frames());
  });

  const watch = watched(parser);
  globalThis.gc?.();
  const before = usedMemory();
  let history: ReturnType<typeof analyzeStructureHistory> | undefined;
  const analysis = await milliseconds(() => {
    history = analyzeStructureHistory(replay, watch.parser);
  });
  globalThis.gc?.();
  const after = usedMemory();
  if (history?.structure.status !== 'analyzed') throw new Error(history?.structure.status);
  const { parsed, changes } = history.structure;
  return {
    記録: scenario.name,
    イベント: replay.eventCount,
    編集: scenario.edits,
    本文の文字数: (proof as { content: string }).content.length,
    '検証 (ms)': Math.round(verify),
    '再生だけ (ms)': Math.round(replayOnly),
    '再生と分析 (ms)': Math.round(analysis),
    解析の回数: parsed.total,
    変化の数: changes.length,
    '終わった後に残るメモリ (MB)': Number((after - before).toFixed(1)),
    '分析中に増えたメモリの最大 (MB)': Math.round(watch.peak() - before),
  };
}

const parser = await loadCParser();
const rows: Array<Record<string, string | number>> = [];
for (const scenario of SCENARIOS) rows.push(await measure(scenario, parser));
console.log(JSON.stringify(rows, null, 2));
