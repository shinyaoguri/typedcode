/**
 * タブ 1 件の信頼度 (issue の一覧と総合の level) を、検証結果とタブの材料から求める (#1441)。
 *
 * サイドバー・タブの status (`VerificationController`) と結果パネル (`TabController`) の両方がここを通る。issue の重さを決めるのは
 * `TrustCalculator` だけで、status は level から機械的に決まる (同じ条件を 2 か所に書くと、タブと開いた結果が食い違う。#146 / #214)。
 */

import type { TrustLevel, TrustResult, VerificationResultData, VerificationStatus, VerifyTabState } from '../types.js';
import { readableEvents } from './proofEvents.js';
import { normalizeProofMode } from './proofMode.js';
import { summarizeTabScreenshots } from './screenshotSummary.js';
import { TrustCalculator } from './TrustCalculator.js';

export function calculateTabTrust(
  tab: Pick<VerifyTabState, 'proofData' | 'screenshots' | 'associatedSourceMismatch'> | undefined,
  result: VerificationResultData | null
): TrustResult {
  const events = readableEvents(tab?.proofData);
  return TrustCalculator.calculate(
    result,
    summarizeTabScreenshots({ screenshots: tab?.screenshots, events }),
    tab?.associatedSourceMismatch ? [tab.associatedSourceMismatch] : undefined,
    {
      hasScreenShareOptOut: events.some((event) => event.type === 'screenShareOptOut'),
      mode: normalizeProofMode(tab?.proofData?.mode),
    }
  );
}

const STATUS_OF_LEVEL = {
  verified: 'success',
  noted: 'noted',
  partial: 'warning',
  failed: 'error',
} as const satisfies Record<TrustLevel, VerificationStatus>;

export function statusOfTrust(trust: Pick<TrustResult, 'level'>): VerificationStatus {
  return STATUS_OF_LEVEL[trust.level];
}
