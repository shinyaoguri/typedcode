/**
 * p5.js の runner が返した canvas の画像 (#1297) を、保存してよいか親で確かめる。runner の中は学習者のコードと同じ realm なので、
 * 申告された寸法も中身も信用しない。画像は展開せず、PNG の署名と先頭の IHDR チャンクだけを読む。
 */

/** 画像を保存できなかった理由。`ended` = 返事の前に run が終わった、`invalid` = 返ってきた中身が下の検査に合わない */
export type SavedImageFailure = 'no-canvas' | 'failed' | 'invalid' | 'timeout' | 'ended';

export type SavedImageResult = { ok: true; bytes: ArrayBuffer } | { ok: false; reason: SavedImageFailure };

/** 一辺の上限 (画素)。Chromium の canvas が描ける面積の上限が 16384 × 16384 */
export const MAX_SAVED_IMAGE_SIDE = 16_384;

/** バイト数の上限。4K (3840 × 2160) の canvas は、圧縮しない RGBA でも 32 MiB に収まるので、その 2 倍 */
export const MAX_SAVED_IMAGE_BYTES = 64 * 1024 * 1024;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** IHDR チャンクの長さ (13) と名前。署名の直後に必ず来る */
const IHDR_HEAD = [0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
/** 署名 8 + IHDR チャンク 25 (長さ 4・名前 4・中身 13・CRC 4) */
const IHDR_END = 33;

/** 上限に収まる PNG で、IHDR の寸法が申告どおりなら true */
export function isSavableImage(image: { width: number; height: number; bytes: ArrayBuffer }): boolean {
  const { width, height, bytes } = image;
  if (bytes.byteLength < IHDR_END || bytes.byteLength > MAX_SAVED_IMAGE_BYTES) return false;
  const head = new Uint8Array(bytes, 0, IHDR_END);
  if (![...PNG_SIGNATURE, ...IHDR_HEAD].every((byte, i) => head[i] === byte)) return false;
  const view = new DataView(bytes);
  const sides = [view.getUint32(16), view.getUint32(20)];
  return sides.every((side) => side > 0 && side <= MAX_SAVED_IMAGE_SIDE) && sides[0] === width && sides[1] === height;
}
