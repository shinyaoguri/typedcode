/**
 * 試験を開くリンク (#1603 / ADR-1603) の符号化。封印されたままの `.tcexam` を、URL の `#` の後ろに
 * `#tcexam=<base64url(gzip(JSON))>` の形で入れる。
 *
 * - `#` の後ろはブラウザがサーバへ送らないので、試験ファイルはどこのサーバにも渡らない
 * - ここは運ぶだけで、中身の形式も署名も見ない。読む側 (editor) は、ファイルを選んだときと同じ検査を通す
 * - 読む側に届く値は誰でも作れる。展開した大きさに上限を置き、形の違う値は throw せずに `null` にする
 */

import { base64ToBytes, bytesToBase64 } from '../utils/base64.js';

/** `#` の後ろの名前 */
const EXAM_LINK_PREFIX = '#tcexam=';

/**
 * リンクに入れる `#…` の長さの上限 (文字)。Chromium は 2 MB を超える URL を開くと中身を落とす (実測)。ほかのブラウザ・
 * SEB・学習管理システムの上限は分からないので、大きめに余裕を取る。文章とコードだけの試験は、この数十分の一で済む
 */
export const MAX_EXAM_LINK_LENGTH = 500_000;

/** 展開した中身の上限 (バイト)。gzip は小さな入力から大きな出力を作れるので、読む側が先に打ち切る */
const MAX_EXPANDED_BYTES = 4 * 1024 * 1024;

/** `location.hash` が、試験を開くリンクのものか (中身が読めるかは見ない) */
export function isExamLinkHash(hash: string): boolean {
  return hash.startsWith(EXAM_LINK_PREFIX);
}

/** 試験ファイルの JSON を `#tcexam=…` にする。長すぎてリンクにできなければ null */
export async function encodeExamLinkHash(json: string): Promise<string | null> {
  const compressed = await new Response(
    new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))
  ).arrayBuffer();
  const body = bytesToBase64(new Uint8Array(compressed)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  const hash = `${EXAM_LINK_PREFIX}${body}`;
  return hash.length > MAX_EXAM_LINK_LENGTH ? null : hash;
}

/** `#tcexam=…` から試験ファイルの JSON の文字列を取り出す。途中で切れた・壊れた・大きすぎる値なら null */
export async function decodeExamLinkHash(hash: string): Promise<string | null> {
  if (!isExamLinkHash(hash) || hash.length > MAX_EXAM_LINK_LENGTH) return null;
  try {
    const bytes = base64ToBytes(hash.slice(EXAM_LINK_PREFIX.length).replaceAll('-', '+').replaceAll('_', '/'));
    return await expand(bytes);
  } catch {
    return null;
  }
}

async function expand(bytes: Uint8Array): Promise<string | null> {
  const reader = new Blob([bytes as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'))
    .getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_EXPANDED_BYTES) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}
