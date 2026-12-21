/**
 * バイト列と標準の Base64 (詰めあり) の変換。封印した試験 (`exam/examPackage.ts`) と、教材ファイル入りの
 * 授業の配布物 (`exam/classPackage.ts`。数 MiB になる) が使う。ブラウザと Node のどちらにもある `btoa` / `atob` で書く。
 */

/** `String.fromCharCode` に一度に渡す数。引数が多すぎるとスタックが溢れ、1 文字ずつ足すと大きな中身で遅い */
const CHUNK = 0x8000;

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/** 復号する。`atob` は空白や詰めの省略を許すので、正準な形かは呼び出し側が確かめる。読めなければ throw */
export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
