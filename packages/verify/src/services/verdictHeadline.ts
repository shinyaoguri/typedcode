/**
 * 結果パネルの最上部に出す文を選ぶ (#1441)。整合性の文と時刻の文を分け、どちらも shared の三層保証の値 (ADR-0020) から選ぶ。
 *
 * 1 つの結論 (「検証成功」「警告あり」) に畳まない。署名の無い練習の記録は、「改変は見つからない」と「時刻の裏付けは無い」の
 * 2 つの事実がどちらも成り立つ。純関数で、判定は導出し直さない (整合性が落ちた記録で、どの検査が落ちたかを選ぶだけ)。
 */

import type { IntegrityLevel, TemporalLevel } from '@typedcode/shared';
import { t } from '../i18n/index.js';
import type { VerificationResultData } from '../types.js';

/** 整合性の文の種類。`#result-status-title[data-finding]` に出る (docs/state-contract.md) */
export type IntegrityFinding =
  | 'intact'
  | 'broken-chain'
  | 'content-mismatch'
  | 'root-mismatch'
  | 'metadata-mismatch'
  | 'record-mismatch'
  | 'screenshot-mismatch'
  | 'exam-mismatch'
  | 'not-evaluated';

export interface IntegrityHeadline {
  finding: IntegrityFinding;
  /** `broken-chain` のとき、確かめられなくなる最初のイベントの番号 */
  brokenAt?: number;
}

/** 整合性が落ちた記録で、どの検査が落ちたかを選ぶ材料 */
export type IntegrityEvidence = Pick<
  VerificationResultData,
  'metadataValid' | 'rootValid' | 'chainValid' | 'contentValid' | 'chainBrokenAt'
> & { screenshotsTampered?: number };

export function integrityHeadline(integrity: IntegrityLevel, evidence: IntegrityEvidence): IntegrityHeadline {
  switch (integrity) {
    // `partial` (fast で PoSW を再計算していない) でも、改変の検出は成り立つ (ADR-0031)。省いたことは issue の note が言う
    case 'proven':
    case 'partial':
      return { finding: 'intact' };
    case 'not-evaluated':
      return { finding: 'not-evaluated' };
    case 'failed':
      return failedHeadline(evidence);
  }
}

/** どこから確かめられないかが分かる連結の切れ目を先に言う。残りは、理由が具体的なものから選ぶ */
function failedHeadline(evidence: IntegrityEvidence): IntegrityHeadline {
  if (evidence.chainBrokenAt !== undefined) return { finding: 'broken-chain', brokenAt: evidence.chainBrokenAt };
  if (evidence.contentValid === false) return { finding: 'content-mismatch' };
  if (!evidence.metadataValid) {
    return { finding: evidence.rootValid === false ? 'root-mismatch' : 'metadata-mismatch' };
  }
  if (!evidence.chainValid) return { finding: 'record-mismatch' };
  if ((evidence.screenshotsTampered ?? 0) > 0) return { finding: 'screenshot-mismatch' };
  // 記録そのものは通っていて、試験の束縛だけが落ちた (shared の `deriveAssurance` は束縛の失敗も整合性の失敗に数える)
  return { finding: 'exam-mismatch' };
}

const HEADLINE_TEXT: Record<IntegrityFinding, string> = {
  intact: 'result.headlineIntact',
  'broken-chain': 'result.headlineBrokenChain',
  'content-mismatch': 'result.headlineContentMismatch',
  'root-mismatch': 'result.headlineRootMismatch',
  'metadata-mismatch': 'result.headlineMetadataMismatch',
  'record-mismatch': 'result.headlineRecordMismatch',
  'screenshot-mismatch': 'result.headlineScreenshotMismatch',
  'exam-mismatch': 'result.headlineExamMismatch',
  'not-evaluated': 'result.headlineNotEvaluated',
};

export function integrityHeadlineText({ finding, brokenAt }: IntegrityHeadline): string {
  return t(HEADLINE_TEXT[finding], { index: brokenAt ?? 0 });
}

const TIME_TEXT: Record<TemporalLevel, string> = {
  anchored: 'result.timeAnchored',
  partial: 'result.timePartial',
  unanchored: 'result.timeUnanchored',
  'exam-t0': 'result.timeExamT0',
};

/** 時刻の文。検査していない記録では何も言わない (null) */
export function temporalHeadlineText(temporal: TemporalLevel, integrity: IntegrityLevel): string | null {
  return integrity === 'not-evaluated' ? null : t(TIME_TEXT[temporal]);
}
