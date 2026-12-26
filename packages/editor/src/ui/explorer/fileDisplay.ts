/** ファイルの名前と大きさの表示 (#705) */

/** 大きさの表示 (上限の定数がちょうど `16 MiB` になる 1024 進) */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const [value, unit] = bytes < 1024 * 1024 ? [bytes / 1024, 'KiB'] : [bytes / (1024 * 1024), 'MiB'];
  return `${Number(value.toFixed(1))} ${unit}`;
}

/** 見えない文字を `\u{202e}` の形に直した名前 (表示だけ。並びを逆にする文字などで、別の名前に見せないため) */
export function visibleFileName(name: string): string {
  return name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);
}
