/**
 * StatisticsCalculator - 統計計算
 * タイピング統計の計算を担当
 */

import type { StoredEvent, TypingStats, TypingStatistics, EventType } from '../types.js';
import { isSuspiciousBulkInsert } from './structuralEdit.js';

export class StatisticsCalculator {
  /**
   * 基本統計情報を取得
   */
  getStats(events: StoredEvent[], startTime: number, currentHash: string | null, pendingCount: number): TypingStats {
    const duration = performance.now() - startTime;
    const eventTypes = events.reduce(
      (acc, event) => {
        const eventType = event.type as EventType;
        acc[eventType] = (acc[eventType] ?? 0) + 1;
        return acc;
      },
      {} as Record<EventType, number>
    );

    return {
      totalEvents: events.length,
      duration: duration / 1000,
      eventTypes,
      currentHash,
      pendingCount,
    };
  }

  /**
   * タイピング統計を取得
   */
  getTypingStatistics(events: StoredEvent[], startTime: number): TypingStatistics {
    let pasteEvents = 0;
    let internalPasteEvents = 0;
    let dropEvents = 0;
    let insertEvents = 0;
    let deleteEvents = 0;
    let bulkInsertEvents = 0;
    let templateEvents = 0;

    for (const event of events) {
      if (event.inputType === 'insertFromPaste') pasteEvents++;
      if (event.inputType === 'insertFromInternalPaste') internalPasteEvents++;
      if (event.inputType === 'insertFromDrop') dropEvents++;
      if (event.type === 'contentChange' && event.data) insertEvents++;
      if (event.inputType?.startsWith('delete')) deleteEvents++;
      // bulkInsertEvents は verifier (verifyProofMetadata) が完全一致を要求するため、
      // 判定は必ず structuralEdit の単一定義を使う (#140。二重実装のドリフト防止)。
      if (isSuspiciousBulkInsert(event)) bulkInsertEvents++;
      if (event.type === 'templateInjection') templateEvents++;
    }

    // 時計が進まないうちに続けて記録したイベントの時刻は、時計より先へ繰り上がる (`ensureMonotonicTimestamp`)。検証器は
    // 申告が最後のイベントの時刻より短い proof を落とすので、時計が追いつく前に書き出しても短く申告しない (#1208)
    const duration = Math.max(performance.now() - startTime, events.at(-1)?.timestamp ?? 0);
    const averageWPM = insertEvents / (duration / 60000);

    return {
      totalEvents: events.length,
      pasteEvents,
      internalPasteEvents,
      dropEvents,
      insertEvents,
      deleteEvents,
      bulkInsertEvents,
      templateEvents,
      duration,
      averageWPM: Math.round(averageWPM * 10) / 10,
    };
  }
}
