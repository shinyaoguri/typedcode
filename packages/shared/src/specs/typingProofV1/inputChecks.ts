/**
 * `typing-proof@1` の式の入力検査の部品 (#913)。どれも違反で `SpecV1Error` を投げる。
 */

import { isPlainObjectV1 } from './canonical.js';
import { SpecV1Error } from './errors.js';

export function requirePlainObject(value: unknown, path: string): Record<string, unknown> {
  if (!isPlainObjectV1(value)) throw new SpecV1Error('not-an-object', path);
  return value;
}

/** キー集合の完全一致 (未知のキー・欠落のどちらも拒否する)。値が `undefined` のキーも欠落と同じに扱う */
export function requireExactKeys(obj: Record<string, unknown>, keys: readonly string[], path: string): void {
  const actual = Object.keys(obj);
  if (actual.length !== keys.length) throw new SpecV1Error('key-set-mismatch', path);
  for (const key of keys) {
    if (!Object.hasOwn(obj, key) || obj[key] === undefined) throw new SpecV1Error('key-set-mismatch', path);
  }
}

export function requirePattern(value: unknown, pattern: RegExp, path: string): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw new SpecV1Error('field-invalid', path);
  return value;
}

/** 空でなく、長さが上限以下の文字列 */
export function requireBoundedString(value: unknown, maxLength: number, path: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    throw new SpecV1Error('field-invalid', path);
  }
  return value;
}

/** 0 以上の安全な整数 */
export function requireCount(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new SpecV1Error('field-invalid', path);
  }
  return value;
}

/** 0 以上の有限の数 */
export function requireNonNegativeNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new SpecV1Error('field-invalid', path);
  return value;
}

/** `Date.parse` で読める、長さが上限以下の時刻の文字列 */
export function requireTimestamp(value: unknown, maxLength: number, path: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength || Number.isNaN(Date.parse(value))) {
    throw new SpecV1Error('field-invalid', path);
  }
  return value;
}
