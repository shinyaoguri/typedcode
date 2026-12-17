/**
 * 統計関連の型定義
 */

import type { EventType, InputType } from './events.js';

/** イベントタイプ別カウント */
export type EventTypeCounts = Partial<Record<EventType, number>>;

/** 入力タイプ別カウント */
export type InputTypeCounts = Partial<Record<InputType, number>>;

/**
 * 記録の状態 (#1080)。ステータスバーが打鍵のたびに読む 3 値で、履歴の長さによらず定数時間で取れる
 * (`TypingProof.getRecordingStatus`)。値は同じ時点の `TypingStats` の同名のフィールドと一致する
 */
export interface RecordingStatus {
  totalEvents: number;
  currentHash: string | null;
  pendingCount: number; // PoSW計算待ちのイベント数
}

/** 統計情報 (種別の集計を含む。履歴の長さに比例する) */
export interface TypingStats extends RecordingStatus {
  duration: number;
  eventTypes: EventTypeCounts;
}

/** タイピング統計 */
export interface TypingStatistics {
  totalEvents: number;
  pasteEvents: number;
  internalPasteEvents: number;
  dropEvents: number;
  insertEvents: number;
  deleteEvents: number;
  bulkInsertEvents: number;
  templateEvents: number; // テンプレート注入イベント数
  duration: number;
  averageWPM: number;
}

/** ログ統計 */
export interface LogStats {
  total: number;
  byType: EventTypeCounts;
  byInputType: InputTypeCounts;
}
