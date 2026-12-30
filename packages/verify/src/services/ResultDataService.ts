/**
 * ResultDataService - Pure calculation functions for verification results
 *
 * Core calculation functions are now provided by @typedcode/shared.
 * This module re-exports them for backward compatibility and adds
 * UI-specific functions for the verify package.
 */

import type { PoswStatsDisplay, VerifyTabState, ChainErrorDetails, VerificationResult } from '../types';
import type { ResultData } from '../ui/ResultPanel';
import { readableContent, readableEvents } from './proofEvents.js';
import { classMaterialsView } from './classMaterials.js';
import { normalizeProofMode } from './proofMode.js';

// Re-export from shared for backward compatibility
export {
  formatTypingTime,
  calculateTypingSpeed,
  countPasteEvents,
  countDropEvents,
  calculateChartStats,
  type ChartStats,
} from '@typedcode/shared';

import {
  formatTypingTime,
  calculateTypingSpeed as calculateTypingSpeedShared,
  countPasteEvents as countPasteEventsShared,
  normalizeProofLanguage,
  summarizeProcess,
} from '@typedcode/shared';

/**
 * エラーメッセージからエラータイプを判定
 */
function parseErrorType(message?: string): ChainErrorDetails['errorType'] {
  if (!message) return 'unknown';
  const lowerMessage = message.toLowerCase();
  if (lowerMessage.includes('sequence')) return 'sequence';
  if (lowerMessage.includes('timestamp')) return 'timestamp';
  if (lowerMessage.includes('previous hash')) return 'previousHash';
  if (lowerMessage.includes('posw')) return 'posw';
  if (lowerMessage.includes('segment end hash')) return 'segmentEnd';
  if (lowerMessage.includes('hash')) return 'hash';
  return 'unknown';
}

/**
 * Build ResultData from tab state
 *
 * `trustResult` と `headline` は含まない (画像の照合まで見て決まるので、TabController が足す)。
 */
export function buildResultData(tabState: VerifyTabState): Omit<ResultData, 'trustResult' | 'headline'> | null {
  if (!tabState.proofData || !tabState.verificationResult) return null;

  const { proofData, verificationResult } = tabState;
  const events = readableEvents(proofData);
  const content = readableContent(proofData);

  // Calculate stats
  const eventCount = events.length;
  const typingTime = formatTypingTime(events);
  const typingSpeed = calculateTypingSpeedShared(content.length, events);

  // Convert result format
  // pasteCountはメタデータから取得（イベントからカウントするよりも正確）
  // メタデータがない場合はイベントからカウント
  // ExportedProof.typingProofData.metadata が ProofMetadata（正確な統計情報）
  // ExportedProof.metadata は { userAgent, timestamp, isPureTyping } のみ
  const proofMetadata = proofData.typingProofData?.metadata;
  const pasteCount = proofMetadata?.pasteEvents ?? countPasteEventsShared(events);
  // 内部ペーストカウント（後方互換性のため、存在しない場合は0）
  const internalPasteCount = proofMetadata?.internalPasteEvents ?? 0;

  // Build chain error details if verification failed
  let chainErrorDetails: ChainErrorDetails | undefined;
  if (!verificationResult.chainValid && verificationResult.errorAt !== undefined) {
    chainErrorDetails = {
      errorAt: verificationResult.errorAt,
      errorType: parseErrorType(verificationResult.message),
      message: verificationResult.message || 'Unknown error',
      expectedHash: verificationResult.expectedHash,
      computedHash: verificationResult.computedHash,
      previousTimestamp: verificationResult.previousTimestamp,
      currentTimestamp: verificationResult.currentTimestamp,
      totalEvents: verificationResult.totalEvents ?? eventCount,
    };
  }

  const result: VerificationResult = {
    chainValid: verificationResult.chainValid,
    pureTyping: verificationResult.isPureTyping,
    pasteCount,
    internalPasteCount,
    chainErrorDetails,
  };

  // Convert PoSW stats to UI PoswStatsDisplay
  const poswStats: PoswStatsDisplay | undefined = verificationResult.poswStats
    ? {
        totalTime: verificationResult.poswStats.totalTimeMs,
        avgTime: verificationResult.poswStats.avgTimeMs,
      }
    : undefined;

  // 打鍵動態の分析は typing-pattern アナライザ (shared) 経由で worker の runAnalysis に統合済み。
  // ここで個別に TypingPatternAnalyzer を呼ぶ旧経路 (TypingPatternCard 用) は廃止した (ADR-0009)。

  return {
    filename: tabState.filename,
    content,
    // 自己申告言語。ResultPanel が `language-${...}` を className に組み立てるので、
    // 表示境界でも入力を信用しない (#248)。取り込み口 (FileController) でも同じ正規化を
    // 通しているが、normalizeProofLanguage は冪等なので二重適用に害はない。
    language: normalizeProofLanguage(tabState.language),
    // 自己申告モードラベル (ADR-0011)。表示だけで、保証の導出には使わない (ADR-0020)。
    // proof.json は攻撃者が組み立てられる入力なので、型を信用せず allowlist に落とす (#210)。
    mode: normalizeProofMode(proofData.mode),
    evaluated: verificationResult.support.status === 'supported',
    result,
    poswStats,
    eventCount,
    typingTime,
    typingSpeed,
    // プロセス要約 (Phase 8 W3): 制作過程の中立な記述 (疑い指標ではない)。
    processSummary: events.length > 0 ? summarizeProcess(events) : undefined,
    // typing-proof@2 で増えた記録 (#1145): worker が検証の結果と一緒に作った値をそのまま渡す。
    recordedOperations: verificationResult.recordedOperations,
    // 署名 cp を受け取った記録から読める時刻の範囲 (#1147)。これも worker の値のまま
    checkpointReceipts: verificationResult.checkpointReceipts,
    // 区間ごとの分析の材料 (#1019)。これも worker の値のまま
    coverageIntervals: verificationResult.coverageIntervals,
    // 分析層 (ADR-0009): worker が runAnalysis で生成した advisory レポート (判定ではない)。
    analysis: verificationResult.analysis,
    verificationMode: verificationResult.verificationMode,
    poswCheck: verificationResult.poswCheck,
    signedCheckpoint:
      verificationResult.signedCheckpointAnchored !== undefined
        ? {
            anchored: verificationResult.signedCheckpointAnchored,
            valid: verificationResult.signedCheckpointValid ?? false,
            coverage: verificationResult.signedCheckpointCoverage ?? {
              signedCount: 0,
              lastSignedEventIndex: null,
              coverageRatio: 0,
              // 署名 cp の情報が無いときは全イベントが未署名の末尾 (shared の computeCoverage と同じ定義)。
              unsignedTailEvents: eventCount,
              terminalAnchored: false,
            },
            temporal: verificationResult.signedCheckpointTemporal ?? null,
            density: verificationResult.signedCheckpointDensity ?? null,
            reason: verificationResult.signedCheckpointReason,
            report: verificationResult.signedCheckpointReport,
          }
        : undefined,
    // 新仕様 (typing-proof@N。#934): 仕様の識別子と言語の切り替えの履歴。legacy の proof では undefined (カードを出さない)
    spec:
      verificationResult.spec !== undefined && verificationResult.languageHistory !== undefined
        ? { id: verificationResult.spec, languageHistory: verificationResult.languageHistory }
        : undefined,
    // 試験モード (ADR-0006): exam proof のときのみ束縛検証結果を渡す。
    examBinding:
      proofData.exam && verificationResult.exam
        ? {
            examId: proofData.exam.examId,
            problemId: proofData.exam.problemId,
            variant: proofData.exam.variant,
            rootValid: verificationResult.exam.rootValid,
            withoutProctorCode: verificationResult.exam.withoutProctorCode,
            packageProvided: verificationResult.exam.packageProvided,
            binding: verificationResult.exam.binding,
            seb: verificationResult.sebEvidence,
            inputConditions: verificationResult.inputConditions,
          }
        : undefined,
    // 授業の教材の照合 (#1258): 参考の表示。検証の結果とは別の軸
    classMaterials: classMaterialsView(tabState),
  };
}
