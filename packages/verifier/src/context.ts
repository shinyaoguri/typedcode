/**
 * `verifyProof` の options の検査と、shared の仕様別の入口に渡す context の組み立て (#811 段階 E)。
 *
 * - 信頼と評価時刻は必須の入力で、欠けていれば TypeError (既定の registry や実行時の時計に黙って落とさない)
 * - shared に渡すのは、ここで名前を挙げた options の値だけ。options を spread しない: 未知のキー (たとえば
 *   `examBindingVerified`) を素通しにすると、「束縛は検証済み」と申告する口が shared の入口の変更 1 つで開く (ADR-0054 §1)
 */

import type { SpecAcceptancePolicy, SpecVerificationContext } from '@typedcode/shared';
import type { AcceptancePolicy, SubmissionLimits, VerifyOptions } from './types.js';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * options の必須の値と形を確かめる。欠けていれば throw する (呼び出し側の誤り)。
 * `limits` と `policy.acceptedSpecs` の中身は shared の入口が確かめる。`caller` はエラー文に出す関数名。
 */
export function assertVerifyOptions(options: VerifyOptions, caller = 'verifyProof'): void {
  const value: unknown = options;
  if (!isObject(value)) {
    throw new TypeError(`${caller}: options with trust and evaluationTime are required`);
  }
  const trust = value.trust;
  if (
    !isObject(trust) ||
    !Array.isArray(trust.checkpointKeys) ||
    !Array.isArray(trust.checkpointKeyEnvironments) ||
    !Array.isArray(trust.examAuthorityKeys)
  ) {
    throw new TypeError(
      `${caller}: options.trust.checkpointKeys, checkpointKeyEnvironments and examAuthorityKeys are required`
    );
  }
  const evaluationTime = value.evaluationTime;
  if (typeof evaluationTime !== 'string' || !Number.isFinite(Date.parse(evaluationTime))) {
    throw new TypeError(`${caller}: options.evaluationTime must be an ISO 8601 date string`);
  }
  if (value.mode !== undefined && value.mode !== 'full' && value.mode !== 'fast') {
    throw new TypeError(`${caller}: options.mode must be 'full' or 'fast'`);
  }
  if (value.policy !== undefined && (!isObject(value.policy) || Array.isArray(value.policy))) {
    throw new TypeError(`${caller}: options.policy must be an object`);
  }
}

/**
 * 上限の形を確かめる。数でない値は比較が常に偽になって上限が黙って外れるので、0 以上の整数でなければ throw する
 * (呼び出し側の誤り)
 */
export function assertLimits(limits: SubmissionLimits | undefined, caller: string): void {
  const value: unknown = limits;
  if (value === undefined) return;
  if (!isObject(value)) throw new TypeError(`${caller}: options.limits must be an object`);
  for (const name of ['maxEntries', 'maxTotalBytes', 'maxEvents']) {
    const limit = value[name];
    if (limit !== undefined && (!Number.isInteger(limit) || (limit as number) < 0)) {
      throw new TypeError(`${caller}: options.limits.${name} must be a non-negative integer`);
    }
  }
}

/** 受理方針のうち、名前を挙げた要件だけを写す (立てていない要件は渡さない = shared が false に倒す) */
function copyPolicy(policy: AcceptancePolicy): SpecAcceptancePolicy {
  const copy: SpecAcceptancePolicy = {};
  if (policy.requireRootAnchor !== undefined) copy.requireRootAnchor = policy.requireRootAnchor;
  if (policy.requireAnchorDensity !== undefined) copy.requireAnchorDensity = policy.requireAnchorDensity;
  if (policy.requireSignedCheckpoints !== undefined) copy.requireSignedCheckpoints = policy.requireSignedCheckpoints;
  if (policy.requireTerminalAnchor !== undefined) copy.requireTerminalAnchor = policy.requireTerminalAnchor;
  if (policy.acceptedSpecs !== undefined) copy.acceptedSpecs = policy.acceptedSpecs;
  return copy;
}

/** shared の入口に渡す context を、options の名前を挙げた値だけから組む (`assertVerifyOptions` を通した後で呼ぶ) */
export function toSpecContext(options: VerifyOptions): SpecVerificationContext {
  const { trust } = options;
  const context: SpecVerificationContext = {
    mode: options.mode ?? 'full',
    trust: {
      ...(trust.label !== undefined ? { label: trust.label } : {}),
      checkpointKeys: trust.checkpointKeys,
      checkpointKeyEnvironments: trust.checkpointKeyEnvironments,
      examAuthorityKeys: trust.examAuthorityKeys,
    },
    evaluationTime: options.evaluationTime,
  };
  if (options.policy !== undefined) context.policy = copyPolicy(options.policy);
  if (options.examPackage !== undefined) context.examPackage = options.examPackage;
  if (options.submissionTimeMs !== undefined) context.submissionTimeMs = options.submissionTimeMs;
  if (options.limits !== undefined) context.limits = options.limits;
  if (options.signal !== undefined) context.signal = options.signal;
  if (options.onProgress !== undefined) context.onProgress = options.onProgress;
  return context;
}
