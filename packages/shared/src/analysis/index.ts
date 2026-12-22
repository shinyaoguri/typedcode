/**
 * 分析層 (ADR-0009): 検証と **直交** する pluggable な人間らしさ / 異常度分析の「器」。
 *
 * `Analyzer` を差すだけで増減・差し替え可能。アルゴリズムの中身は後続 spec/ADR。
 * 既定の分析器 (`defaultAnalyzers`) は方向性を示すプレースホルダのみ。
 */

export type {
  AnalysisDimension,
  AnalysisSeverity,
  EvidenceRef,
  AnalysisSignal,
  AnalysisInput,
  Analyzer,
  AnalysisReport,
  AnalyzerRunStatus,
  AnalyzerStatus,
  AnalysisCoverage,
  EditEvidenceCoverage,
  KeystrokeSampleCoverage,
  KeystrokeSampleStatus,
} from './types.js';

export { runAnalysis, ANALYZER_TIMEOUT_MS } from './orchestrator.js';
export type { RunAnalysisOptions } from './orchestrator.js';
export { summarizeCoverageIntervals, replayCandidates, DISPLAYED_REPLAY_CANDIDATES } from './coverageIntervals.js';
export type {
  CoverageInterval,
  CoverageIntervalCheckpoint,
  CoverageIntervalSummary,
  CoverageIntervalsInput,
  ReplayCandidate,
} from './coverageIntervals.js';
export {
  defaultAnalyzers,
  automationAnalyzer,
  transcriptionTopologyAnalyzer,
  focusBurstAnalyzer,
  pureTypingAnalyzer,
  typingPatternAnalyzer,
  templateInjectionAnalyzer,
} from './analyzers/index.js';

export { buildAnalysisBundle, ANALYSIS_BUNDLE_SCHEMA, DERIVED_VIEW_NOTICE } from './bundle.js';
export type { AnalysisBundle } from './bundle.js';

export { toAggregateBundle, AGGREGATE_BUNDLE_SCHEMA } from './aggregateBundle.js';
export type {
  AggregateBundle,
  AggregateOther,
  AggregateProcessSummary,
  AggregateSignal,
  AggregateAnalysis,
  AggregateAssurance,
} from './aggregateBundle.js';

export {
  computeCohortBaseline,
  positionInCohort,
  COHORT_MIN_N,
  COHORT_BASELINE_SCHEMA,
  COHORT_POSITION_SCHEMA,
} from './cohort.js';
export type {
  CohortBundleInput,
  CohortMetricKey,
  MetricDistribution,
  CohortBaseline,
  MetricPosition,
  CohortPosition,
} from './cohort.js';

export { evaluateAnalysis, formatEvalReportMarkdown } from './eval.js';
export type {
  EvalLabel,
  LabeledAnalysis,
  ConfusionPoint,
  DimensionEval,
  GenuineSignalRate,
  EvalReport,
  EvaluateOptions,
} from './eval.js';
