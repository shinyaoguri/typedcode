import { NOTIFICATION_CHARS_PER_SECOND, NOTIFICATION_MAX_MS, NOTIFICATION_MIN_MS } from '../config/timeouts.js';

/** ASCII と半角カナ */
const HALF_WIDTH = /[ -~｡-ﾟ]/;

/** 通知を出しておく時間 (ms)。全角を 1 文字、半角を 0.5 文字と数え、読む速さから決める (#1229) */
export function notificationDurationMs(message: string): number {
  let length = 0;
  for (const char of message) length += HALF_WIDTH.test(char) ? 0.5 : 1;
  const readingMs = (length / NOTIFICATION_CHARS_PER_SECOND) * 1000;
  return Math.min(NOTIFICATION_MAX_MS, Math.max(NOTIFICATION_MIN_MS, readingMs));
}
