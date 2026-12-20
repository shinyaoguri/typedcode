/**
 * checkpoint 鍵の環境をどこまで信頼するか (#321)。
 *
 * registry には production・staging・beta の鍵が並ぶ (`registry.ts`)。検証器は registry の全鍵で署名を検証し、
 * そのあとで鍵の環境を信頼するかを決める。信頼しない環境の鍵の証拠 (sessionStartToken・署名 cp) は
 * 「無い」ものとして扱い、時刻アンカーに数えない。整合性と総合の `valid` は落とさない (改ざんではない)。
 *
 * 信頼する環境の決め方はここ 1 か所に置き、verify-cli (`--allow-staging-keys` / `--allow-beta-keys`) と
 * verify (staging / beta のビルド) が同じ関数を呼ぶ (結論を食い違わせない)。
 */

import type { CheckpointKeyEnvironment } from './registry.js';

/**
 * 既定で信頼する環境。development は gitignore 済みの localKeys.ts の鍵で、本番の配信物と CI の
 * 検証器には載らない (#338)。手元の dev / e2e の鍵を通すために信頼する。
 */
export const DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS: readonly CheckpointKeyEnvironment[] = Object.freeze([
  'production',
  'development',
]);

/** すべての環境。受理の判断をしない自己点検 (editor の export 直後の検証) のように、環境で区別しないときに使う */
export const ALL_CHECKPOINT_KEY_ENVIRONMENTS: readonly CheckpointKeyEnvironment[] = Object.freeze([
  'production',
  'staging',
  'beta',
  'development',
]);

/**
 * 検証器が信頼する環境を返す。staging と beta は、それぞれ明示したときだけ足す (#321 / #845)。
 *
 * - `allowStaging`: verify-cli の `--allow-staging-keys` と、staging 用にビルドした verify
 * - `allowBeta`: verify-cli の `--allow-beta-keys` と、beta 用にビルドした verify
 *
 * 2 つは独立していて、片方の許可でもう片方を信頼しない (「すべての環境」を返す近道を作らない。環境を足したときに、
 * 既存の許可がその環境まで信頼してしまう)。並びは `ALL_CHECKPOINT_KEY_ENVIRONMENTS` の順 (結果の
 * `trust.snapshot.digest` の入力になる)。
 */
export function trustedCheckpointKeyEnvironments(options: {
  allowStaging: boolean;
  allowBeta: boolean;
}): readonly CheckpointKeyEnvironment[] {
  const allowed: CheckpointKeyEnvironment[] = [];
  if (options.allowStaging) allowed.push('staging');
  if (options.allowBeta) allowed.push('beta');
  if (allowed.length === 0) return DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS;
  const trusted = [...DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS, ...allowed];
  return Object.freeze(ALL_CHECKPOINT_KEY_ENVIRONMENTS.filter((environment) => trusted.includes(environment)));
}

/**
 * 署名は registry の鍵で検証できたが、その鍵の環境を信頼しなかった証拠の鍵 (#321)。
 * keyId は registry の値 (proof 由来の未登録の値ではない)。
 */
export interface UntrustedEnvironmentKey {
  keyId: string;
  /** registry のエントリの環境。エントリに環境が無かった (型を通らない JSON の registry) ときは付かない */
  environment?: CheckpointKeyEnvironment;
}

/**
 * 鍵の環境を信頼するか。環境の無いエントリ・知らない値は信頼しない (fail-closed。registry.ts は型と
 * `registryFormat.test.ts` が環境を強制するが、JSON から読んだ registry を注入されたときに素通しさせない)。
 */
export function isCheckpointKeyEnvironmentTrusted(
  environment: unknown,
  trusted: readonly CheckpointKeyEnvironment[]
): boolean {
  return typeof environment === 'string' && (trusted as readonly string[]).includes(environment);
}
