/**
 * 試験を開くリンク (#1603 / ADR-1603) の符号化。封印された `.tcexam` を、URL の `#` の後ろに
 * `#tcexam=<base64url(gzip(JSON))>` の形で入れる。
 *
 * - `#` の後ろはブラウザがサーバへ送らないので、試験ファイルはどこのサーバにも渡らない
 * - 監督コードなしの試験 (ADR-1624) は、`cipher.ciphertext` の代わりに暗号化の前の文字列 `cipher.plaintext` を運び、読むときに
 *   封印し直して元のファイルに戻す (#1630)。暗号文は圧縮が効かないが、問題はよく縮む。固定値は公開なので、隠すものは減らない
 * - ここは運ぶだけで、署名は見ない。読む側 (editor) は、ファイルを選んだときと同じ検査を通す
 * - 読む側に届く値は誰でも作れる。展開した大きさに上限を置き、形の違う値は throw せずに `null` にする
 */

import { isPlainObjectV1 } from '../specs/typingProofV1/canonical.js';
import { base64ToBytes, bytesToBase64 } from '../utils/base64.js';
import { type ExamPackageFileV2, parseExamPackageV2 } from './examPackageV2.js';
import { openExamWithoutProctorCode, resealExamWithoutProctorCode } from './examWithoutProctorCode.js';

/** `#` の後ろの名前 */
const EXAM_LINK_PREFIX = '#tcexam=';

/**
 * リンクに入れる `#…` の長さの上限 (文字)。Chromium は 2 MB を超える URL を開くと中身を落とす (実測)。ほかのブラウザ・
 * SEB・学習管理システムの上限は分からないので、大きめに余裕を取る。文章とコードだけの試験は、この数十分の一で済む
 */
export const MAX_EXAM_LINK_LENGTH = 500_000;

/**
 * 展開した中身の上限 (バイト)。gzip は小さな入力から大きな出力を作れるので、読む側が先に打ち切る。封印し直したファイル (ASCII の
 * base64 が大半) にも同じ値を当て、読む側へ渡る大きさが、暗号文を運ぶリンクより大きくならないようにする
 */
const MAX_EXPANDED_BYTES = 4 * 1024 * 1024;

/** `location.hash` が、試験を開くリンクのものか (中身が読めるかは見ない) */
export function isExamLinkHash(hash: string): boolean {
  return hash.startsWith(EXAM_LINK_PREFIX);
}

/** 試験ファイルの JSON を `#tcexam=…` にする。長すぎてリンクにできなければ null */
export async function encodeExamLinkHash(json: string): Promise<string | null> {
  return (await packOpened(json).catch(() => null)) ?? pack(json);
}

/** 監督コードなしの試験を、暗号文の代わりに暗号化の前の文字列を運ぶ形にする。それ以外と、元のファイルに戻せないものは null */
async function packOpened(json: string): Promise<string | null> {
  const parsed = parseExamPackageV2(parseJson(json));
  if (!parsed.ok) return null;
  const { file } = parsed;
  const plaintext = await openExamWithoutProctorCode(file);
  if (plaintext === null) return null;
  const { ciphertext: _ciphertext, ...cipher } = file.cipher;
  const hash = await pack(JSON.stringify({ ...file, cipher: { ...cipher, plaintext } }));
  // 読む側と同じ手順で戻して確かめる (暗号文の一致も、読む側の上限も、ここで一度に見る)
  return hash !== null && (await decodeExamLinkHash(hash)) === JSON.stringify(file) ? hash : null;
}

async function pack(json: string): Promise<string | null> {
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
    const text = await expand(bytes);
    return text === null ? null : await resealFromLink(text);
  } catch {
    return null;
  }
}

/** 暗号化の前の文字列を運んできた JSON を、封印されたファイルの JSON に戻す。戻せなければ null か throw。ほかの文字列はそのまま返す */
async function resealFromLink(text: string): Promise<string | null> {
  const input = parseJson(text);
  if (!isPlainObjectV1(input) || !isPlainObjectV1(input.cipher)) return text;
  const { plaintext, ...cipher } = input.cipher;
  if (plaintext === undefined || cipher.ciphertext !== undefined) return text;
  if (typeof plaintext !== 'string') return null;
  // 残りの項目の形は、読む側がファイルとして検査する
  const { kdf } = input as Pick<ExamPackageFileV2, 'kdf'>;
  const sealed = await resealExamWithoutProctorCode(kdf, cipher.iv as string, plaintext);
  if (sealed === null) return null;
  const json = JSON.stringify({ ...input, cipher: { ...cipher, ciphertext: sealed.ciphertext } });
  return json.length > MAX_EXPANDED_BYTES ? null : json;
}

/** JSON として読めなければ undefined */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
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
