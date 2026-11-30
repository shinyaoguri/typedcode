/**
 * 正準化 C (`typing-proof@1`。#913、system-spec §4.11)。
 *
 * 出力は RFC 8785 (JCS) と同じ: object のキーを UTF-16 コード単位の順に並べ、数は ECMAScript の
 * Number の文字列化、文字列は `JSON.stringify` のエスケープ。legacy の `deterministicStringify` と
 * 同じ出力になるが、例外が 1 つある: 整数の形のキー (`"2"`・`"10"`) を、`deterministicStringify` は
 * JS の列挙順 (数の昇順) で出し、C は UTF-16 の順 (`"10"` < `"2"`) で出す。仕様の payload に整数の形の
 * キーは無いので、実際のデータでは食い違わない。
 *
 * `deterministicStringify` (= `JSON.stringify`) が黙って落とす・書き換える値を、C は**拒否**する
 * (`undefined` の値・`toJSON`・非有限数・lone surrogate・plain でない object・配列の穴)。
 * 黙って落とすと、違う入力が同じ hash になる。
 */

import { SpecV1Error } from './errors.js';

/** 文字列に lone surrogate が無いか (`String.prototype.isWellFormed` と同じ判定。無い環境でも動くよう自前で持つ) */
export function isWellFormedStringV1(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i++;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/** prototype が Object.prototype か null の object */
export function isPlainObjectV1(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function serializeString(value: string, path: string): string {
  if (!isWellFormedStringV1(value)) throw new SpecV1Error('lone-surrogate', path);
  return JSON.stringify(value);
}

function serialize(value: unknown, path: string, ancestors: Set<object>): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw new SpecV1Error('non-finite-number', path);
      // ECMAScript の Number の文字列化 (-0 は "0")。RFC 8785 §3.2.2.3 と同じ
      return JSON.stringify(value);
    case 'string':
      return serializeString(value, path);
    case 'undefined':
      throw new SpecV1Error('undefined-value', path);
    case 'object':
      break;
    default:
      // bigint・function・symbol
      throw new SpecV1Error('unsupported-type', path);
  }

  const obj = value as object;
  if (ancestors.has(obj)) throw new SpecV1Error('cyclic', path);

  if (Array.isArray(obj)) {
    ancestors.add(obj);
    const parts: string[] = [];
    for (let i = 0; i < obj.length; i++) {
      const itemPath = `${path}[${i}]`;
      if (!Object.hasOwn(obj, i)) throw new SpecV1Error('array-hole', itemPath);
      parts.push(serialize(obj[i], itemPath, ancestors));
    }
    ancestors.delete(obj);
    return `[${parts.join(',')}]`;
  }

  if (typeof (obj as { toJSON?: unknown }).toJSON === 'function') throw new SpecV1Error('to-json', path);
  if (!isPlainObjectV1(obj)) throw new SpecV1Error('non-plain-object', path);
  if (Object.getOwnPropertySymbols(obj).length > 0) throw new SpecV1Error('symbol-key', path);

  ancestors.add(obj);
  // 既定の sort は UTF-16 コード単位の順 (RFC 8785 §3.2.3)
  const keys = Object.keys(obj).sort();
  const parts: string[] = [];
  for (const key of keys) {
    const keyPath = `${path}.${key}`;
    parts.push(`${serializeString(key, keyPath)}:${serialize(obj[key], keyPath, ancestors)}`);
  }
  ancestors.delete(obj);
  return `{${parts.join(',')}}`;
}

/**
 * 値を正準化 C で文字列にする。許すのは plain object・配列・整形式の文字列・有限の number・boolean・null だけで、
 * それ以外は `SpecV1Error` (code は `CanonicalizationErrorCode`) を投げる。
 */
export function canonicalizeV1(value: unknown): string {
  return serialize(value, '$', new Set());
}
