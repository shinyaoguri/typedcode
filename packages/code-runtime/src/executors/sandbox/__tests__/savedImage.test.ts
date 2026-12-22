/**
 * p5.js の runner が返した画像を保存してよいかの検査 (#1297)。1 件ずつ、正しい PNG から 1 か所だけを変えて拒むことを見る。
 */

import { describe, expect, it } from 'vitest';
import { isSavableImage, MAX_SAVED_IMAGE_BYTES, MAX_SAVED_IMAGE_SIDE } from '../savedImage.js';

/** 署名と IHDR だけの PNG (検査が読むのはここまで)。`total` は全体のバイト数 */
function png(width: number, height: number, total = 33): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(total);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

const check = (bytes: Uint8Array<ArrayBuffer>, width = 320, height = 200) =>
  isSavableImage({ width, height, bytes: bytes.buffer });

describe('isSavableImage', () => {
  it('accepts a PNG whose header has the size the runner reported, up to the limits', () => {
    expect(check(png(320, 200))).toBe(true);
    const side = MAX_SAVED_IMAGE_SIDE;
    expect(check(png(side, side, MAX_SAVED_IMAGE_BYTES), side, side)).toBe(true);
  });

  it('refuses data without the PNG signature', () => {
    const bytes = png(320, 200);
    bytes.set([0xff, 0xd8, 0xff], 0); // JPEG
    expect(check(bytes)).toBe(false);
  });

  it('refuses a PNG that does not start with an IHDR chunk', () => {
    const bytes = png(320, 200);
    bytes.set(new TextEncoder().encode('IDAT'), 12);
    expect(check(bytes)).toBe(false);
  });

  it('refuses data that ends before the header does', () => {
    expect(check(png(320, 200).slice(0, 32))).toBe(false);
    expect(check(new Uint8Array())).toBe(false);
  });

  it('refuses a width or height other than the reported one', () => {
    expect(check(png(321, 200))).toBe(false);
    expect(check(png(320, 201))).toBe(false);
  });

  it('refuses an empty or oversized side even when the report agrees', () => {
    const over = MAX_SAVED_IMAGE_SIDE + 1;
    for (const [width, height] of [
      [0, 200],
      [320, 0],
      [over, 200],
      [320, over],
    ] as const) {
      expect(check(png(width, height), width, height), `${width}x${height}`).toBe(false);
    }
  });

  it('refuses data one byte over the size limit', () => {
    expect(check(png(320, 200, MAX_SAVED_IMAGE_BYTES + 1))).toBe(false);
  });
});
