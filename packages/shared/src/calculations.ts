/**
 * Calculation utilities for TypedCode
 * Pure calculation functions for verification results and statistics
 * Platform-agnostic (works in browser and Node.js)
 */

import type { StoredEvent, KeystrokeDynamicsData } from './types.js';

// ============================================================================
// 型定義
// ============================================================================

/** チャート統計 */
export interface ChartStats {
  keydownCount: number;
  avgDwellTime: number;
  avgFlightTime: number;
  mouseEventCount: number;
}

// ============================================================================
// 時間・速度計算関数
// ============================================================================

/**
 * Working time: from the first event to the last one, in milliseconds
 * @param events - Array of stored events
 * @returns null when there is no span to measure (fewer than two events)
 */
export function typingDurationMs(events?: readonly StoredEvent[]): number | null {
  if (!events || events.length < 2) return null;
  return events[events.length - 1]!.timestamp - events[0]!.timestamp;
}

/**
 * Format a working time (`typingDurationMs`)
 * @returns Formatted time string (e.g., "5m 30s" or "45s")
 */
export function formatTypingDuration(totalMs: number | null): string {
  if (totalMs === null) return '-';

  const seconds = Math.floor(totalMs / 1000) % 60;
  const minutes = Math.floor(totalMs / 60000);

  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}

/**
 * Format typing time from events
 * @param events - Array of stored events
 * @returns Formatted time string (e.g., "5m 30s" or "45s")
 */
export function formatTypingTime(events?: StoredEvent[]): string {
  return formatTypingDuration(typingDurationMs(events));
}

/**
 * Calculate typing speed in CPM (characters per minute)
 * @param contentLength - Length of the content
 * @param events - Array of stored events
 * @returns Formatted speed string (e.g., "120 CPM")
 */
export function calculateTypingSpeed(contentLength: number, events?: StoredEvent[]): string {
  const minutes = (typingDurationMs(events) ?? 0) / 60000;

  if (minutes <= 0) return '-';

  const cpm = Math.round(contentLength / minutes);
  return `${cpm} CPM`;
}

// ============================================================================
// イベントカウント関数
// ============================================================================

/**
 * Count paste events in events array
 * @param events - Array of stored events
 * @returns Number of paste events
 */
export function countPasteEvents(events?: StoredEvent[]): number {
  if (!events) return 0;

  return events.filter(
    (e) => (e.type === 'contentChange' || e.type === 'externalInput') && e.inputType === 'insertFromPaste'
  ).length;
}

/**
 * Count drop events in events array
 * @param events - Array of stored events
 * @returns Number of drop events
 */
export function countDropEvents(events?: StoredEvent[]): number {
  if (!events) return 0;

  return events.filter(
    (e) => (e.type === 'contentChange' || e.type === 'externalInput') && e.inputType === 'insertFromDrop'
  ).length;
}

// ============================================================================
// チャート統計関数
// ============================================================================

/**
 * Calculate chart statistics from events
 * @param events - Array of stored events
 * @returns Chart statistics (keydown count, avg dwell/flight times, mouse event count)
 */
export function calculateChartStats(events: StoredEvent[]): ChartStats {
  // Upper bound for a plausible dwell/flight time; matches TimelineChart filtering.
  const MAX_VALID_TIME = 10000;
  let keydownCount = 0;
  let mouseEventCount = 0;
  const dwellTimes: number[] = [];
  const flightTimes: number[] = [];

  // dwellTime/flightTime are measured at capture time and stored on the keystroke
  // events (dwellTime on keyUp, flightTime on keyDown). Read the recorded values so
  // these stats stay consistent with the timeline chart.
  const extractValidTime = (value: number | undefined): number | null =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_VALID_TIME ? value : null;

  for (const event of events) {
    if (event.type === 'keyDown') {
      keydownCount++;
      const data = event.data as KeystrokeDynamicsData | null;
      const flight = data && typeof data === 'object' ? extractValidTime(data.flightTime) : null;
      if (flight !== null) {
        flightTimes.push(flight);
      }
    } else if (event.type === 'keyUp') {
      const data = event.data as KeystrokeDynamicsData | null;
      const dwell = data && typeof data === 'object' ? extractValidTime(data.dwellTime) : null;
      if (dwell !== null) {
        dwellTimes.push(dwell);
      }
    } else if (event.type === 'mousePositionChange') {
      mouseEventCount++;
    }
  }

  return {
    keydownCount,
    avgDwellTime: dwellTimes.length > 0 ? dwellTimes.reduce((a, b) => a + b, 0) / dwellTimes.length : 0,
    avgFlightTime: flightTimes.length > 0 ? flightTimes.reduce((a, b) => a + b, 0) / flightTimes.length : 0,
    mouseEventCount,
  };
}
