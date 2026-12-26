/**
 * 受理ポリシー (#296 / ADR-0043)
 *
 * 「proof は改ざんされていないか」(整合性) と「この proof を採点で受理するか」(受理ポリシー) を
 * 分けて返すためのモジュール。整合性の判定は各仕様の検証器 (legacy 1.2.0 は `verifyProofFile`) が持ち、ここは整合性を通った proof に
 * 対して、採点者が opt-in で足す要件を**判定の材料 (検証済みの値) だけから**評価する純関数を持つ。
 *
 * - ADR-0016 (密度) / ADR-0017 (root アンカー) の gate を一般化したもの。かつて密度 gate は
 *   `verifySignedCheckpoints` の `valid` を落としており、「改ざん」と「証拠が足りない」を機械的に
 *   見分けられなかった
 * - 違反は `valid` / `errorMessage` に畳まず `violations` に code つきで残す
 * - 整合性が落ちた proof ではポリシーを評価しない (改ざん proof の値で「末尾が何件未署名」を語らない)。
 *   評価したかどうかは `AcceptancePolicyResult.evaluated` で分ける (#301 と同じ考え方)
 * - time-box と LMS の受領時刻は入れない (ADR-0013)。自己申告の `proof.mode` も入力に使わない (ADR-0020)
 */

import type { SignedCheckpointsVerificationResult } from './types.js';

/** 採点者が opt-in で足す受理要件。既定はすべて false (= 整合性だけで受理する)。 */
export interface AcceptancePolicy {
  /**
   * root がサーバアンカーされていること (ADR-0017。verify-cli の `--require-root-anchor`)。
   * exam proof の免除は束縛が検証済み (`examBindingVerified`) のときだけ (#131)。束縛を検証して合否を決めるのは
   * 仕様別の入口 `verifyProofBySpec` で、呼び出し側が申告する口は無い (ADR-0054 §1 / #1034)。
   */
  requireRootAnchor?: boolean;
  /**
   * 署名 cp が主張したイベント数 / 時間に対して疎でないこと (ADR-0016。`--require-anchor-density`)。
   * 署名 cp が 0 件の proof は `density: null` で**対象外** (存在を求めるのは `requireSignedCheckpoints`)。
   */
  requireAnchorDensity?: boolean;
  /** 署名 cp が 1 件以上あること (`--require-signed-checkpoints`)。 */
  requireSignedCheckpoints?: boolean;
  /**
   * 最後の署名 cp が最終イベントを指していること (`--require-final-anchor`)。署名 cp が 0 件なら
   * 全イベントが未署名の末尾として数える。イベントが 0 件の proof は対象外 (署名すべき末尾が無い)。
   */
  requireTerminalAnchor?: boolean;
}

/** proof の検証 (`verifyProofFile` / `verifyProofBySpec`) が自分で評価する要件の違反。`evaluateAcceptancePolicy` が返すのはこれだけ */
export type ProofPolicyViolationCode =
  | 'root-anchor-missing'
  | 'anchor-density-sparse'
  | 'signed-checkpoints-missing'
  | 'terminal-anchor-missing';

export type AcceptancePolicyViolationCode =
  | ProofPolicyViolationCode
  | MonitoringViolationCode
  | SebViolationCode
  | InputConditionsViolationCode;

/**
 * 監視証拠の要件 (#722 / ADR-0061) の違反。評価は `monitoringEvidence.ts` の `evaluateMonitoringPolicy` が持つ
 * (proof の外の ZIP の画像を材料にするので、`verifyProofFile` の中では評価しない)。
 */
export type MonitoringViolationCode =
  | 'screenshots-not-inspectable'
  | 'screenshots-not-recorded'
  | 'screenshots-missing'
  | 'screenshots-tampered'
  | 'screen-share-not-recorded'
  | 'screen-share-opted-out';

/**
 * 採点者が opt-in で足す監視証拠の要件 (#722 / ADR-0061。verify-cli の `--require-screenshots` /
 * `--require-screen-share`)。`AcceptancePolicy` と分けてあるのは、材料が proof の外 (ZIP の画像) にあり、
 * `verifyProofFile` / `verifyProofBySpec` に渡しても評価できないため (渡せる型にしない = 黙って無視されない)。
 */
export interface MonitoringPolicy {
  /** その proof のチェーンが記録した撮影の画像が、ZIP にすべてそろい改ざんが無いこと。 */
  requireScreenshots?: boolean;
  /** その proof のチェーンに画面共有の記録があること (空白は報告だけ。閾値は #724 の後)。 */
  requireScreenShare?: boolean;
}

/**
 * SEB の要件 (#1053 / ADR-0064) の違反。照合と評価は `sebEvidence.ts` が持つ。
 * 前の 3 つは照合した結果、後の 4 つは照合の対象にならなかった理由。
 */
export type SebViolationCode =
  | 'seb-config-key-mismatch'
  | 'seb-not-recorded'
  | 'seb-opened-outside'
  | 'seb-unsupported-spec'
  | 'seb-package-not-provided'
  | 'seb-binding-not-verified'
  | 'seb-not-specified';

/**
 * 採点者が opt-in で足す SEB の要件 (#1053 / ADR-0064。verify-cli の `--require-seb`)。`MonitoringPolicy` と同じく、
 * proof の検証には渡せない型にする (検証の結果が出た後に、問題パッケージの SEB の指定と突き合わせて評価する)。
 */
export interface SebPolicy {
  /** 問題パッケージが SEB を指定し、SEB の記録がすべてその Config Key に合い、SEB の外で開いた記録が無いこと。 */
  requireSeb?: boolean;
}

/**
 * 入力条件の要件 (#1324 / ADR-1017 決定 5) の違反。照合と評価は `inputConditions.ts` が持つ。
 * 前の 3 つは照合した結果、後の 3 つは照合できなかった理由。
 */
export type InputConditionsViolationCode =
  | 'external-input-recorded'
  | 'assist-differs'
  | 'assist-declaration-missing'
  | 'input-unsupported-spec'
  | 'input-package-not-provided'
  | 'input-binding-not-verified';

/** 採点者が opt-in で足す入力条件の要件 (verify-cli の `--require-input-conditions`)。`SebPolicy` と同じく、検証の後で評価する。 */
export interface InputConditionsPolicy {
  /** 記録が、問題パッケージの指定した入力条件 (貼り付けと入力の補助) に合うと確かめられること。 */
  requireInputConditions?: boolean;
}

export interface AcceptancePolicyViolation<Code extends AcceptancePolicyViolationCode = AcceptancePolicyViolationCode> {
  code: Code;
  /** 固定の英文 (proof 由来の値を含まない)。verify-cli は `Error:` 行と Policy 節に出す。 */
  message: string;
  /** `terminal-anchor-missing` のときだけ: 最後の署名 cp より後のイベント数 (未署名の末尾)。 */
  unsignedTailEvents?: number;
  /** `screenshots-missing` のときだけ: チェーンが記録したのに ZIP に画像がそろわない撮影の数。 */
  missingImages?: number;
  /** `screenshots-missing` のときだけ: ZIP の `screenshots/manifest.json` が 1 件以上の entry を挙げていたか (無い・空は false)。 */
  manifestPresent?: boolean;
  /** `screenshots-tampered` のときだけ: その proof に帰属する画像のうちハッシュが合わない数。 */
  tamperedImages?: number;
}

export interface AcceptancePolicyResult<Code extends AcceptancePolicyViolationCode = AcceptancePolicyViolationCode> {
  /** 適用した要件。立てなかったものも false で残す (何を求めたかを結果だけから読めるように)。 */
  applied: Required<AcceptancePolicy>;
  /**
   * ポリシーを評価したか。整合性 (`integrityValid`) が落ちた proof では評価せず false で、
   * そのとき `violations` は空。「違反なし」と「評価していない」をこのフラグで分ける。
   */
  evaluated: boolean;
  violations: AcceptancePolicyViolation<Code>[];
  /**
   * 監視証拠の要件 (#722)。verify-cli が `applyMonitoringPolicy` で 1 つ以上立てたときだけ付く
   * (立てなければ結果の形を変えない)。
   */
  monitoringApplied?: Required<MonitoringPolicy>;
  /** SEB の要件 (#1053)。verify-cli が `applySebPolicy` で立てたときだけ付く (立てなければ結果の形を変えない)。 */
  sebApplied?: Required<SebPolicy>;
  /** 入力条件の要件 (#1324)。verify-cli が `applyInputConditionsPolicy` で立てたときだけ付く (立てなければ結果の形を変えない)。 */
  inputConditionsApplied?: Required<InputConditionsPolicy>;
}

/** proof の検証が返す受理ポリシーの結果。監視証拠・SEB・入力条件の違反は、検証の後で呼び出し側が足す */
export type ProofPolicyResult = AcceptancePolicyResult<ProofPolicyViolationCode>;

/** ポリシーの評価に使う、検証済みの値だけを集めた入力。 */
export interface AcceptancePolicyEvidence {
  /** root が検証済みの token でサーバアンカーされたか (`FullVerificationResult.rootAnchored`)。 */
  rootAnchored: boolean;
  /** exam proof で、束縛が実際に検証済み (#131)。root アンカー要件を免除する唯一の条件。 */
  examExempt: boolean;
  /** proof に exam ブロックがあるか。root アンカー違反の文言を出し分けるためだけに使う。 */
  isExam: boolean;
  signedCheckpoints: Pick<SignedCheckpointsVerificationResult, 'coverage' | 'density'>;
}

export const ROOT_ANCHOR_REQUIRED_MESSAGE = 'Root is not server-anchored (ADR-0017) but root anchoring is required';
export const EXAM_ROOT_ANCHOR_REQUIRED_MESSAGE =
  'Root anchoring is required and the exam binding is not verified (provide and verify the exam package to exempt an exam proof)';
export const ANCHOR_DENSITY_SPARSE_MESSAGE =
  'Signed checkpoint anchoring is too sparse for the claimed session (density gate)';
export const SIGNED_CHECKPOINTS_MISSING_MESSAGE = 'Signed checkpoints are required but the proof has none';
export const TERMINAL_ANCHOR_MISSING_MESSAGE =
  'A signed checkpoint on the final event is required but the last events are not covered by one';

/** 任意の options から 4 要件だけを取り出し、未指定を false に倒す。 */
export function normalizeAcceptancePolicy(policy: AcceptancePolicy): Required<AcceptancePolicy> {
  return {
    requireRootAnchor: policy.requireRootAnchor === true,
    requireAnchorDensity: policy.requireAnchorDensity === true,
    requireSignedCheckpoints: policy.requireSignedCheckpoints === true,
    requireTerminalAnchor: policy.requireTerminalAnchor === true,
  };
}

/** 要件を 1 つでも立てたか (verify-cli が Policy 節を出すかの判断に使う)。 */
export function hasAcceptancePolicy(applied: Required<AcceptancePolicy>): boolean {
  return (
    applied.requireRootAnchor ||
    applied.requireAnchorDensity ||
    applied.requireSignedCheckpoints ||
    applied.requireTerminalAnchor
  );
}

/**
 * 受理ポリシーを評価する (純関数)。呼び出し側は整合性が通った proof だけを渡す。
 *
 * 違反の並びは `anchor-density-sparse` → `root-anchor-missing` → `signed-checkpoints-missing` →
 * `terminal-anchor-missing`。`verifyProofFile` は先頭の違反を `errorMessage` に入れるので、
 * 密度と root の両方に違反したときに密度の文言が出る従来の順 (密度 gate は署名 cp の失敗として
 * root gate より先に連鎖に入っていた) を保つ。
 */
export function evaluateAcceptancePolicy(
  evidence: AcceptancePolicyEvidence,
  policy: AcceptancePolicy
): AcceptancePolicyViolation<ProofPolicyViolationCode>[] {
  const violations: AcceptancePolicyViolation<ProofPolicyViolationCode>[] = [];
  const { coverage, density } = evidence.signedCheckpoints;

  // 署名 cp が 0 件なら density は null で、密度要件の対象外 (ADR-0016)。
  if (policy.requireAnchorDensity && density?.sparse) {
    violations.push({ code: 'anchor-density-sparse', message: ANCHOR_DENSITY_SPARSE_MESSAGE });
  }

  if (policy.requireRootAnchor && !evidence.examExempt && !evidence.rootAnchored) {
    violations.push({
      code: 'root-anchor-missing',
      message: evidence.isExam ? EXAM_ROOT_ANCHOR_REQUIRED_MESSAGE : ROOT_ANCHOR_REQUIRED_MESSAGE,
    });
  }

  if (policy.requireSignedCheckpoints && coverage.signedCount === 0) {
    violations.push({ code: 'signed-checkpoints-missing', message: SIGNED_CHECKPOINTS_MISSING_MESSAGE });
  }

  if (policy.requireTerminalAnchor && !coverage.terminalAnchored && coverage.unsignedTailEvents > 0) {
    violations.push({
      code: 'terminal-anchor-missing',
      message: TERMINAL_ANCHOR_MISSING_MESSAGE,
      unsignedTailEvents: coverage.unsignedTailEvents,
    });
  }

  return violations;
}
