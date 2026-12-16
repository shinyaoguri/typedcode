/**
 * seed から決まる乱数 (#1013)。
 *
 * 1 本の乱数列を全セッションで分け合うと、要求の到着順 (実行のたびに揺れる) で結果が変わる。そこで、用途とセッションを
 * 名前 (`label`) に入れて別々の列・別々の値にし、どの順に引いても同じ結果にする。
 */

import { createHash } from 'node:crypto';

/** `(seed, label)` だけで決まる `[0, 1)` の値 */
export function seededUnit(seed: number, label: string): number {
  return createHash('sha256').update(`${seed}:${label}`).digest().readUInt32BE(0) / 2 ** 32;
}

/** `(seed, label)` だけで決まる `[0, 1)` の乱数列。n 回目の値は、ほかの列を何回引いたかに依らない */
export function seededRandom(seed: number, label: string): () => number {
  let drawn = 0;
  return () => seededUnit(seed, `${label}#${drawn++}`);
}

/** `(seed, label)` だけで決まる 64 桁の hex (合成データのハッシュ) */
export function seededHex64(seed: number, label: string): string {
  return createHash('sha256').update(`${seed}:${label}`).digest('hex');
}
