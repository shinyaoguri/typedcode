/** UTF-8 のテキストのファイルかどうかを、バイト列で見分ける (#1509 / #1512) */

/** UTF-8 のテキストとして読む。NUL を含む・UTF-8 でないファイル (画像・Shift_JIS など) は null */
export function decodeText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
