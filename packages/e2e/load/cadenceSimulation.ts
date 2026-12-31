/**
 * 1 つの記録について、署名チェックポイント (cp) の間隔を変えたら cp がどこにでき、疎 (`sparse`) になるかを計算し直す (#1649)。
 *
 * cp を作る条件は書き手の `CheckpointManager`、疎の判定は検証側の `computeDensity` をそのまま通す。ここに書くのは、記録の
 * 時刻を書き手の時計として渡すことと、どの cp の署名が欠けたことにするかだけ。
 */

import type { CheckpointData, StoredEvent } from '@typedcode/shared';
import { CheckpointManager, type CheckpointCadence } from '../../shared/src/typingProof/CheckpointManager.js';
import type { HashChainManager } from '../../shared/src/typingProof/HashChainManager.js';
import { WRITER_SPECS } from '../../shared/src/typingProof/writerSpecs.js';
import { computeDensity } from '../../shared/src/signedCheckpoints.js';

/** 比べる 2 つの間隔。値は書き手の表から読む (ADR-1330 の前と後) */
export const CADENCES = {
  narrow: WRITER_SPECS.legacy.checkpointCadence,
  wide: WRITER_SPECS['typing-proof@2'].checkpointCadence,
} as const;
export type CadenceName = keyof typeof CADENCES;

/** 計算に使うイベントの項目 */
export type TimedEvent = Pick<StoredEvent, 'type' | 'timestamp'>;

/** 記録で署名が欠けていた時間帯 (イベントの時計。両端を含む) */
export interface Outage {
  readonly fromMs: number;
  readonly toMs: number;
}

/** ある間隔での、1 つの記録の結果 */
export interface CadenceOutcome {
  checkpoints: number;
  /** すべての cp に署名できたとき */
  sparseAllSigned: boolean;
  /** 記録で署名が欠けていた時間帯の cp が、同じく欠けたとき。1 つも署名が残らなければ null (密度を計れない) */
  sparseWithOutages: boolean | null;
  /** cp が 1 つだけ欠けたとき、疎になる位置の数 (全部で `checkpoints` 通り。残りが無くなる位置は数えない) */
  sparsePositions: number;
}

/** サーバの時計の起点。差だけを使うので、値に意味は無い */
const SERVER_EPOCH_MS = Date.UTC(2000, 0, 1);

/** `typing-proof@2` の密度の計り方 (最初の署名より前の幅も見る)。間隔だけを比べるので、どちらの間隔でも同じにする */
const DENSITY_OPTIONS = { includeLeadingSpan: true } as const;

/**
 * その間隔で書き手が cp を作るイベントの番号。export が最後のイベントに作る cp も含む。
 * 最初のイベントの cp (#1175) は、間隔だけを比べるため、どちらの間隔でも作る。
 */
export async function checkpointIndexes(events: readonly TimedEvent[], cadence: CheckpointCadence): Promise<number[]> {
  let clock = 0;
  // hash は判定に使わないので、hash の計算をする依存は渡さない (`contentHasher` があれば呼ばれない)
  const manager = new CheckpointManager(null as unknown as HashChainManager, { ...cadence, now: () => clock });
  manager.setCheckpointFirstEvent(true);
  manager.setContentHasher(async () => '');
  const stored = events.map((event) => ({ ...event, hash: '' })) as StoredEvent[];
  for (let i = 0; i < stored.length; i++) {
    clock = stored[i]!.timestamp;
    if (manager.shouldCreateCheckpoint(i)) await manager.createCheckpoint(i, stored);
  }
  const indexes = manager.getCheckpoints().map((cp) => cp.eventIndex);
  if (indexes.at(-1) !== stored.length - 1) indexes.push(stored.length - 1);
  return indexes;
}

/** `indexes` の cp だけに、作った時刻にすぐ署名が付いたとして、疎かを判定する */
function isSparse(events: readonly TimedEvent[], indexes: readonly number[]): boolean | null {
  if (indexes.length === 0) return null;
  const serverTime = (index: number): string => new Date(SERVER_EPOCH_MS + events[index]!.timestamp).toISOString();
  const firstSeenAt = serverTime(indexes[0]!);
  const signed = indexes.map((eventIndex) => ({
    eventIndex,
    signature: { payload: { eventIndex, serverTimestamp: serverTime(eventIndex), firstSeenAt } },
  }));
  // `computeDensity` が cp から読むのは payload のこの 3 項目、イベントから読むのは時刻だけ
  return computeDensity(events as StoredEvent[], signed as unknown as SignedCheckpoints, DENSITY_OPTIONS)!.sparse;
}
type SignedCheckpoints = Parameters<typeof computeDensity>[1];

export async function simulateCadence(
  events: readonly TimedEvent[],
  cadence: CheckpointCadence,
  outages: readonly Outage[]
): Promise<CadenceOutcome> {
  const indexes = await checkpointIndexes(events, cadence);
  const isLost = (index: number): boolean => {
    const at = events[index]!.timestamp;
    return outages.some(({ fromMs, toMs }) => at >= fromMs && at <= toMs);
  };
  return {
    checkpoints: indexes.length,
    sparseAllSigned: isSparse(events, indexes) === true,
    sparseWithOutages: isSparse(
      events,
      indexes.filter((index) => !isLost(index))
    ),
    sparsePositions: indexes.filter((lost) => {
      const rest = indexes.filter((index) => index !== lost);
      return isSparse(events, rest) === true;
    }).length,
  };
}

/**
 * 署名の無い cp が続いた時間帯。欠けた最初の cp から最後の cp までとし、前後の署名された cp との間は含めない
 * (その間に通信が切れていたかは、記録からは分からない)。
 */
export function outagesOf(checkpoints: readonly Pick<CheckpointData, 'timestamp' | 'signature'>[]): Outage[] {
  const outages: Outage[] = [];
  let open: { fromMs: number; toMs: number } | null = null;
  for (const { timestamp, signature } of checkpoints) {
    if (signature) {
      open = null;
    } else if (open) {
      open.toMs = timestamp;
    } else {
      open = { fromMs: timestamp, toMs: timestamp };
      outages.push(open);
    }
  }
  return outages;
}
