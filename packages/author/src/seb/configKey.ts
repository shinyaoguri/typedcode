/**
 * SEB の Config Key の計算 (#1599)。規則は SEB の macOS 版 (`SEBCryptor.m`) に合わせる。
 *
 * 途中の文字列は JSON に似ているが、**キーも文字列もエスケープしない**ので `JSON.stringify` では作れない。
 */

import { computeHash } from '@typedcode/shared';
import type { SebDict, SebValue } from './plist.js';

/** 設定を保存した SEB の版。どの深さにあっても計算に入れない */
const EXCLUDED_KEY = 'originatorVersion';

/** `%.15g` の有効桁数 */
const REAL_DIGITS = 15;

/** 設定の Config Key (64 桁の小文字 hex) */
export function computeConfigKey(settings: SebDict): Promise<string> {
  return computeHash(canonicalSettings(settings));
}

/** Config Key のハッシュに掛ける文字列 */
export function canonicalSettings(settings: SebDict): string {
  const members: string[] = [];
  for (const [key, value] of [...settings.entries].sort(([a], [b]) => compareKeys(a, b))) {
    if (key === EXCLUDED_KEY) continue;
    const text = canonicalValue(value);
    // 空の dict は、中のキーを除いて空になったものも含めて、キーごと除く (配列の中の空の dict は残す)
    if (value.type === 'dict' && text === '{}') continue;
    members.push(`"${key}":${text}`);
  }
  return `{${members.join(',')}}`;
}

function canonicalValue(value: SebValue): string {
  switch (value.type) {
    case 'boolean':
    case 'integer':
      return String(value.value);
    case 'real':
      return formatReal(value.value);
    case 'string':
      return `"${value.value}"`;
    case 'data':
      return `"${value.base64}"`;
    case 'array':
      return `[${value.items.map(canonicalValue).join(',')}]`;
    case 'dict':
      return canonicalSettings(value);
  }
}

/** 大文字小文字を畳んだ符号順。同じなら元の符号順 (ロケールで変わる `localeCompare` は使わない) */
function compareKeys(a: string, b: string): number {
  return compareCodes(a.toLowerCase(), b.toLowerCase()) || compareCodes(a, b);
}

function compareCodes(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** C の `%.15g` と同じ書き方。指数の `e` だけ大文字にする */
function formatReal(value: number): string {
  if (value === 0) return '0';
  const sign = value < 0 ? '-' : '';
  const [mantissa, exponentText] = roundToDigits(Math.abs(value)).split('e') as [string, string];
  const digits = mantissa.replace('.', '').replace(/0+$/, '');
  const exponent = Number(exponentText);
  if (exponent < -4 || exponent >= REAL_DIGITS) {
    const exponentSign = exponent < 0 ? '-' : '+';
    return `${sign}${withPoint(digits, 1)}E${exponentSign}${String(Math.abs(exponent)).padStart(2, '0')}`;
  }
  if (exponent < 0) return `${sign}0.${'0'.repeat(-exponent - 1)}${digits}`;
  return sign + withPoint(digits.padEnd(exponent + 1, '0'), exponent + 1);
}

function withPoint(digits: string, position: number): string {
  return digits.length > position ? `${digits.slice(0, position)}.${digits.slice(position)}` : digits;
}

/** 有効 15 桁の指数表記。ちょうど中間の値を、JS は切り上げ、C は偶数に丸めるので、そこだけ C に合わせる */
function roundToDigits(value: number): string {
  const exact = value.toExponential(100);
  const kept = REAL_DIGITS + 1; // 小数点を含む
  const [mantissa, exponent] = exact.split('e') as [string, string];
  const isTie = /^50*$/.test(mantissa.slice(kept));
  if (isTie && Number(mantissa[kept - 1]) % 2 === 0) return `${mantissa.slice(0, kept)}e${exponent}`;
  return value.toExponential(REAL_DIGITS - 1);
}
