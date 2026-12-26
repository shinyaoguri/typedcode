/** 記録の始まりからの時間 (ms) を `分:秒` で書く。時刻は検証前の proof の値なので、数でなければ `-` */
export function elapsedText(ms: number): string {
  if (!Number.isFinite(ms)) return '-';
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
