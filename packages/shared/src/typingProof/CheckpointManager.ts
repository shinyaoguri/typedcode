/**
 * CheckpointManager - チェックポイント管理
 * チェックポイントの作成と管理を担当
 */

import type { CheckpointData, SignedCheckpointEnvelope, StoredEvent } from '../types.js';
import type { HashChainManager } from './HashChainManager.js';
import { sharedDebugLog } from '../utils/debug.js';

export type CheckpointCreatedHook = (checkpoint: CheckpointData) => void | Promise<void>;

/**
 * cp を打った event から `contentHash` を求める関数。仕様ごとに違う (#914):
 * legacy は下の `createCheckpoint` の既定 (文字列は `SHA-256(data)`、object は素の `JSON.stringify`、
 * data が無ければ空文字列)、typing-proof@1 以降は `SHA-256(UTF-8(C(data ?? null)))` (常に 64 桁の hex)。
 */
export type CheckpointContentHasher = (event: StoredEvent) => Promise<string>;

/** Default N: number of events that triggers a checkpoint */
export const DEFAULT_MAX_EVENTS_PER_CHECKPOINT = 100;

/** Default T (ms): max elapsed time before a checkpoint */
export const DEFAULT_MAX_CHECKPOINT_INTERVAL_MS = 10_000;

/** cp を作る間隔。直前の cp から、どちらかに先に達したら作る。仕様ごとの値は `writerSpecs.ts` の表が持つ */
export interface CheckpointCadence {
  /** N: number of events that triggers a checkpoint */
  readonly maxEventsPerCheckpoint: number;
  /** T (ms): max elapsed time before a checkpoint */
  readonly maxIntervalMs: number;
}

/** legacy と typing-proof@1 の間隔 (ADR-0001) */
export const DEFAULT_CHECKPOINT_CADENCE: CheckpointCadence = {
  maxEventsPerCheckpoint: DEFAULT_MAX_EVENTS_PER_CHECKPOINT,
  maxIntervalMs: DEFAULT_MAX_CHECKPOINT_INTERVAL_MS,
};

export interface CheckpointManagerOptions extends Partial<CheckpointCadence> {
  /** clock source (overridable for tests) */
  now?: () => number;
}

export class CheckpointManager {
  /**
   * @deprecated Kept for backward compatibility with consumers that
   * referenced the static value. The runtime behaviour is now driven by
   * the hybrid (events + elapsed time) trigger in shouldCreateCheckpoint.
   * Use DEFAULT_MAX_EVENTS_PER_CHECKPOINT instead.
   */
  static readonly CHECKPOINT_INTERVAL = DEFAULT_MAX_EVENTS_PER_CHECKPOINT;

  private checkpoints: CheckpointData[] = [];
  private hashChainManager: HashChainManager;
  private onCheckpointCreated: CheckpointCreatedHook | null = null;
  private contentHasher: CheckpointContentHasher | null = null;
  private checkpointFirstEvent = false;

  private cadence: CheckpointCadence;
  private readonly now: () => number;
  private lastCheckpointEventIndex = -1;
  private lastCheckpointAt: number | null = null;
  /** export の最後の cp の eventIndex (#1147)。メモリだけに持ち、保存にも proof にも載せない */
  private readonly exportCheckpointIndexes = new Set<number>();

  constructor(hashChainManager: HashChainManager, options: CheckpointManagerOptions = {}) {
    this.hashChainManager = hashChainManager;
    this.cadence = {
      maxEventsPerCheckpoint: options.maxEventsPerCheckpoint ?? DEFAULT_MAX_EVENTS_PER_CHECKPOINT,
      maxIntervalMs: options.maxIntervalMs ?? DEFAULT_MAX_CHECKPOINT_INTERVAL_MS,
    };
    this.now = options.now ?? Date.now;
  }

  /**
   * 新しいチェックポイント作成直後に呼ばれるフックを登録。
   * 失敗時 (signing API 例外など) は呼び出し側でハンドルする。
   * 引数: 直前に push された CheckpointData (まだ未署名)。
   */
  setOnCheckpointCreated(hook: CheckpointCreatedHook | null): void {
    this.onCheckpointCreated = hook;
  }

  /**
   * `contentHash` の求め方を差し替える (typing-proof@1 以降で使う。#914)。null で legacy の既定に戻す。
   */
  setContentHasher(hasher: CheckpointContentHasher | null): void {
    this.contentHasher = hasher;
  }

  /**
   * 最初のイベント (index 0) に cp を作るか (typing-proof@2 で使う。#1175)。開始の時刻は署名の時刻から
   * 逆算するしかないので、開始直後に 1 つ署名を取ると、開始の時刻の幅が縮む。以後の条件は変えない。
   */
  setCheckpointFirstEvent(enabled: boolean): void {
    this.checkpointFirstEvent = enabled;
  }

  /** cp を作る間隔を差し替える (仕様ごとに違う。#1330)。直前の cp からの数え方は変えない */
  setCadence(cadence: CheckpointCadence): void {
    this.cadence = cadence;
  }

  /**
   * 既存 checkpoint (event のインデックス一致) に signature を反映。
   * 非同期で署名が返ってきたタイミングで SignedCheckpointService から呼ばれる。
   * 該当 checkpoint が存在しなければ silent no-op。
   */
  updateSignature(eventIndex: number, envelope: SignedCheckpointEnvelope): boolean {
    const checkpoint = this.checkpoints.find((cp) => cp.eventIndex === eventIndex);
    if (!checkpoint) return false;
    checkpoint.signature = envelope;
    return true;
  }

  /**
   * チェックポイントを取得
   */
  getCheckpoints(): CheckpointData[] {
    return this.checkpoints;
  }

  /**
   * チェックポイントを設定 (復元用)。
   * トリガ状態 (最終 cp の eventIndex / 時刻) も再構築する。
   */
  setCheckpoints(checkpoints: CheckpointData[]): void {
    this.checkpoints = checkpoints;
    const last = this.checkpoints[this.checkpoints.length - 1];
    if (last) {
      this.lastCheckpointEventIndex = last.eventIndex;
      // 復元時の元 wall-clock は不明。`now()` を使い、リストア直後すぐ
      // 時間トリガが発火しないようにする (T ms 経過後に発火)。
      this.lastCheckpointAt = this.now();
    } else {
      this.lastCheckpointEventIndex = -1;
      this.lastCheckpointAt = null;
    }
  }

  /**
   * チェックポイントを追加
   */
  addCheckpoint(checkpoint: CheckpointData): void {
    this.checkpoints.push(checkpoint);
  }

  /**
   * チェックポイントをクリア
   */
  clearCheckpoints(): void {
    this.checkpoints = [];
    this.lastCheckpointEventIndex = -1;
    this.lastCheckpointAt = null;
    this.exportCheckpointIndexes.clear();
  }

  /**
   * チェックポイントを作成
   * @param eventIndex - チェックポイントを作成するイベントインデックス
   * @param events - イベント配列
   */
  async createCheckpoint(eventIndex: number, events: StoredEvent[]): Promise<void> {
    const event = events[eventIndex];
    if (!event) return;

    // イベントのデータからコンテンツハッシュを計算
    const contentHash = this.contentHasher
      ? await this.contentHasher(event)
      : event.data
        ? await this.hashChainManager.computeHash(
            typeof event.data === 'string' ? event.data : JSON.stringify(event.data)
          )
        : '';

    const checkpoint: CheckpointData = {
      eventIndex,
      hash: event.hash,
      timestamp: event.timestamp,
      contentHash,
    };

    this.checkpoints.push(checkpoint);
    this.lastCheckpointEventIndex = eventIndex;
    this.lastCheckpointAt = this.now();
    sharedDebugLog(
      `[CheckpointManager] Checkpoint created at event ${eventIndex}, hash: ${event.hash.substring(0, 16)}...`
    );

    // hook を発火。失敗してもチェーンを止めない。
    if (this.onCheckpointCreated) {
      try {
        const result = this.onCheckpointCreated(checkpoint);
        if (result && typeof (result as Promise<void>).catch === 'function') {
          (result as Promise<void>).catch((err: unknown) => {
            console.warn('[CheckpointManager] onCheckpointCreated hook rejected:', err);
          });
        }
      } catch (err) {
        console.warn('[CheckpointManager] onCheckpointCreated hook threw:', err);
      }
    }
  }

  /**
   * イベントインデックスに基づいてチェックポイントを自動作成するか判定。
   * ハイブリッドトリガ: 最終 cp から N イベント以上経過、または
   * 最終 cp から T ms 以上経過のいずれかで true。
   * 時間トリガは最初の cp 作成後にのみ評価する。
   * `setCheckpointFirstEvent(true)` のときは、最初のイベント (index 0) でも true。
   */
  shouldCreateCheckpoint(eventIndex: number): boolean {
    if (this.checkpointFirstEvent && eventIndex === 0) return true;
    const eventsSinceLast =
      this.lastCheckpointEventIndex < 0 ? eventIndex + 1 : eventIndex - this.lastCheckpointEventIndex;
    if (eventsSinceLast >= this.cadence.maxEventsPerCheckpoint) return true;
    if (this.lastCheckpointAt !== null) {
      const elapsed = Math.max(0, this.now() - this.lastCheckpointAt);
      if (elapsed >= this.cadence.maxIntervalMs) return true;
    }
    return false;
  }

  /**
   * export のスナップショットの最後のイベントに付く cp に印を付ける (#1147)。cp を作る前に呼ぶ: 作成のフックと、
   * 作成を待つ間に届いた署名の応答が、印を見て受領を記録しないと決めるため。
   */
  markExportCheckpoint(eventIndex: number): void {
    this.exportCheckpointIndexes.add(eventIndex);
  }

  isExportCheckpoint(eventIndex: number): boolean {
    return this.exportCheckpointIndexes.has(eventIndex);
  }

  /**
   * cp の契機にならないイベント (署名 cp の受領。#1147) を、時刻 `eventTime` (イベントの時計) で末尾に足してよいか。
   * 最後の cp のイベントから T ms 以内で、その cp が export の最後の cp でないとき true。
   *
   * 末尾に足したイベントは、次の cp ができるまで署名で覆われない。長い無操作の後に足すと、直前の cp からの幅が
   * 検証側の上限 (`MAX_UNANCHORED_EVENT_SPAN_MS`) を超えて、正直な記録の間隔が粗いことになる。
   */
  acceptsTrailingEvent(eventTime: number): boolean {
    const last = this.getLastCheckpoint();
    if (!last || this.isExportCheckpoint(last.eventIndex)) return false;
    return eventTime - last.timestamp <= this.cadence.maxIntervalMs;
  }

  /**
   * エクスポート用にチェックポイントをクリーンアップ。
   * 同一 eventIndex の重複を除去 (最後の登録を採用) し、昇順に整える。
   * 動的トリガ下ではフィルタ条件 (旧 modulo) は意味を成さないため、
   * 防御的な dedupe のみを行う。
   */
  cleanupForExport(): void {
    const byIndex = new Map<number, CheckpointData>();
    for (const cp of this.checkpoints) byIndex.set(cp.eventIndex, cp);
    this.checkpoints = [...byIndex.values()].sort((a, b) => a.eventIndex - b.eventIndex);
  }

  /**
   * 最後のチェックポイントを取得
   */
  getLastCheckpoint(): CheckpointData | undefined {
    return this.checkpoints[this.checkpoints.length - 1];
  }
}
