import { TypingProof, type StoredEvent } from '@typedcode/shared';

/**
 * 記録済みイベントの `type` の読み取りを数える TypingProof (#1080 / #1088)。
 *
 * 打鍵のたび・待機のたびに記録の状態 (件数・現在のハッシュ・PoSW 待ちの件数) を読む経路が、履歴を走査しない
 * (`getStats()` の種別の集計をしない) ことを確かめるのに使う。events は `length` 件の偽のイベントで、
 * 初期化はしない (記録はできない)。`getStats` は spy 済みで、呼んだ回数を `getStatsCalls()` で読める
 * (呼ぶと実物の集計が走り、`type` を件数ぶん読む)。
 */
export function typeCountingProof(length: number): {
  proof: TypingProof;
  typeReads: () => number;
  getStatsCalls: () => number;
} {
  const proof = new TypingProof();
  let typeReads = 0;
  proof.events = Array.from({ length }, (_, i) => {
    const event = { sequence: i, hash: `h${i}` } as unknown as StoredEvent;
    Object.defineProperty(event, 'type', {
      get: () => {
        typeReads += 1;
        return 'keyDown';
      },
    });
    return event;
  });
  let getStatsCalls = 0;
  const getStats = proof.getStats.bind(proof);
  proof.getStats = () => {
    getStatsCalls += 1;
    return getStats();
  };
  return { proof, typeReads: () => typeReads, getStatsCalls: () => getStatsCalls };
}
