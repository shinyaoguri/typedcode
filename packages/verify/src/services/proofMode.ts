/**
 * proof の自己申告モード (ADR-0011) の入力検証。
 *
 * `ExportedProof.mode` は型の上では union だが、実体は `JSON.parse` の結果を cast した
 * だけなので実行時は任意の文字列が入りうる。攻撃者が組み立てた proof.json の値をそのまま
 * 表示層へ流すと、i18n の `t()` が未登録キーをキー文字列のまま返す性質と組み合わさって
 * 任意の文字列が innerHTML に到達する (#210)。UI へ渡す前にここで allowlist に落とす。
 *
 * `mode` は保証の導出 (ADR-0020) にも合否にも使わない。使うのはモードチップの表示と、署名チェックポイントが 1 つも無いことの
 * 重さ (`TrustCalculator`。練習なら note) だけ。未知の値は捨てて「モード不明」にし、推測して既知の値に寄せない。
 * legacy (1.2.0) の `mode` はハッシュの対象外で書き換えられるが、変わるのはこの重さだけで、署名が無いことは時刻の文に必ず出る。
 */

/** UI が受理する自己申告モード。shared の `ExportedProof['mode']` と同じ集合。 */
export const PROOF_MODES = ['casual', 'class', 'assignment', 'exam'] as const;

export type ProofMode = (typeof PROOF_MODES)[number];

/**
 * allowlist に一致する値だけを返す。未知の値・非文字列は `undefined` (= モードチップを出さない)。
 */
export function normalizeProofMode(value: unknown): ProofMode | undefined {
  if (typeof value !== 'string') return undefined;
  return PROOF_MODES.find((mode) => mode === value);
}
