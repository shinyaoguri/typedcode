/**
 * 答案 ZIP から読んだ記録を、件数だけの集計にまとめる (#1649)。
 *
 * 学生の答案を扱うので、`CadenceStats` に入れてよいのは件数と合計だけ。名前・パス・本文・識別子・記録ごとの値を
 * 足さない (表 = `cadenceReport.ts` はここの項目しか読まない)。
 */

import type { CheckpointData, StoredEvent } from '@typedcode/shared';
import { readSubmission, SubmissionReadError } from '@typedcode/verifier';
import { computeDensity } from '../../shared/src/signedCheckpoints.js';
import {
  CADENCES,
  outagesOf,
  simulateCadence,
  type CadenceName,
  type CadenceOutcome,
  type TimedEvent,
} from './cadenceSimulation.js';

export const SPEC_NAMES = ['typing-proof@2', 'typing-proof@1', 'legacy'] as const;
type SpecName = (typeof SPEC_NAMES)[number];

/** 1 分あたりのイベント数の区切り (以上)。1 打鍵は約 5 イベントなので、300 は 1 秒に 1 打鍵にあたる */
export const RATE_STEPS = [0, 100, 300, 600, 1_000] as const;
/** これより短い記録は、1 分あたりの数が大きく振れるので分布に入れない */
const MIN_RATED_MS = 60_000;
/** イベントの時刻 (記録の開始からの ms) の上限。日時として表せない値を計算に入れないためで、30 年を超える記録は無い */
const MAX_EVENT_MS = 1e12;
/** 署名の受領 (#1147)。cp の数で増えるので、間隔を比べる計算からは除く */
const RECEIPT_EVENT_TYPE = 'checkpointReceived';

/** 記録の、実際に付いた署名での判定 */
export interface RecordedCounts {
  records: number;
  sparse: number;
  /** 署名が 1 つも無く、密度を計れない */
  unsigned: number;
}

export interface CadenceCounts {
  checkpoints: number;
  sparseAllSigned: number;
  sparseWithOutages: number;
  sparsePositions: number;
}

export interface CadenceStats {
  zips: { read: number; unreadable: number };
  records: { counted: number; unusable: number; duplicate: number };
  recorded: Record<SpecName, RecordedCounts>;
  events: number;
  durationMs: number;
  /** `RATE_STEPS` の区切りごとの記録の数 */
  rates: number[];
  /** `MIN_RATED_MS` より短い記録の数 */
  tooShort: number;
  cadences: Record<CadenceName, CadenceCounts>;
  /** 署名が欠けた cp のある記録の数 */
  withOutages: number;
  /** 署名が 1 つも無いか、欠けた時間帯を再現すると署名が残らない間隔があり、比べられない記録の数 */
  outagesNotComparable: number;
  /** 片方の間隔でだけ疎になる記録の数 (欠けた時間帯を再現したとき) */
  sparseOnlyIn: Record<CadenceName, number>;
}

export function emptyStats(): CadenceStats {
  const recorded = (): RecordedCounts => ({ records: 0, sparse: 0, unsigned: 0 });
  const cadence = (): CadenceCounts => ({
    checkpoints: 0,
    sparseAllSigned: 0,
    sparseWithOutages: 0,
    sparsePositions: 0,
  });
  return {
    zips: { read: 0, unreadable: 0 },
    records: { counted: 0, unusable: 0, duplicate: 0 },
    recorded: { 'typing-proof@2': recorded(), 'typing-proof@1': recorded(), legacy: recorded() },
    events: 0,
    durationMs: 0,
    rates: RATE_STEPS.map(() => 0),
    tooShort: 0,
    cadences: { narrow: cadence(), wide: cadence() },
    withOutages: 0,
    outagesNotComparable: 0,
    sparseOnlyIn: { narrow: 0, wide: 0 },
  };
}

/** 集計に使える形の記録 */
interface UsableRecord {
  spec: SpecName;
  hash: string;
  events: StoredEvent[];
  checkpoints: CheckpointData[];
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** proof は検証前の値なので、読む項目の形だけを確かめる。合わなければ null (署名や hash は確かめない) */
function toUsableRecord(proof: unknown): UsableRecord | null {
  if (!isObject(proof) || typeof proof.typingProofHash !== 'string' || !isObject(proof.proof)) return null;
  const { events } = proof.proof;
  const checkpoints = proof.checkpoints ?? [];
  if (!Array.isArray(events) || events.length === 0 || !Array.isArray(checkpoints)) return null;

  let previous = 0;
  for (const event of events) {
    if (!isObject(event) || typeof event.type !== 'string') return null;
    const at = event.timestamp;
    if (typeof at !== 'number' || !(at >= previous && at <= MAX_EVENT_MS)) return null;
    previous = at;
  }
  if (events.every((event) => event.type === RECEIPT_EVENT_TYPE)) return null;
  let previousIndex = -1;
  for (const cp of checkpoints) {
    if (!isObject(cp) || !Number.isInteger(cp.eventIndex) || !Number.isFinite(cp.timestamp)) return null;
    const index = cp.eventIndex as number;
    if (index <= previousIndex || index >= events.length) return null;
    if (cp.signature && !(isObject(cp.signature) && isObject(cp.signature.payload))) return null;
    previousIndex = index;
  }

  const tagged = proof.kind === 'typing-proof';
  if (tagged && proof.specVersion !== 1 && proof.specVersion !== 2) return null;
  const spec = tagged ? (`typing-proof@${proof.specVersion as 1 | 2}` as const) : 'legacy';
  return { spec, hash: proof.typingProofHash, events, checkpoints };
}

/** 記録に実際に付いた署名での判定 (検証側と同じ計り方)。署名が無ければ null */
function recordedSparse({ spec, events, checkpoints }: UsableRecord): boolean | null {
  const signed = checkpoints.filter((cp) => cp.signature) as Parameters<typeof computeDensity>[1];
  return computeDensity(events, signed, { includeLeadingSpan: spec === 'typing-proof@2' })?.sparse ?? null;
}

async function addRecord(stats: CadenceStats, record: UsableRecord): Promise<void> {
  const events: TimedEvent[] = record.events.filter((event) => (event.type as string) !== RECEIPT_EVENT_TYPE);
  const outages = outagesOf(record.checkpoints);
  // 途中で投げても数が半端に足されないよう、計算を終えてから足す
  const sparse = recordedSparse(record);
  const outcomes: Record<CadenceName, CadenceOutcome> = {
    narrow: await simulateCadence(events, CADENCES.narrow, outages),
    wide: await simulateCadence(events, CADENCES.wide, outages),
  };

  stats.records.counted++;
  const recorded = stats.recorded[record.spec];
  recorded.records++;
  if (sparse === null) recorded.unsigned++;
  if (sparse) recorded.sparse++;

  const durationMs = events.at(-1)!.timestamp - events[0]!.timestamp;
  stats.events += events.length;
  stats.durationMs += durationMs;
  if (durationMs < MIN_RATED_MS) {
    stats.tooShort++;
  } else {
    const perMinute = events.length / (durationMs / 60_000);
    stats.rates[RATE_STEPS.filter((step) => perMinute >= step).length - 1]!++;
  }

  const { narrow, wide } = outcomes;
  // 署名が 1 つも無い記録は、どこで通信が切れたかが分からないので比べない
  const comparable = sparse !== null && narrow.sparseWithOutages !== null && wide.sparseWithOutages !== null;
  if (outages.length > 0) stats.withOutages++;
  if (!comparable) stats.outagesNotComparable++;
  for (const name of ['narrow', 'wide'] as const) {
    const counts = stats.cadences[name];
    const outcome = outcomes[name];
    counts.checkpoints += outcome.checkpoints;
    counts.sparsePositions += outcome.sparsePositions;
    if (outcome.sparseAllSigned) counts.sparseAllSigned++;
    if (comparable && outcome.sparseWithOutages) counts.sparseWithOutages++;
  }
  if (comparable && narrow.sparseWithOutages !== wide.sparseWithOutages) {
    stats.sparseOnlyIn[narrow.sparseWithOutages ? 'narrow' : 'wide']++;
  }
}

/**
 * 答案 ZIP を 1 つずつ読んで集計する。読めない ZIP と、形の合わない記録は、件数だけを残して飛ばす
 * (例外の文はファイル名や中身を含みうるので、捨てて外へ出さない)。
 */
export async function collectStats(zips: Iterable<() => Promise<Uint8Array>>): Promise<CadenceStats> {
  const stats = emptyStats();
  const seen = new Set<string>();
  for (const readZip of zips) {
    let submission: Awaited<ReturnType<typeof readSubmission>>;
    try {
      submission = await readSubmission(await readZip());
    } catch (error) {
      // ファイルの読み取りの失敗 (権限など) と、提出物として読めないことだけを飛ばす。ほかは道具の不具合
      if (!(error instanceof SubmissionReadError) && !isFileError(error)) throw error;
      stats.zips.unreadable++;
      continue;
    }
    stats.zips.read++;
    stats.records.unusable += submission.unreadable.length;
    for (const { proof } of submission.proofs) {
      const record = toUsableRecord(proof);
      if (!record) {
        stats.records.unusable++;
      } else if (seen.has(record.hash)) {
        stats.records.duplicate++;
      } else {
        seen.add(record.hash);
        await addRecord(stats, record);
      }
    }
  }
  return stats;
}

const isFileError = (error: unknown): boolean => error instanceof Error && 'syscall' in error;
