/**
 * export ZIP の README を、入っている proof の仕様ごとに書き分けるための材料 (#937 / #611)。
 *
 * editor の既定は typing-proof@1 (#937) だが、切り替えより前に作られて復元された legacy のタブは legacy のまま
 * 記録を続ける (#916 の決定 3)。そのため移行中は 1 つの ZIP に両方の仕様の proof が混ざりうる。README は
 * 入っている仕様だけを、その仕様の値 (PoSW の反復数など) で書く。反復数は shared の定数から取り、ここに書き写さない。
 */

import { POSW_ITERATIONS, typingProofV1 } from '@typedcode/shared';

/** README が書き分ける proof の仕様 (タブの記録の仕様と同じ値) */
export type ReadmeProofSpec = 'typing-proof@1' | 'legacy';

/** README に載せる仕様の表示名 */
export const README_PROOF_SPEC_LABEL: Record<ReadmeProofSpec, string> = {
  'typing-proof@1': 'typing-proof@1',
  legacy: 'legacy 1.2.0',
};

/** 仕様ごとの PoSW の反復数 (typing-proof@1 = 1,000、legacy 1.2.0 = 10,000) */
export const README_POSW_ITERATIONS: Record<ReadmeProofSpec, number> = {
  'typing-proof@1': typingProofV1.POSW_ITERATIONS_V1,
  legacy: POSW_ITERATIONS,
};

/**
 * README で説明する仕様。ZIP に入っている proof の仕様を重複なく、typing-proof@1 → legacy の順に返す。
 * 仕様が渡されない (または空の) ときは、どちらの proof が入っていても読めるよう両方を返す。
 */
export function describedProofSpecs(specs: readonly ReadmeProofSpec[] | undefined): ReadmeProofSpec[] {
  const order: ReadmeProofSpec[] = ['typing-proof@1', 'legacy'];
  if (!specs || specs.length === 0) return order;
  return order.filter((spec) => specs.includes(spec));
}

/** 反復数の表記 (3 桁区切り。ロケールに依らず `1,000` / `10,000`) */
export function formatIterations(spec: ReadmeProofSpec): string {
  return README_POSW_ITERATIONS[spec].toLocaleString('en-US');
}

/** 技術仕様の表の PoSW の行の値。仕様が 1 つなら `1,000 (typing-proof@1)`、複数なら ` / ` で並べる */
export function formatPoswIterationsCell(specs: readonly ReadmeProofSpec[]): string {
  return specs.map((spec) => `${formatIterations(spec)} (${README_PROOF_SPEC_LABEL[spec]})`).join(' / ');
}

/** proof ファイルの一覧の 1 行。仕様が分かればファイル名の後ろに添える */
export function formatProofFileLine(filename: string, spec: ReadmeProofSpec | undefined): string {
  return spec ? `- \`${filename}\` (${README_PROOF_SPEC_LABEL[spec]})` : `- \`${filename}\``;
}
