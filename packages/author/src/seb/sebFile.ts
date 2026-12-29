/**
 * Safe Exam Browser の設定ファイル (`.seb`) を読み、設定の値と Config Key を返す (#1599)。
 *
 * 入れ物は 3 通りある: gzip した XML、`plnd` で始まる暗号化なしの形 (外と中のどちらも gzip があり得る)、
 * 圧縮していない XML。暗号化されたものは開かず、種類を分けて返す。
 */

import { decodeText } from '../workspace/textFile.js';
import { computeConfigKey } from './configKey.js';
import { type PlistError, parseSebPlist, type SebDict } from './plist.js';

export type SebFileError =
  | PlistError
  | { kind: 'broken'; part: 'gzip' }
  /** パスワード (`pswd` / `pwcc`) か公開鍵 (`pkhs` / `phsk`) で暗号化されている */
  | { kind: 'encrypted'; scheme: 'password' | 'public-key' }
  | { kind: 'not-seb' }
  | { kind: 'too-large' };

export type SebFileResult =
  /** `settings` は `originatorVersion` も含む、ファイルに書かれたままの設定 */
  { ok: true; settings: SebDict; configKey: string } | { ok: false; error: SebFileError };

/** ファイルと、ほどいた中身の、それぞれの大きさの上限 */
export const MAX_SEB_BYTES = 5 * 1024 * 1024;

/** 1 回に渡す圧縮データの大きさ。ブラウザは渡した分をまとめてほどくので、小さく区切って上限を効かせる */
const GZIP_CHUNK_BYTES = 16 * 1024;

const PREFIX_BYTES = 4;
const PLAIN_PREFIX = 'plnd';
const ENCRYPTED_PREFIXES: ReadonlyMap<string, 'password' | 'public-key'> = new Map([
  ['pswd', 'password'],
  ['pwcc', 'password'],
  ['pkhs', 'public-key'],
  ['phsk', 'public-key'],
]);

type Unpacked = { ok: true; bytes: Uint8Array } | { ok: false; error: SebFileError };

/** `.seb` のバイト列を読む。読めない理由は、例外でなく `error` で返す */
export async function readSebFile(bytes: Uint8Array): Promise<SebFileResult> {
  const unpacked = await unpack(bytes);
  if (!unpacked.ok) return unpacked;
  if (!startsWithXmlDeclaration(unpacked.bytes)) return { ok: false, error: { kind: 'not-seb' } };
  const xml = decodeText(unpacked.bytes);
  if (xml === null) return { ok: false, error: { kind: 'broken', part: 'xml' } };
  // 先頭の空白は許す。XML 宣言の前に空白があると DOMParser が断る
  const parsed = parseSebPlist(xml.trimStart());
  if (!parsed.ok) return parsed;
  return { ok: true, settings: parsed.settings, configKey: await computeConfigKey(parsed.settings) };
}

/** gzip と `plnd` を外す */
async function unpack(bytes: Uint8Array): Promise<Unpacked> {
  if (bytes.length > MAX_SEB_BYTES) return { ok: false, error: { kind: 'too-large' } };
  const outer = await gunzipIfNeeded(bytes);
  if (!outer.ok) return outer;
  const prefix = asciiHead(outer.bytes, PREFIX_BYTES);
  const scheme = ENCRYPTED_PREFIXES.get(prefix);
  if (scheme) return { ok: false, error: { kind: 'encrypted', scheme } };
  return prefix === PLAIN_PREFIX ? gunzipIfNeeded(outer.bytes.subarray(PREFIX_BYTES)) : outer;
}

async function gunzipIfNeeded(bytes: Uint8Array): Promise<Unpacked> {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return { ok: true, bytes };
  let offset = 0;
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(offset, offset + GZIP_CHUNK_BYTES));
      offset += GZIP_CHUNK_BYTES;
    },
  });
  const reader = source.pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_SEB_BYTES) {
        reader.cancel().catch(() => {});
        return { ok: false, error: { kind: 'too-large' } };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, error: { kind: 'broken', part: 'gzip' } };
  }
  const result = new Uint8Array(size);
  let position = 0;
  for (const chunk of chunks) {
    result.set(chunk, position);
    position += chunk.length;
  }
  return { ok: true, bytes: result };
}

/** XML 宣言で始まるか (UTF-8 の BOM と先頭の空白は許す) */
function startsWithXmlDeclaration(bytes: Uint8Array): boolean {
  return /^(\u00ef\u00bb\u00bf)?\s*<\?xm/i.test(asciiHead(bytes, 256));
}

function asciiHead(bytes: Uint8Array, length: number): string {
  return String.fromCharCode(...bytes.subarray(0, length));
}
