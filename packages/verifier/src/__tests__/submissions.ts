/**
 * 提出物のテストの材料 (#1254)。proof は shared の凍結 proof (`fixtures.ts`) のまま使い、ZIP とフォルダはここで組む。
 */

import JSZip from 'jszip';
import type { SubmissionFile } from '../index.js';
import { loadLegacyProof, type ProofJson } from './fixtures.js';

/** パス → 中身 */
export type Entries = Record<string, string | Uint8Array>;

const ENCODER = new TextEncoder();

export function bytesOf(content: string | Uint8Array): Uint8Array {
  return typeof content === 'string' ? ENCODER.encode(content) : content;
}

export async function zipOf(entries: Entries): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [path, content] of Object.entries(entries)) zip.file(path, content);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

export function filesOf(entries: Entries): SubmissionFile[] {
  return Object.entries(entries).map(([path, content]) => ({ path, bytes: bytesOf(content) }));
}

/** 展開後のバイト数の合計 */
export function totalBytes(entries: Entries): number {
  return Object.values(entries).reduce((sum, content) => sum + bytesOf(content).length, 0);
}

/**
 * `name` のエントリの申告サイズ (ローカルヘッダと中央ディレクトリの `uncompressedSize`) を `declared` に書き換える。
 * 申告値の検査を通り、展開して初めて大きさの分かる ZIP になる (#234)。
 */
export function forgeDeclaredSize(zip: Uint8Array, name: string, declared: number): Uint8Array {
  const bytes = zip.slice();
  const view = new DataView(bytes.buffer);
  // コメントの無い ZIP なので、終端レコードは末尾の 22 バイト
  const end = bytes.length - 22;
  if (view.getUint32(end, true) !== 0x06054b50) throw new Error('end of central directory not found');
  let record = view.getUint32(end + 16, true);
  while (view.getUint32(record, true) === 0x02014b50) {
    const nameLength = view.getUint16(record + 28, true);
    if (new TextDecoder().decode(bytes.subarray(record + 46, record + 46 + nameLength)) === name) {
      view.setUint32(record + 24, declared, true);
      view.setUint32(view.getUint32(record + 42, true) + 22, declared, true);
      return bytes;
    }
    record += 46 + nameLength + view.getUint16(record + 30, true) + view.getUint16(record + 32, true);
  }
  throw new Error(`entry not found: ${name}`);
}

/**
 * `name` のエントリの圧縮データを 0xff で塗りつぶす。ZIP の読み込み (中央ディレクトリ) は通り、そのエントリを展開したときに
 * だけ失敗する (DEFLATE の予約のブロック型)。`zipOf` の ZIP (DEFLATE・コメント無し) にだけ使う
 */
export function corruptEntry(zip: Uint8Array, name: string): Uint8Array {
  const bytes = zip.slice();
  const view = new DataView(bytes.buffer);
  const end = bytes.length - 22;
  if (view.getUint32(end, true) !== 0x06054b50) throw new Error('end of central directory not found');
  let record = view.getUint32(end + 16, true);
  while (view.getUint32(record, true) === 0x02014b50) {
    const nameLength = view.getUint16(record + 28, true);
    if (new TextDecoder().decode(bytes.subarray(record + 46, record + 46 + nameLength)) === name) {
      const local = view.getUint32(record + 42, true);
      const data = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      bytes.fill(0xff, data, data + view.getUint32(record + 20, true));
      return bytes;
    }
    record += 46 + nameLength + view.getUint16(record + 30, true) + view.getUint16(record + 32, true);
  }
  throw new Error(`entry not found: ${name}`);
}

/**
 * タブ名 `filename` の正直な proof (legacy 1.2.0 の凍結 proof。`filename` はチェーンの外の自己申告なので、替えても有効なまま)。
 * 同梱ソースの期待名は `<filename>.js`、本文は `HONEST_CONTENT`。
 */
export function honestProof(filename: string): ProofJson {
  return { ...loadLegacyProof('casual-anchored'), filename };
}

export const HONEST_CONTENT = loadLegacyProof('casual-anchored').content as string;

/** 提出物に入れる proof の JSON */
export function proofJson(proof: ProofJson): string {
  return JSON.stringify(proof);
}

/** 正直なタブ 1 つ (proof とソース) */
export function honestTab(filename: string): Entries {
  return { [`${filename}_proof.json`]: proofJson(honestProof(filename)), [`${filename}.js`]: HONEST_CONTENT };
}

/** `pending` が reject した値。reject しなければ失敗にする */
export async function rejectionOf(pending: Promise<unknown>): Promise<unknown> {
  return pending.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error
  );
}
