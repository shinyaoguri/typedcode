/**
 * ResultPanel - Verification result display with cards
 */
import type {
  VerificationResult,
  PoswStatsDisplay,
  ProgressDetails,
  VerificationStepType,
  TrustResult,
  TrustIssue,
  TrustIssueSeverity,
  TrustLevel,
  DiffResult,
  ChainErrorDetails,
  VerificationMode,
  ScreenshotVerificationSummary,
  LanguageHistoryEntry,
} from '../types';
import type {
  SignedCheckpointsVerificationResult,
  ExamBindingVerificationResult,
  MonitoringEvidence,
  InputConditionsEvidence,
  SebEvidence,
  SebMatchCode,
  SpecId,
} from '@typedcode/shared';
import type { SignedCheckpointReport, VerifyScreenshot } from '../types';
import {
  escapeHtml,
  inputOriginOf,
  proofLanguageLabel,
  SHORT_ABSENCE_MS,
  type AnalysisReport,
  type AssuranceResult,
  type CheckpointReceiptSummary,
  type CoverageIntervalSummary,
  type InputOrigin,
  type PoswCheckStatus,
  type PoswCheckSummary,
  type ProcessSummary,
  type RecordedOperations,
} from '@typedcode/shared';
import { SyntaxHighlighter } from '../services/SyntaxHighlighter.js';
import type { ClassMaterialsView } from '../services/classMaterials.js';
import type { ProofMode } from '../services/proofMode.js';
import { integrityHeadlineText, temporalHeadlineText, type IntegrityHeadline } from '../services/verdictHeadline.js';
import { AnalysisReportCard } from './AnalysisReportCard.js';
import { CheckpointReceiptsSection } from './CheckpointReceiptsSection.js';
import { ClassMaterialsCard } from './ClassMaterialsCard.js';
import { renderInputConditions } from './inputConditionsRows.js';
import { ProcessSummaryCard } from './ProcessSummaryCard.js';
import { RecordedOperationsCard } from './RecordedOperationsCard.js';
import { setCardExpanded, wireResultCards } from './resultCards.js';
import { ScreenRecords } from './ScreenRecords.js';
import { TimelineSection } from './TimelineSection.js';
import { VerificationProgressView } from './VerificationProgressView.js';
import { WorkbenchLayout } from './WorkbenchLayout.js';
import { CHART_PANEL_NAMES, type ChartPanelName, type ChartPanelView } from '../charts/DeferredChartPanels.js';
import { t } from '../i18n/index.js';

/** 結果カードのアイコン・バッジの状態 (CSS クラス名と一致)。 */
type CardStatus = 'success' | 'warning' | 'error' | 'pending';

/**
 * PoSW の検査の区分ごとの色とバッジの文言。成功の色は、全イベントを再計算して一致したときだけ。省略 (`skipped`) は検証する側の
 * 選択で、証拠が合わないのではないので中立色にする (信頼度の note と同じ。#1441)。
 */
const POSW_CHECK_VIEW: Record<PoswCheckStatus, readonly [CardStatus, string]> = {
  pass: ['success', 'result.poswFull'],
  fail: ['error', 'result.poswFailed'],
  skipped: ['pending', 'result.poswSkipped'],
  'not-reached': ['pending', 'result.poswNotReached'],
  'not-applicable': ['pending', 'result.poswNone'],
};

/** issue の印。確かめていないこと・入力の仕方の事実 (`note`) に、警告の三角を使わない (#1441) */
const ISSUE_ICON: Record<TrustIssueSeverity, string> = {
  error: 'codicon codicon-error',
  warning: 'codicon codicon-warning',
  note: 'codicon codicon-info',
};

export interface ResultData {
  filename: string;
  /** 提出物 (ZIP・フォルダ) の名前。単体で読んだ proof には無い */
  submissionName?: string;
  content: string;
  language: string;
  /**
   * 検査を実施したか (#995)。false は対応していない版・仕様か構造不正で、`result` の false は「検査が落ちた」ではない。
   * 検査のカードを「無効」でなく「未評価」で出す。
   */
  evaluated: boolean;
  result: VerificationResult;
  poswStats?: PoswStatsDisplay;
  eventCount: number;
  typingTime: string;
  typingSpeed: string;
  /** TrustCalculator の結果 (最上部のアイコンの色と issue の一覧の唯一の入力)。 */
  trustResult: TrustResult;
  /** 最上部の見出し (整合性の文)。`assurance.integrity` から `integrityHeadline` が選んだもの (#1441)。 */
  headline: IntegrityHeadline;
  /** 分析層 (ADR-0009) の advisory レポート。判定ではない (検証結果とは独立軸)。 */
  analysis?: AnalysisReport;
  /** 三層保証語彙 (ADR-0020)。実証拠から機械導出 (自己申告 mode は不使用)。 */
  assurance?: AssuranceResult;
  /** プロセス要約 (Phase 8 W3)。制作過程の中立な記述 (疑い指標ではない)。 */
  processSummary?: ProcessSummary;
  /** typing-proof@2 で増えた記録の要約 (#1145)。検査を実施していない proof には無い (カードを出さない)。 */
  recordedOperations?: RecordedOperations;
  /** 署名 cp を受け取った記録から読める時刻の範囲 (#1147)。検査を実施していない proof には無い (節を出さない)。 */
  checkpointReceipts?: CheckpointReceiptSummary;
  /** 区間ごとの分析の材料 (#1019)。検査を実施していない proof には無い (プロセス要約のカードに節を出さない)。 */
  coverageIntervals?: CoverageIntervalSummary;
  /**
   * proof の自己申告モード (ADR-0011)。参考表示のみで保証導出には使わない。
   * proof.json 由来なので `normalizeProofMode` を通した値だけを入れること (#210)。
   */
  mode?: ProofMode;
  /** 検証モード (Phase 5) */
  verificationMode?: VerificationMode;
  /** PoSW の検査の区分と、仕様が定める反復数 (#1185)。検査を実施していない proof には無い (「未評価」で出す)。 */
  poswCheck?: PoswCheckSummary;
  /** 時刻アンカー (signed checkpoint) の検証結果 */
  signedCheckpoint?: {
    anchored: boolean;
    valid: boolean;
    coverage: SignedCheckpointsVerificationResult['coverage'];
    temporal: SignedCheckpointsVerificationResult['temporal'];
    /** anchoring 密度メトリクス (ADR-0016)。sparse なら警告行に出す。 */
    density: SignedCheckpointsVerificationResult['density'];
    reason?: string;
    /** 「展開時の根拠」表示用の追加情報 */
    report?: SignedCheckpointReport;
  };
  /**
   * 新仕様 (typing-proof@2) の識別子と言語の切り替えの履歴 (#934)。新仕様のときだけ載せ、legacy の proof では無い
   * (カードを出さない)。`languageHistory` が null のときは規則に合わず導けなかった。
   */
  spec?: {
    id: SpecId;
    languageHistory: LanguageHistoryEntry[] | null;
  };
  /** 試験モード (ADR-0006) の束縛検証結果。exam proof のときのみ。 */
  examBinding?: {
    examId: string;
    problemId: string;
    variant: string | null;
    /** proof 自己完結の exam root 束縛 (package 不要) */
    rootValid: boolean;
    /** 監督コードなしの試験か (#1624)。package が無くても分かる */
    withoutProctorCode: boolean;
    /** 問題パッケージ (.tcexam) が読み込まれたか */
    packageProvided: boolean;
    /** package 提供時のみ。署名→packageHash→root→内容ハッシュ→time-box */
    binding?: ExamBindingVerificationResult;
    /** SEB の記録と問題パッケージの Config Key の照合 (#1053)。照合の対象外でも付く (そのときは行を出さない) */
    seb?: SebEvidence;
    /** 出題者の指定した入力条件と記録の照合 (#1324)。出すかどうかは `renderInputConditions` が決める */
    inputConditions?: InputConditionsEvidence;
  };
  /** 授業の教材の照合 (ADR-0715 / #1258)。参考の表示。授業・課題の proof でも一覧のある提出物でもなければ無い (カードを出さない)。 */
  classMaterials?: ClassMaterialsView;
}

export interface PlaintextData {
  filename: string;
  content: string;
  language: string;
  /** 差分計算結果 */
  diffResult?: DiffResult;
  /** ソースファイルと証明内容が異なるかどうか */
  hasContentMismatch?: boolean;
}

export interface ImageData {
  filename: string;
  imageBlob?: Blob;
}

export class ResultPanel implements ChartPanelView {
  private container: HTMLElement;
  private loading: HTMLElement;
  private content: HTMLElement;
  private plaintextContent: HTMLElement;
  private plaintextFilename: HTMLElement;
  private plaintextLanguage: HTMLElement;
  private plaintextCode: HTMLElement;

  // Spec card (typing-proof@2)
  private cardSpec: HTMLElement;
  private specIcon: HTMLElement;
  private specBadge: HTMLElement;
  private specId: HTMLElement;
  private specLanguageHistory: HTMLElement;

  // Status card
  private statusIcon: HTMLElement;
  private statusTitle: HTMLElement;
  private statusTime: HTMLElement;
  private statusFilename: HTMLElement;
  private readonly submissionCrumb = document.getElementById('result-crumb-submission')!;
  private readonly operationsNote = document.getElementById('operations-none')!;
  private statusCard: HTMLElement;
  private assuranceStrip: HTMLElement;

  // Verification cards
  private typingIcon: HTMLElement;
  private typingBadge: HTMLElement;
  private typingCard: HTMLElement;
  private pasteCount: HTMLElement;
  private internalPasteCount: HTMLElement;
  private externalInput: HTMLElement;

  private chainIcon: HTMLElement;
  private chainBadge: HTMLElement;
  private chainMethod: HTMLElement;
  private chainEvents: HTMLElement;
  private screenshotVerificationRow: HTMLElement;
  private screenshotVerification: HTMLElement;
  private monitoringEvidenceRow: HTMLElement;
  private monitoringEvidence: HTMLElement;
  private monitoringObservationRow: HTMLElement;
  private monitoringObservation: HTMLElement;
  // Chain error details
  private chainErrorDetails: HTMLElement;
  private chainErrorPosition: HTMLElement;
  private chainErrorType: HTMLElement;
  private chainErrorMessage: HTMLElement;
  private chainErrorExpectedRow: HTMLElement;
  private chainErrorExpected: HTMLElement;
  private chainErrorComputedRow: HTMLElement;
  private chainErrorComputed: HTMLElement;
  private chainErrorTimestampRow: HTMLElement;
  private chainErrorTimestamp: HTMLElement;

  private poswIcon: HTMLElement;
  private poswBadge: HTMLElement;
  private poswIterations: HTMLElement;
  private poswTotalTime: HTMLElement;
  private poswCard: HTMLElement;

  // Anchoring card (signed checkpoints)
  private anchoringIcon: HTMLElement;
  private anchoringBadge: HTMLElement;
  private anchoringStatus: HTMLElement;
  private anchoringCoverage: HTMLElement;
  private anchoringTemporalRow: HTMLElement;
  private anchoringTemporal: HTMLElement;
  private anchoringWarningRow: HTMLElement;
  private anchoringWarning: HTMLElement;
  private anchoringReasonRow: HTMLElement;
  private anchoringReason: HTMLElement;
  private anchoringDetails: HTMLElement;
  private anchoringDetailsContent: HTMLElement;
  // 試験束縛カード (ADR-0006)
  private cardExamBinding: HTMLElement;
  private examIcon: HTMLElement;
  private examBadge: HTMLElement;
  private examProblem: HTMLElement;
  private examRoot: HTMLElement;
  private examProctorCodeRow: HTMLElement;
  private examProctorCode: HTMLElement;
  private examSignatureRow: HTMLElement;
  private examSignature: HTMLElement;
  private examPackageHashRow: HTMLElement;
  private examPackageHash: HTMLElement;
  private examContentRow: HTMLElement;
  private examContentHash: HTMLElement;
  private examStarterRow: HTMLElement;
  private examStarter: HTMLElement;
  private examLanguageRow: HTMLElement;
  private examLanguage: HTMLElement;
  private examSebRow: HTMLElement;
  private examSeb: HTMLElement;
  private examInputConditions: HTMLElement;
  private examTimeboxRow: HTMLElement;
  private examTimebox: HTMLElement;
  private examReasonRow: HTMLElement;
  private examReason: HTMLElement;
  private examNoteRow: HTMLElement;
  private examLoadBtn: HTMLElement;
  /** 試験束縛カードの「問題パッケージを読み込む」要求コールバック (AppController が配線) */
  onExamManifestRequested?: () => void;
  /** 授業の教材の照合のカードの「配布物を読み込む」要求コールバック (AppController が配線。#1258) */
  onClassPackageRequested?: () => void;

  // Stats
  private statEvents: HTMLElement;
  private statTime: HTMLElement;
  private statSpeed: HTMLElement;

  // Code preview
  private codePreview: HTMLElement;

  // Analysis cards
  private analysisReportCard: AnalysisReportCard;
  private processSummaryCard: ProcessSummaryCard;
  private recordedOperationsCard: RecordedOperationsCard;
  private checkpointReceiptsSection: CheckpointReceiptsSection;
  private classMaterialsCard: ClassMaterialsCard;

  /** 下のパネルと右のサイドバーの開閉 (#1442) */
  private readonly layout = new WorkbenchLayout();
  /** 左のサイドバーの節目の一覧 (#1442) */
  private readonly timeline = new TimelineSection();
  /** 「画面の記録」の画像の一覧 (#1442) */
  private readonly screenRecords = new ScreenRecords();
  /** 「画面の記録」で画像を選んだとき (AppController が配線) */
  onScreenshotSelected?: (screenshot: VerifyScreenshot) => void;

  /** 選択中のグラフ。見えているかどうかは `getActiveChartTab` が答える */
  private selectedChart: ChartPanelName = 'lanes';
  /**
   * 選択中のグラフが見えるようになった (クラスを切り替えて寸法が決まった) 後に呼ぶ (AppController が配線)。
   * 非表示のパネルのグラフは、ここで初めて表示中の答案で描く (#1073 / #1077)
   */
  onChartTabShown?: (tab: ChartPanelName) => void;

  /** チャートの区画 (グラフ・共通統計・シークバー)。読めるイベントの無い答案では区画ごと隠す (#1098) */
  private chartSection: HTMLElement;
  private readonly unreadableNote = document.getElementById('process-unreadable')!;

  // Chart stats
  private chartStats: HTMLElement;
  private keydownCount: HTMLElement;
  private avgDwellTime: HTMLElement;
  private avgFlightTime: HTMLElement;
  private mouseEventCount: HTMLElement;

  /** 検証の進み具合の表示。段階の状態はこのクラスだけが持つ (#1344) */
  private progressView: VerificationProgressView;
  /** 進捗表示の「キャンセル」(#331)。表示中のタブの検証を止める要求 (AppController が配線) */
  onCancelRequested?: () => void;
  /** キャンセル後の「再検証」(#331)。表示中のタブを並べ直す要求 (AppController が配線) */
  onRetryRequested?: () => void;
  /**
   * 表示中の画像プレビューの Blob URL を解放する関数 (#729)。読み込み (load / error) か、プレビューを
   * 差し替えるときに呼ぶ。同じ URL には 1 回だけ効く。プレビューが無ければ null。
   */
  private releaseImagePreview: (() => void) | null = null;

  constructor() {
    this.container = document.getElementById('result-container')!;
    this.loading = document.getElementById('result-loading')!;
    this.content = document.getElementById('result-content')!;

    // Plaintext elements
    this.plaintextContent = document.getElementById('plaintext-content')!;
    this.plaintextFilename = document.getElementById('plaintext-filename')!;
    this.plaintextLanguage = document.getElementById('plaintext-language')!;
    this.plaintextCode = document.getElementById('plaintext-code')!;

    // Status card
    this.statusIcon = document.getElementById('result-status-icon')!;
    this.statusTitle = document.getElementById('result-status-title')!;
    this.statusTime = document.getElementById('result-status-time')!;
    this.statusFilename = document.getElementById('result-status-filename')!;
    this.statusCard = document.getElementById('result-status-card')!;
    this.assuranceStrip = document.getElementById('assurance-strip')!;

    // Spec card (typing-proof@2。#934)
    this.cardSpec = document.getElementById('card-spec')!;
    this.specIcon = document.getElementById('spec-icon')!;
    this.specBadge = document.getElementById('spec-badge')!;
    this.specId = document.getElementById('spec-id')!;
    this.specLanguageHistory = document.getElementById('spec-language-history')!;

    // Typing card
    this.typingIcon = document.getElementById('typing-icon')!;
    this.typingBadge = document.getElementById('typing-badge')!;
    this.typingCard = document.getElementById('card-typing')!;
    this.pasteCount = document.getElementById('paste-count')!;
    this.internalPasteCount = document.getElementById('internal-paste-count')!;
    this.externalInput = document.getElementById('external-input')!;

    // Chain card
    this.chainIcon = document.getElementById('chain-icon')!;
    this.chainBadge = document.getElementById('chain-badge')!;
    this.chainMethod = document.getElementById('chain-method')!;
    this.chainEvents = document.getElementById('chain-events')!;
    this.screenshotVerificationRow = document.getElementById('screenshot-verification-row')!;
    this.screenshotVerification = document.getElementById('screenshot-verification')!;
    this.monitoringEvidenceRow = document.getElementById('monitoring-evidence-row')!;
    this.monitoringEvidence = document.getElementById('monitoring-evidence')!;
    this.monitoringObservationRow = document.getElementById('monitoring-observation-row')!;
    this.monitoringObservation = document.getElementById('monitoring-observation')!;
    // Chain error details
    this.chainErrorDetails = document.getElementById('chain-error-details')!;
    this.chainErrorPosition = document.getElementById('chain-error-position')!;
    this.chainErrorType = document.getElementById('chain-error-type')!;
    this.chainErrorMessage = document.getElementById('chain-error-message')!;
    this.chainErrorExpectedRow = document.getElementById('chain-error-expected-row')!;
    this.chainErrorExpected = document.getElementById('chain-error-expected')!;
    this.chainErrorComputedRow = document.getElementById('chain-error-computed-row')!;
    this.chainErrorComputed = document.getElementById('chain-error-computed')!;
    this.chainErrorTimestampRow = document.getElementById('chain-error-timestamp-row')!;
    this.chainErrorTimestamp = document.getElementById('chain-error-timestamp')!;

    // PoSW card
    this.poswIcon = document.getElementById('posw-icon')!;
    this.poswBadge = document.getElementById('posw-badge')!;
    this.poswIterations = document.getElementById('posw-iterations')!;
    this.poswTotalTime = document.getElementById('posw-total-time')!;
    this.poswCard = document.getElementById('card-posw')!;

    // Anchoring card
    this.anchoringIcon = document.getElementById('anchoring-icon')!;
    this.anchoringBadge = document.getElementById('anchoring-badge')!;
    this.anchoringStatus = document.getElementById('anchoring-status')!;
    this.anchoringCoverage = document.getElementById('anchoring-coverage')!;
    this.anchoringTemporalRow = document.getElementById('anchoring-temporal-row')!;
    this.anchoringTemporal = document.getElementById('anchoring-temporal')!;
    this.anchoringWarningRow = document.getElementById('anchoring-warning-row')!;
    this.anchoringWarning = document.getElementById('anchoring-warning')!;
    this.anchoringReasonRow = document.getElementById('anchoring-reason-row')!;
    this.anchoringReason = document.getElementById('anchoring-reason')!;
    this.anchoringDetails = document.getElementById('anchoring-details')!;
    this.anchoringDetailsContent = document.getElementById('anchoring-details-content')!;

    // 試験束縛カード (ADR-0006)
    this.cardExamBinding = document.getElementById('card-exam-binding')!;
    this.examIcon = document.getElementById('exam-icon')!;
    this.examBadge = document.getElementById('exam-badge')!;
    this.examProblem = document.getElementById('exam-problem')!;
    this.examRoot = document.getElementById('exam-root')!;
    this.examProctorCodeRow = document.getElementById('exam-proctor-code-row')!;
    this.examProctorCode = document.getElementById('exam-proctor-code')!;
    this.examSignatureRow = document.getElementById('exam-signature-row')!;
    this.examSignature = document.getElementById('exam-signature')!;
    this.examPackageHashRow = document.getElementById('exam-packagehash-row')!;
    this.examPackageHash = document.getElementById('exam-packagehash')!;
    this.examContentRow = document.getElementById('exam-contenthash-row')!;
    this.examContentHash = document.getElementById('exam-contenthash')!;
    this.examStarterRow = document.getElementById('exam-starter-row')!;
    this.examStarter = document.getElementById('exam-starter')!;
    this.examLanguageRow = document.getElementById('exam-language-row')!;
    this.examLanguage = document.getElementById('exam-language')!;
    this.examSebRow = document.getElementById('exam-seb-row')!;
    this.examSeb = document.getElementById('exam-seb')!;
    this.examInputConditions = document.getElementById('exam-input-conditions')!;
    this.examTimeboxRow = document.getElementById('exam-timebox-row')!;
    this.examTimebox = document.getElementById('exam-timebox')!;
    this.examReasonRow = document.getElementById('exam-reason-row')!;
    this.examReason = document.getElementById('exam-reason')!;
    this.examNoteRow = document.getElementById('exam-note-row')!;
    this.examLoadBtn = document.getElementById('exam-load-btn')!;
    this.examLoadBtn.addEventListener('click', () => this.onExamManifestRequested?.());

    // Stats
    this.statEvents = document.getElementById('stat-events')!;
    this.statTime = document.getElementById('stat-time')!;
    this.statSpeed = document.getElementById('stat-speed')!;

    // Code preview
    this.codePreview = document.getElementById('code-preview')!;

    // Analysis layer card (ADR-0009) — 旧 TypingPatternCard はここに統合済み
    this.analysisReportCard = new AnalysisReportCard();

    // Process summary card (Phase 8 W3)
    this.processSummaryCard = new ProcessSummaryCard();

    // typing-proof@2 で増えた記録 (#1145)
    this.recordedOperationsCard = new RecordedOperationsCard();

    // 署名 cp を受け取った記録から読める時刻の範囲 (#1147。時刻アンカーのカードの中)
    this.checkpointReceiptsSection = new CheckpointReceiptsSection();

    // 授業の教材の照合 (ADR-0715 / #1258)
    this.classMaterialsCard = new ClassMaterialsCard();
    this.classMaterialsCard.onLoadRequested = () => this.onClassPackageRequested?.();

    this.chartSection = document.getElementById('chart-section')!;

    // Chart stats
    this.chartStats = document.getElementById('chart-stats')!;
    this.keydownCount = document.getElementById('keydown-count')!;
    this.avgDwellTime = document.getElementById('avg-dwell-time')!;
    this.avgFlightTime = document.getElementById('avg-flight-time')!;
    this.mouseEventCount = document.getElementById('mouse-event-count')!;

    // Verification progress
    this.progressView = new VerificationProgressView({
      onCancel: () => this.onCancelRequested?.(),
      onRetry: () => this.onRetryRequested?.(),
    });

    this.setupEventListeners();
  }

  private setupEventListeners(): void {
    wireResultCards();

    for (const chart of CHART_PANEL_NAMES) {
      document.getElementById(`tab-${chart}`)!.addEventListener('click', () => this.setActiveChartTab(chart));
    }
    // 閉じていたパネル・別のタブの後ろにあったグラフが見えるようになったら、描く側へ知らせる
    this.layout.onViewShown = (view) => {
      if (view === 'process') this.onChartTabShown?.(this.selectedChart);
    };
    document.getElementById('show-evidence-btn')!.addEventListener('click', () => this.layout.openView('evidence'));
    this.screenRecords.onSelect = (screenshot) => this.onScreenshotSelected?.(screenshot);
  }

  private setActiveChartTab(tab: ChartPanelName): void {
    // 選択状態は class (見た目) と data-active (E2E の状態契約。active のときだけ "true"、他は属性なし)。
    const set = (el: HTMLElement, active: boolean): void => {
      el.classList.toggle('active', active);
      if (active) el.dataset.active = 'true';
      else delete el.dataset.active;
    };
    this.selectedChart = tab;
    for (const chart of CHART_PANEL_NAMES) {
      set(document.getElementById(`tab-${chart}`)!, chart === tab);
      set(document.getElementById(`panel-${chart}`)!, chart === tab);
    }
    // 帯の図には、打鍵の統計とイベントの絞り込みが効かない (CSS が隠す)
    this.chartSection.dataset.chart = tab;
    // パネルが表示されてから知らせる (描く側が読む canvas の寸法は、表示後のレイアウトで決まる)
    this.onChartTabShown?.(tab);
  }

  /**
   * 見えているグラフ。下のパネルを閉じている間と、パネルの別のタブを見ている間は null (寸法が 0×0 なので、描かずに
   * `onChartTabShown` を待つ)
   */
  getActiveChartTab(): ChartPanelName | null {
    return this.layout.visibleView() === 'process' ? this.selectedChart : null;
  }

  /**
   * パネルのグラフを表示中の答案で描いたかを状態契約に出す (`.chart-panel[data-drawn-events]`。#1073 / #1077)。
   * 値は描いた答案のイベント数。null = 表示中の答案ではまだ描いていない (属性を外す)
   */
  setChartPanelDrawn(panel: ChartPanelName, eventCount: number | null): void {
    const el = document.getElementById(`panel-${panel}`)!;
    if (eventCount === null) delete el.dataset.drawnEvents;
    else el.dataset.drawnEvents = String(eventCount);
  }

  /**
   * チャートの区画 (グラフ・共通統計・シークバー) を出す (#1098)。隠したまま描くと canvas の描画バッファが
   * 0×0 のまま残る (#1073) ので、読めるイベントのある答案を描く前に呼ぶ。
   */
  showChartSection(): void {
    this.chartSection.style.display = '';
    this.unreadableNote.hidden = true;
    delete this.chartSection.dataset.state;
  }

  /**
   * 表示中の答案に読めるイベントが無いとき (#1098)。区画ごと隠し (区画に何を足しても前の答案のものは見えない)、
   * 状態契約に `data-state="no-readable-events"` を出す。前の答案の共通統計の件数は外す (状態契約: 値を表示していない
   * 間は属性を付けない)。
   */
  hideChartSection(): void {
    this.chartSection.style.display = 'none';
    this.unreadableNote.hidden = false;
    this.chartSection.dataset.state = 'no-readable-events';
    delete this.chartStats.dataset.keydownCount;
    delete this.chartStats.dataset.mouseEventCount;
  }

  show(): void {
    this.container.style.display = 'flex';
  }

  /** 開いているタブが無くなったとき・提出物の一覧を出したとき。最後に見ていた答案の判定・節目・画像を残さない */
  hide(): void {
    this.container.style.display = 'none';
    this.clearVerdictState();
  }

  showLoading(): void {
    this.clearVerdictState();
    this.loading.style.display = 'flex';
    this.content.style.display = 'none';
    this.plaintextContent.style.display = 'none';
  }

  showContent(): void {
    this.loading.style.display = 'none';
    this.content.style.display = 'flex';
    this.plaintextContent.style.display = 'none';
    this.layout.setResultShown(true);
  }

  showPlaintext(): void {
    this.clearVerdictState();
    this.loading.style.display = 'none';
    this.content.style.display = 'none';
    this.plaintextContent.style.display = 'flex';
  }

  /**
   * プレーンテキストファイルを表示（読み取り専用）
   * 差分がある場合はGitHub風の差分表示を行う
   */
  renderPlaintext(data: PlaintextData): void {
    this.plaintextFilename.textContent = data.filename;
    this.plaintextLanguage.textContent = proofLanguageLabel(data.language);

    // 既存の警告バナーをクリア
    this.clearDiffWarningBanner();

    const codeEl = this.plaintextCode.querySelector('code');
    if (codeEl) {
      // 画像プレビューを平文で上書きする前に、読み込み前の Blob URL を残さない (#729)
      this.disposeImagePreview();
      if (data.hasContentMismatch && data.diffResult) {
        // 差分がある場合: 警告バナー + 差分ビュー
        this.showDiffWarningBanner(data.diffResult.stats);
        codeEl.innerHTML = this.renderDiffView(data.diffResult);
        codeEl.className = 'diff-view';
      } else {
        // 差分がない場合: 通常のシンタックスハイライト
        const highlighted = SyntaxHighlighter.highlight(data.content, data.language);
        codeEl.innerHTML = highlighted;
        codeEl.className = `language-${data.language} hljs`;
      }
    }

    this.show();
    this.showPlaintext();
  }

  /**
   * 差分警告バナーを表示
   */
  private showDiffWarningBanner(stats: { additions: number; deletions: number }): void {
    const banner = document.createElement('div');
    banner.className = 'diff-warning-banner';
    banner.id = 'diff-warning-banner';
    banner.innerHTML = `
      <i class="codicon codicon-warning" aria-hidden="true"></i>
      <span>${escapeHtml(t('result.sourceMismatchBanner'))}</span>
      <span class="diff-stats">
        <span class="diff-additions">+${stats.additions}</span>
        <span class="diff-deletions">-${stats.deletions}</span>
      </span>
    `;

    // ヘッダーの後に挿入
    const header = this.plaintextContent.querySelector('.plaintext-header');
    if (header) {
      header.after(banner);
    }
  }

  /**
   * 差分警告バナーをクリア
   */
  private clearDiffWarningBanner(): void {
    const existing = document.getElementById('diff-warning-banner');
    if (existing) {
      existing.remove();
    }
  }

  /**
   * 差分ビューをHTML形式でレンダリング
   */
  private renderDiffView(diffResult: DiffResult): string {
    const lines: string[] = [];

    for (const hunk of diffResult.hunks) {
      for (const line of hunk.lines) {
        const lineNum =
          line.type === 'removed'
            ? line.oldLineNumber?.toString().padStart(4, ' ') || '    '
            : line.newLineNumber?.toString().padStart(4, ' ') || '    ';

        const prefix = line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' ';

        const className = `diff-line diff-${line.type}`;
        const escapedContent = escapeHtml(line.content);

        lines.push(
          `<div class="${className}"><span class="diff-line-number">${lineNum}</span><span class="diff-prefix">${prefix}</span><span class="diff-content">${escapedContent}</span></div>`
        );
      }
    }

    return lines.join('');
  }

  /**
   * 画像ファイルを表示
   */
  renderImage(data: ImageData): void {
    this.plaintextFilename.textContent = data.filename;
    this.plaintextLanguage.textContent = 'IMAGE';

    const codeEl = this.plaintextCode.querySelector('code');
    if (codeEl) {
      // 前のプレビューを差し替える前に、読み込み前の Blob URL を残さない
      this.disposeImagePreview();
      if (data.imageBlob) {
        codeEl.replaceChildren(this.createImagePreview(data.imageBlob, data.filename));
      } else {
        codeEl.innerHTML = `<p style="color: var(--text-tertiary);">${escapeHtml(t('result.imageLoadFailed'))}</p>`;
      }
      codeEl.className = '';
    }

    this.show();
    this.showPlaintext();
  }

  /**
   * 画像プレビューの要素を作る (#729)。
   *
   * Blob URL は読み込みが終わる (load / error) か、プレビューを差し替えるまで解放しない (先に解放すると
   * 画像が出ない)。inline の `onload="URL.revokeObjectURL(this.src)"` は、ハンドラの中で `URL` が
   * `document.URL` (文字列) に解決されて TypeError になっていたので、作った URL を直接持つリスナーで
   * 解放する。inline の JavaScript は足さない (#411 の CSP)。
   */
  private createImagePreview(imageBlob: Blob, filename: string): HTMLElement {
    const url = URL.createObjectURL(imageBlob);
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      URL.revokeObjectURL(url);
      if (this.releaseImagePreview === release) this.releaseImagePreview = null;
    };
    this.releaseImagePreview = release;

    const img = document.createElement('img');
    img.className = 'image-preview';
    img.alt = filename;
    img.addEventListener('load', release, { once: true });
    img.addEventListener('error', release, { once: true });
    img.src = url;

    const container = document.createElement('div');
    container.className = 'image-preview-container';
    container.appendChild(img);
    return container;
  }

  /** 表示中の画像プレビューの Blob URL を (まだなら) 解放する。 */
  private disposeImagePreview(): void {
    this.releaseImagePreview?.();
  }

  render(data: ResultData): void {
    const { filename, content, language, result, eventCount, typingTime, typingSpeed, trustResult } = data;

    // Overall status
    this.renderTrustBadge(trustResult);
    this.renderHeadline(data.headline, data.assurance);
    this.statusFilename.textContent = filename;
    this.submissionCrumb.textContent = data.submissionName ?? '';
    this.submissionCrumb.hidden = !data.submissionName;
    // 状態契約: 判定を描画している間だけ、その判定がどのファイルのものかを出す。
    this.statusCard.dataset.filename = filename;

    // Spec card (typing-proof@2 のときだけ。legacy は何も変えない)
    this.renderSpecCard(data.spec);

    // Typing card
    // 外部入力は入力の仕方の事実で、検査の失敗ではない。中立色で出す (信頼度の note と同じ。#1441)
    const inputOrigin = inputOriginOf(result.pureTyping, data.processSummary);
    this.renderCardStatus(
      this.typingIcon,
      this.typingBadge,
      result.pureTyping ? 'success' : 'pending',
      inputOriginLabel(inputOrigin, {
        pure: t('result.typingPure'),
        external: t('result.typingExternal'),
        unverified: t('result.typingUnverifiedInternalPaste'),
      })
    );
    this.typingCard.dataset.inputOrigin = inputOrigin;
    this.pasteCount.textContent = t('result.timesCount', { count: result.pasteCount || 0 });
    this.renderInternalPasteCount(result.internalPasteCount || 0, data.processSummary);
    this.externalInput.textContent = t(EXTERNAL_INPUT_TEXT[inputOrigin]);

    // Chain card
    this.renderCardStatus(
      this.chainIcon,
      this.chainBadge,
      result.chainValid ? 'success' : 'error',
      result.chainValid ? t('chain.valid') : t('chain.invalid')
    );
    this.chainMethod.textContent = (data.evaluated && data.verificationMode) || '-';
    this.chainEvents.textContent = t('result.eventsUnit', {
      count: eventCount.toLocaleString(),
    });

    // Chain error details (show only when verification fails)
    this.renderChainErrorDetails(result.chainErrorDetails);

    // PoSW card
    this.renderPoswCard(data.poswCheck, data.poswStats);

    // Anchoring card (signed checkpoints)
    this.renderAnchoringCard(data.signedCheckpoint);
    if (data.checkpointReceipts) {
      this.checkpointReceiptsSection.render(data.checkpointReceipts);
    } else {
      this.checkpointReceiptsSection.hide();
    }

    if (!data.evaluated) this.markCheckCardsNotEvaluated();

    // Exam binding card (ADR-0006)
    this.renderExamBindingCard(data.examBinding);

    // 授業の教材の照合 (#1258) - 参考の表示。検証の valid とは独立軸。
    if (data.classMaterials) {
      this.classMaterialsCard.render(data.classMaterials);
    } else {
      this.classMaterialsCard.hide();
    }

    // Analysis layer (ADR-0009) - advisory のみ。検証の valid とは独立軸。
    // 打鍵動態 (旧 TypingPatternCard) も typing-pattern アナライザ経由でここに統合済み。
    if (data.analysis) {
      this.analysisReportCard.render(data.analysis, { evaluated: data.evaluated });
    } else {
      this.analysisReportCard.hide();
    }

    // 三層保証語彙 (ADR-0020) - 結果画面最上部に整合性/時刻アンカー/著述性を併記。
    this.renderAssurance(data.assurance, data.mode, data.processSummary);

    // プロセス要約 (Phase 8 W3) - 制作過程の中立な記述。見どころ→シークバージャンプ。
    if (data.processSummary) {
      this.processSummaryCard.render(data.processSummary, data.coverageIntervals);
    } else {
      this.processSummaryCard.hide();
    }

    // 操作の記録 (#1145) - 編集の原因・検索と置換・撮影の失敗・実行環境の確認。
    if (data.recordedOperations) {
      this.recordedOperationsCard.render(data.recordedOperations);
    } else {
      this.recordedOperationsCard.hide();
    }

    this.operationsNote.hidden = data.recordedOperations !== undefined;
    // 検査していない答案の節目と数を、確かめた値に見せない (#1442)
    for (const note of document.querySelectorAll<HTMLElement>('.unchecked-note')) note.hidden = data.evaluated;

    // 節目 (プロセス要約と同じ値)。読めるイベントの無い答案では区画ごと隠す
    this.timeline.render(data.processSummary?.moments ?? null);

    // Stats
    this.statEvents.textContent = eventCount.toLocaleString();
    this.statTime.textContent = typingTime;
    this.statSpeed.textContent = typingSpeed;

    // Code preview with syntax highlighting and line numbers
    const codeEl = this.codePreview.querySelector('code');
    if (codeEl) {
      const highlighted = SyntaxHighlighter.highlight(content, language);
      const withLineNumbers = SyntaxHighlighter.addLineNumbers(highlighted);
      codeEl.innerHTML = withLineNumbers;
      codeEl.className = `language-${language} hljs with-line-numbers`;
    }

    this.showContent();
  }

  /**
   * 仕様と言語の切り替えの履歴のカード (typing-proof@2。#934)。
   *
   * 状態契約: `#card-spec[data-spec]` = 仕様の識別子 (shared の `SpecId` の値そのもの)、
   * `#spec-language-history .language-history-item[data-sequence][data-language]` = 履歴の 1 件 (チェーンの順)。
   * 履歴を導けなかったとき (規則違反) は項目を出さず `#spec-language-history[data-state="unavailable"]`。
   * legacy の proof ではカードごと隠し、`data-spec` も付けない。履歴の言語は proof 由来 (shared が許す文字種だけ) だが、
   * DOM は `textContent` で組み立てて HTML として解釈させない。
   */
  private renderSpecCard(spec: ResultData['spec']): void {
    this.specLanguageHistory.replaceChildren();
    delete this.specLanguageHistory.dataset.state;
    if (!spec) {
      this.cardSpec.style.display = 'none';
      delete this.cardSpec.dataset.spec;
      return;
    }
    this.cardSpec.style.display = 'block';
    this.cardSpec.dataset.spec = spec.id;
    this.specId.textContent = spec.id;
    // 履歴が見える状態で出す (畳んだ中に隠さない)
    setCardExpanded(this.cardSpec, true);

    if (spec.languageHistory === null) {
      this.specLanguageHistory.dataset.state = 'unavailable';
      this.specLanguageHistory.textContent = t('result.specHistoryUnavailable');
      this.renderCardStatus(this.specIcon, this.specBadge, 'warning', spec.id);
      return;
    }
    if (spec.languageHistory.length === 0) {
      this.specLanguageHistory.dataset.state = 'empty';
      this.specLanguageHistory.textContent = t('result.specHistoryEmpty');
    }
    for (const entry of spec.languageHistory) {
      const item = document.createElement('div');
      item.className = 'language-history-item';
      item.dataset.sequence = String(entry.sequence);
      item.dataset.language = entry.language;
      item.textContent = `${t('result.specHistoryEvent', { sequence: entry.sequence })}: ${proofLanguageLabel(entry.language)}`;
      this.specLanguageHistory.appendChild(item);
    }
    this.renderCardStatus(this.specIcon, this.specBadge, 'success', spec.id);
  }

  /**
   * 三層保証語彙 (ADR-0020) のバッジ列を描画する。
   * - 整合性 / 時刻アンカー = 決定的 (実証拠から導出)
   * - 著述性 = 常に advisory (判定に見えない中立色で出す)
   * - mode は自己申告ラベルなので「(自己申告)」を明記して参考表示のみ
   */
  private renderAssurance(
    assurance: AssuranceResult | undefined,
    mode?: ResultData['mode'],
    processSummary?: ProcessSummary
  ): void {
    if (!assurance) {
      this.assuranceStrip.style.display = 'none';
      clearAssuranceState(this.assuranceStrip);
      return;
    }
    this.assuranceStrip.style.display = '';
    this.assuranceStrip.innerHTML = buildAssuranceStripHtml(assurance, mode, processSummary);
    applyAssuranceState(this.assuranceStrip, assurance, processSummary);
  }

  /**
   * 判定の状態契約 (`#assurance-strip` / `#card-typing` / `#result-status-*` の data-*) と時刻の文を外す。
   * 判定を表示していない間 (検証中・プレーンテキスト表示・リセット) に前のタブの判定が
   * 残っていると、E2E が別ファイルの判定を読んで通ってしまうため。
   */
  private clearVerdictState(): void {
    clearAssuranceState(this.assuranceStrip);
    this.clearTypingCardState();
    this.classMaterialsCard.clearState();
    this.clearAnswerViews();
    delete this.poswCard.dataset.poswCheck;
    delete this.statusIcon.dataset.level;
    delete this.statusTitle.dataset.finding;
    delete this.statusTitle.dataset.brokenAt;
    this.renderTimeText(null);
    delete this.statusCard.dataset.filename;
  }

  /** 結果を表示していない間: 節目と画像の一覧を外し、枠の開閉のボタンを隠す (#1442) */
  private clearAnswerViews(): void {
    this.timeline.render(null);
    this.screenRecords.render(undefined);
    this.layout.setResultShown(false);
  }

  private clearTypingCardState(): void {
    delete this.typingCard.dataset.inputOrigin;
    delete this.internalPasteCount.dataset.verified;
  }

  /** PoSW カード。色と言葉は shared が返した区分だけで決める (実行モードや記録された PoSW の有無から推し量らない)。 */
  private renderPoswCard(check: PoswCheckSummary | undefined, stats: PoswStatsDisplay | undefined): void {
    if (check) {
      const [status, label] = POSW_CHECK_VIEW[check.status];
      this.renderCardStatus(this.poswIcon, this.poswBadge, status, t(label));
      this.poswCard.dataset.poswCheck = check.status;
    } else {
      this.renderCardStatus(this.poswIcon, this.poswBadge, 'pending', t('assurance.notEvaluated'));
      delete this.poswCard.dataset.poswCheck;
    }
    this.poswIterations.textContent = check?.specIterations?.toLocaleString() ?? '-';
    this.poswTotalTime.textContent = check?.specIterations && stats ? `${Math.round(stats.totalTime)}ms` : '-';
  }

  /** 検査を実施していない proof (#995): 検査のカードを「無効」「外部入力あり」などと読ませず、未評価で出す。 */
  private markCheckCardsNotEvaluated(): void {
    const label = t('assurance.notEvaluated');
    this.renderCardStatus(this.typingIcon, this.typingBadge, 'pending', label);
    this.renderCardStatus(this.chainIcon, this.chainBadge, 'pending', label);
    this.renderCardStatus(this.anchoringIcon, this.anchoringBadge, 'pending', label);
    this.clearTypingCardState();
    this.pasteCount.textContent = '-';
    this.internalPasteCount.textContent = '-';
    this.externalInput.textContent = '-';
    this.anchoringStatus.textContent = label;
  }

  /** 内部ペーストの回数。記録は申告なので、元の文字列をこの証明の中で確かめられた回数を並べて出す。 */
  private renderInternalPasteCount(count: number, summary: ProcessSummary | undefined): void {
    const verified = summary?.verifiedInternalPasteCount ?? 0;
    this.internalPasteCount.dataset.verified = String(verified);
    this.internalPasteCount.textContent =
      count > 0 && summary ? t('result.internalPasteVerified', { count, verified }) : t('result.timesCount', { count });
  }

  /** カードのアイコン・バッジを 4 状態 (success / warning / error / pending) で描画する。 */
  private renderCardStatus(iconEl: HTMLElement, badgeEl: HTMLElement, status: CardStatus, badgeText: string): void {
    iconEl.className = `result-card-icon ${status}`;
    badgeEl.className = `result-card-badge ${status}`;
    badgeEl.textContent = badgeText;
  }

  /**
   * Anchoring (signed checkpoints) カードを描画
   * - anchored=false: badge は中立色「未アンカー」(署名が無いことの重さは、モードを見る信頼度の issue だけが言う。#1441)
   * - anchored && !valid: badge は error
   * - anchored && valid: badge は success。post-hoc 警告は別行で表示
   */
  private renderAnchoringCard(sc: ResultData['signedCheckpoint']): void {
    if (!sc?.anchored) {
      this.renderCardStatus(this.anchoringIcon, this.anchoringBadge, 'pending', t('result.anchoringUnavailable'));
      this.anchoringStatus.textContent = t('result.anchoringNone');
      this.anchoringCoverage.textContent = '-';
      this.anchoringTemporalRow.style.display = 'none';
      this.anchoringWarningRow.style.display = 'none';
      this.anchoringReasonRow.style.display = 'none';
      this.anchoringDetails.style.display = 'none';
      return;
    }
    if (!sc.valid) {
      this.anchoringIcon.className = 'result-card-icon error';
      this.anchoringBadge.className = 'result-card-badge error';
      this.anchoringBadge.textContent = t('result.anchoringInvalid');
      this.anchoringStatus.textContent = t('result.anchoringInvalid');
      this.anchoringCoverage.textContent = `${sc.coverage.signedCount}`;
      this.anchoringTemporalRow.style.display = 'none';
      this.anchoringWarningRow.style.display = 'none';
      if (sc.reason) {
        this.anchoringReasonRow.style.display = 'flex';
        this.anchoringReason.textContent = sc.reason;
      } else {
        this.anchoringReasonRow.style.display = 'none';
      }
      this.renderAnchoringDetails(sc);
      return;
    }

    this.anchoringIcon.className = 'result-card-icon success';
    this.anchoringBadge.className = 'result-card-badge success';
    this.anchoringBadge.textContent = t('result.anchoringVerified');
    this.anchoringStatus.textContent = t('result.anchoringVerified');
    this.anchoringCoverage.textContent = buildAnchoringCoverageText(sc.coverage);
    this.anchoringReasonRow.style.display = 'none';

    // 警告行は post-hoc・anchoring 密度 (ADR-0016)・未署名の末尾 (#295) を集約する
    // (どれも valid のまま出る)。
    const warnings: string[] = [];
    if (sc.temporal) {
      this.anchoringTemporalRow.style.display = 'flex';
      // post-hoc はイベント時刻 (ハッシュ対象) とサーバ時刻の照合で判定する (#320)。申告の clientTimestamp は出さない。
      const serverMin = Math.round(sc.temporal.serverSpanMs / 60000);
      const eventMin = Math.round(sc.temporal.eventSpanMs / 60000);
      const leadSec = (sc.temporal.maxEventLeadMs / 1000).toFixed(1);
      this.anchoringTemporal.textContent = `${leadSec}s (event ${eventMin}min / server ${serverMin}min)`;
      if (sc.temporal.postHocSuspected) warnings.push(t('result.anchoringPostHoc'));
    } else {
      this.anchoringTemporalRow.style.display = 'none';
    }
    if (sc.density?.sparse) warnings.push(t('result.anchoringSparse'));
    const unsignedTail = anchoringUnsignedTailWarning(sc.coverage);
    if (unsignedTail) warnings.push(unsignedTail);
    if (warnings.length > 0) {
      this.anchoringWarningRow.style.display = 'flex';
      this.anchoringWarning.textContent = warnings.join(' / ');
    } else {
      this.anchoringWarningRow.style.display = 'none';
    }

    this.renderAnchoringDetails(sc);
  }

  /**
   * 封印 starter の照合行 (#718)。束縛の前段で落ちた proof には starter が無いので行ごと隠す。照合していない
   * (問題パッケージ未提供)・試験束縛の無い proof でも、行を隠して前の proof の属性を外す (#1268)。
   * 状態契約として生の status を `data-starter` に出す (matched / mismatch / not-evaluated)。
   */
  private renderExamStarterRow(starter: ExamBindingVerificationResult['starter']): void {
    if (!starter) {
      this.examStarterRow.style.display = 'none';
      this.examStarterRow.removeAttribute('data-starter');
      return;
    }
    this.examStarterRow.style.display = 'flex';
    this.examStarterRow.dataset.starter = starter.status;
    if (starter.status === 'not-evaluated') {
      this.examStarter.textContent = t('result.examStarterNotEvaluated');
      this.examStarter.className = 'result-row-value text-warning';
    } else {
      this.setExamPassFail(this.examStarter, starter.status === 'matched');
    }
  }

  /** PASS/FAIL の行値を色付きで設定する。 */
  /**
   * 許可言語の照合行 (#727)。starter と同じく、束縛の前段で落ちた proof には language が無いので行ごと隠し、
   * 照合していない・試験束縛の無い proof でも前の proof の属性を外す (#1268)。
   * 状態契約として生の status を `data-language-check` に出す (allowed / not-allowed / not-evaluated)。
   * proof.language は提出時の言語の自己申告で、PASS でも試験中に実行した言語の全履歴は保証しない。
   * ラベルで照合が申告値への照合だと示す (#911)。新仕様で言語を束縛したらラベルを出し分ける (#731)。
   */
  private renderExamLanguageRow(language: ExamBindingVerificationResult['language']): void {
    if (!language) {
      this.examLanguageRow.style.display = 'none';
      this.examLanguageRow.removeAttribute('data-language-check');
      return;
    }
    this.examLanguageRow.style.display = 'flex';
    this.examLanguageRow.dataset.languageCheck = language.status;
    if (language.status === 'not-evaluated') {
      this.examLanguage.textContent = t('result.examLanguageNotEvaluated');
      this.examLanguage.className = 'result-row-value text-warning';
    } else {
      this.setExamPassFail(this.examLanguage, language.status === 'allowed');
    }
  }

  /**
   * SEB の記録の照合の行 (#1053)。照合したときだけ出し、照合の対象外 (SEB を指定していない・束縛を確かめていない・記録しない仕様)
   * では行ごと隠す。状態契約として生の code を `data-seb` に出す。
   *
   * 表示だけで、合否にもタブの状態にも効かない (受理に使うのは verify-cli の `--require-seb` だけ。ADR-0061 と同じ)。Config Key は
   * .seb ファイルから計算できるので、一致でも緑にせず、SEB で受けた証明ではないと文で添える。記録の URL とハッシュは shared が返さない。
   */
  private renderExamSebRow(seb: SebEvidence | undefined): void {
    if (seb?.status !== 'evaluated') {
      this.examSebRow.style.display = 'none';
      this.examSebRow.removeAttribute('data-seb');
      return;
    }
    this.examSebRow.style.display = 'flex';
    this.examSebRow.dataset.seb = seb.code;
    this.examSeb.textContent = t(SEB_RESULT_TEXT[seb.code]);
    this.examSeb.className = `result-row-value${seb.code === 'seb-match' ? '' : ' text-warning'}`;
  }

  /**
   * 監督コードなしの試験の行 (#1624)。監督コードのある試験では行ごと隠し、`data-proctor-code` も外す (前の proof の値を残さない)。
   * 開始の合図の証拠が無いだけで合否ではないので、緑にも赤にもしない。
   */
  private renderExamProctorCodeRow(withoutProctorCode: boolean): void {
    if (!withoutProctorCode) {
      this.examProctorCodeRow.style.display = 'none';
      this.examProctorCodeRow.removeAttribute('data-proctor-code');
      return;
    }
    this.examProctorCodeRow.style.display = 'flex';
    this.examProctorCodeRow.dataset.proctorCode = 'none';
    this.examProctorCode.textContent = t('result.examNoProctorCode');
  }

  private setExamPassFail(el: HTMLElement, ok: boolean): void {
    el.textContent = ok ? t('result.examPass') : t('result.examFail');
    el.className = `result-row-value ${ok ? 'text-success' : 'text-danger'}`;
  }

  /**
   * 試験束縛 (ADR-0006) カードを描画する。
   * - exam proof でなければ非表示。
   * - root 束縛は常時表示 (proof 自己完結・package 不要)。
   * - 問題パッケージ未提供なら「読み込む」を促し、署名/内容行は隠す。
   * - パッケージ提供時は署名/packageHash/内容/time-box を表示。
   *
   * data-* を持つ行 (監督コード・SEB・入力条件・starter・許可言語) は分岐の前に描き、照合していない・試験束縛の無い proof でも
   * 前の proof の属性を残さない (状態契約「判定を表示していない間は付けない」。#1268)。
   */
  private renderExamBindingCard(eb?: ResultData['examBinding']): void {
    this.renderExamProctorCodeRow(eb?.withoutProctorCode === true);
    this.renderExamSebRow(eb?.seb);
    renderInputConditions(this.examInputConditions, eb?.inputConditions);
    this.renderExamStarterRow(eb?.binding?.starter);
    this.renderExamLanguageRow(eb?.binding?.language);
    if (!eb) {
      this.cardExamBinding.style.display = 'none';
      return;
    }
    this.cardExamBinding.style.display = 'block';
    this.examProblem.textContent = buildExamIdentifierLabel(eb);
    this.setExamPassFail(this.examRoot, eb.rootValid);

    const b = eb.binding;
    const pkgRows = [this.examSignatureRow, this.examPackageHashRow, this.examContentRow, this.examTimeboxRow];
    if (!b) {
      // 問題パッケージ未提供: root 束縛のみ。署名/内容はスキップ。
      for (const r of pkgRows) r.style.display = 'none';
      this.examReasonRow.style.display = 'none';
      this.examNoteRow.style.display = 'flex';
      this.renderCardStatus(
        this.examIcon,
        this.examBadge,
        examBindingCardStatus(eb),
        eb.rootValid ? t('result.examRootBound') : t('result.examRootUnbound')
      );
      // 「問題パッケージを読み込む」導線は折りたたみの中にあるので、未提供のうちは開いておく
      // (add のみ。ユーザーが畳んだ状態を toggle で上書きしない)。
      setCardExpanded(this.cardExamBinding, true);
      return;
    }

    // パッケージ提供: 完全束縛検証。
    this.examNoteRow.style.display = 'none';
    this.examSignatureRow.style.display = 'flex';
    this.examPackageHashRow.style.display = 'flex';
    this.examContentRow.style.display = 'flex';
    this.setExamPassFail(this.examSignature, b.packageSignatureValid);
    this.setExamPassFail(this.examPackageHash, b.packageHashMatches);
    this.setExamPassFail(this.examContentHash, b.problemContentHashMatches);
    if (b.timeBox) {
      this.examTimeboxRow.style.display = 'flex';
      this.examTimebox.textContent = `${b.timeBox.releaseTime} … ${b.timeBox.deadline}`;
    } else {
      this.examTimeboxRow.style.display = 'none';
    }
    if (!b.valid && b.reason) {
      this.examReasonRow.style.display = 'flex';
      this.examReason.textContent = b.reason;
    } else {
      this.examReasonRow.style.display = 'none';
    }
    this.renderCardStatus(
      this.examIcon,
      this.examBadge,
      examBindingCardStatus(eb),
      b.valid ? t('result.examBound') : t('result.examFailed')
    );
  }

  /**
   * 「時刻アンカー」カード展開時の根拠詳細を描画する。
   *
   * Card 上段に出している「状態 / カバレッジ / 時間スパン比」だけでは
   * 「なぜ verify=true / false なのか」を辿れないため、ここで:
   *  - 使用された署名鍵の registry 整合性 (鍵 ID / status / 有効期間 / 説明)
   *  - 最初/最後の anchor の (cp index, eventIndex, server/client timestamp)
   *  - 時間スパンの生値と post-hoc 判定の閾値
   *  - 個別 checkpoint 検証の合否カウントと失敗位置
   * を提示する。
   */
  private renderAnchoringDetails(sc: NonNullable<ResultData['signedCheckpoint']>): void {
    const report = sc.report;
    if (!report) {
      this.anchoringDetails.style.display = 'none';
      return;
    }
    this.anchoringDetails.style.display = '';
    this.anchoringDetailsContent.innerHTML = this.buildAnchorDetailsHtml(report, sc.temporal);
  }

  /**
   * 詳細セクションの内側 HTML を組み立てる。
   *
   * Pure な関数として書いており、外部の DOM state には依存しない。
   * 渡される値は worker 由来で機械生成だが、念のため escapeHtml を通している。
   * 見出しはページ見出し (h1) のすぐ下の段にする (カードの題は見出しではない。#1301)。
   */
  private buildAnchorDetailsHtml(
    report: NonNullable<ResultData['signedCheckpoint']>['report'],
    temporal: NonNullable<ResultData['signedCheckpoint']>['temporal']
  ): string {
    if (!report) return '';
    const sections: string[] = [];

    // ---- Section: 署名鍵 ----
    if (report.keys.length > 0) {
      const keyItems = report.keys.map((k) => this.buildKeyRowHtml(k)).join('');
      sections.push(
        `<div class="anchoring-detail-section">
          <h2 class="anchoring-detail-heading">${escapeHtml(t('result.anchoringSectionKeys'))}</h2>
          <div class="anchoring-key-list">${keyItems}</div>
        </div>`
      );
    }

    // ---- Section: アンカー範囲 ----
    const rangeRows: string[] = [];
    rangeRows.push(this.detailRow(t('result.anchoringTotalCheckpoints'), String(report.totalCheckpoints)));
    rangeRows.push(this.detailRow(t('result.anchoringSignedCount'), String(report.signedCount)));
    rangeRows.push(this.detailRow(t('result.anchoringValidCount'), String(report.validCount)));
    if (report.firstSeenAt) {
      rangeRows.push(this.detailRow(t('result.anchoringFirstSeenAt'), report.firstSeenAt));
    }
    if (report.firstAnchor) {
      rangeRows.push(this.detailRow(t('result.anchoringFirstAnchor'), this.formatAnchorPoint(report.firstAnchor)));
    }
    if (report.lastAnchor) {
      rangeRows.push(this.detailRow(t('result.anchoringLastAnchor'), this.formatAnchorPoint(report.lastAnchor)));
    }
    if (report.initialEventChainHash) {
      rangeRows.push(
        this.detailRow(t('result.anchoringInitialChainHash'), report.initialEventChainHash, 'anchoring-detail-hash')
      );
    }
    sections.push(
      `<div class="anchoring-detail-section">
        <h2 class="anchoring-detail-heading">${escapeHtml(t('result.anchoringSectionRange'))}</h2>
        ${rangeRows.join('')}
      </div>`
    );

    // ---- Section: 時間スパン分析 ----
    if (temporal) {
      const serverSec = (temporal.serverSpanMs / 1000).toFixed(1);
      const eventSec = (temporal.eventSpanMs / 1000).toFixed(1);
      const leadSec = (temporal.maxEventLeadMs / 1000).toFixed(1);
      const clientSec = (temporal.clientSpanMs / 1000).toFixed(1);
      const ratioStr = temporal.ratio !== null ? temporal.ratio.toFixed(3) : 'n/a';
      const verdictKey = temporal.postHocSuspected ? 'result.anchoringPostHocFlagged' : 'result.anchoringPostHocClear';
      const verdictClass = temporal.postHocSuspected ? 'anchoring-verdict warning' : 'anchoring-verdict success';
      sections.push(
        `<div class="anchoring-detail-section">
          <h2 class="anchoring-detail-heading">${escapeHtml(t('result.anchoringSectionTemporal'))}</h2>
          ${this.detailRow(t('result.anchoringServerSpan'), `${serverSec}s (${temporal.serverSpanMs}ms)`)}
          ${this.detailRow(t('result.anchoringEventSpan'), `${eventSec}s (${Math.round(temporal.eventSpanMs)}ms)`)}
          ${this.detailRow(t('result.anchoringEventLead'), `${leadSec}s (${Math.round(temporal.maxEventLeadMs)}ms)`)}
          ${this.detailRow(t('result.anchoringClientSpan'), `${clientSec}s (${temporal.clientSpanMs}ms)`)}
          ${this.detailRow(t('result.anchoringRatio'), ratioStr)}
          <p class="anchoring-detail-note">${escapeHtml(t('result.anchoringPostHocCriteria'))}</p>
          <p class="${verdictClass}">${escapeHtml(t(verdictKey))}</p>
        </div>`
      );
    }

    // ---- Section: 個別検証 / 失敗 ----
    if (report.failedEnvelopes.length === 0 && report.warningEnvelopes.length === 0) {
      sections.push(
        `<div class="anchoring-detail-section">
          <h2 class="anchoring-detail-heading">${escapeHtml(t('result.anchoringSectionChecks'))}</h2>
          <p class="anchoring-detail-success">✓ ${escapeHtml(t('result.anchoringNoFailures'))} (${report.validCount}/${report.signedCount})</p>
        </div>`
      );
    } else {
      const failures = report.failedEnvelopes
        .map(
          (e) =>
            `<li class="anchoring-failure-item">${escapeHtml(
              this.formatFailureLine(e.checkpointIndex, e.eventIndex, e.reason)
            )}</li>`
        )
        .join('');
      const warnings = report.warningEnvelopes
        .map((e) => {
          const reason =
            e.reason === 'key-revoked-but-trusted-by-time' ? t('result.anchoringWarningRevoked') : e.reason;
          return `<li class="anchoring-warning-item">${escapeHtml(
            this.formatFailureLine(e.checkpointIndex, e.eventIndex, reason)
          )}</li>`;
        })
        .join('');
      sections.push(
        `<div class="anchoring-detail-section">
          <h2 class="anchoring-detail-heading">${escapeHtml(t('result.anchoringSectionFailures'))}</h2>
          ${failures ? `<ul class="anchoring-failure-list">${failures}</ul>` : ''}
          ${warnings ? `<ul class="anchoring-warning-list">${warnings}</ul>` : ''}
        </div>`
      );
    }

    return sections.join('');
  }

  private buildKeyRowHtml(
    k: NonNullable<ResultData['signedCheckpoint']>['report'] extends infer R
      ? R extends { keys: Array<infer K> }
        ? K
        : never
      : never
  ): string {
    const statusKey =
      k.status === 'active'
        ? 'result.anchoringKeyStatusActive'
        : k.status === 'revoked'
          ? 'result.anchoringKeyStatusRevoked'
          : 'result.anchoringKeyStatusUnknown';
    const statusClass = k.status === 'active' ? 'success' : k.status === 'revoked' ? 'error' : 'warning';
    const rows: string[] = [];
    rows.push(`<div class="anchoring-key-id"><span class="anchoring-detail-hash">${escapeHtml(k.keyId)}</span></div>`);
    rows.push(`<div class="anchoring-key-status ${statusClass}">${escapeHtml(t(statusKey))}</div>`);
    if (k.description) {
      rows.push(this.detailRow(t('result.anchoringKeyDescription'), k.description));
    }
    if (k.algorithm) {
      rows.push(this.detailRow(t('result.anchoringKeyAlgorithm'), k.algorithm));
    }
    if (k.validFrom) {
      rows.push(this.detailRow(t('result.anchoringKeyValidFrom'), k.validFrom));
    }
    if (k.validUntil) {
      rows.push(this.detailRow(t('result.anchoringKeyValidUntil'), k.validUntil));
    }
    if (k.revokedAt) {
      rows.push(this.detailRow(t('result.anchoringKeyRevokedAt'), k.revokedAt));
    }
    return `<div class="anchoring-key-card">${rows.join('')}</div>`;
  }

  private detailRow(label: string, value: string, valueClass?: string): string {
    const cls = valueClass ? ` ${valueClass}` : '';
    return `<div class="anchoring-detail-row">
      <span class="anchoring-detail-label">${escapeHtml(label)}</span>
      <span class="anchoring-detail-value${cls}">${escapeHtml(value)}</span>
    </div>`;
  }

  private formatAnchorPoint(p: {
    checkpointIndex: number;
    eventIndex: number;
    serverTimestamp: string;
    clientTimestamp: string;
  }): string {
    const location = t('result.anchoringAnchorAt')
      .replace('{cpIdx}', String(p.checkpointIndex))
      .replace('{eventIdx}', String(p.eventIndex));
    const stamps = t('result.anchoringAnchorTimestamp')
      .replace('{server}', p.serverTimestamp)
      .replace('{client}', p.clientTimestamp);
    return `${location}\n${stamps}`;
  }

  private formatFailureLine(checkpointIndex: number, eventIndex: number, reason: string): string {
    return t('result.anchoringFailedAt')
      .replace('{cpIdx}', String(checkpointIndex))
      .replace('{eventIdx}', String(eventIndex))
      .replace('{reason}', reason);
  }

  updateChartStats(stats: {
    keydownCount: number;
    avgDwellTime: number;
    avgFlightTime: number;
    mouseEventCount: number;
  }): void {
    this.keydownCount.textContent = stats.keydownCount.toString();
    this.avgDwellTime.textContent = `${Math.round(stats.avgDwellTime)}ms`;
    this.avgFlightTime.textContent = `${Math.round(stats.avgFlightTime)}ms`;
    this.mouseEventCount.textContent = stats.mouseEventCount.toString();
    // 状態契約 (#1077): 共通統計の生の件数。どのチャートタブを選んでいても、結果を描いた時点で出る
    this.chartStats.dataset.keydownCount = String(stats.keydownCount);
    this.chartStats.dataset.mouseEventCount = String(stats.mouseEventCount);
  }

  /** 「画面の記録」の画像の一覧 (`undefined` = 提出物を読んでいない) */
  renderScreenRecords(screenshots: readonly VerifyScreenshot[] | undefined, evaluated: boolean): void {
    this.screenRecords.render(screenshots, evaluated);
  }

  /**
   * スクリーンショット検証結果を表示 (`undefined` = 未検査)
   */
  updateScreenshotVerification(summary: ScreenshotVerificationSummary | undefined, evaluated: boolean): void {
    const html = buildScreenshotVerificationHtml(summary, evaluated);

    if (html === null) {
      this.screenshotVerificationRow.style.display = 'none';
      return;
    }

    this.screenshotVerificationRow.style.display = '';
    this.screenshotVerification.innerHTML = html;
  }

  /**
   * 監視の記録の行 (#722)。表示だけで、タブの status や valid には効かない (受理の判定は verify-cli の要件)。
   * `null` (整合性が通っていない・監視の記録が何も無い) なら行を隠す。
   */
  updateMonitoringEvidence(evidence: MonitoringEvidence | null): void {
    this.updateMonitoringObservation(evidence);
    const html = buildMonitoringEvidenceHtml(evidence);
    if (html === null) {
      this.monitoringEvidenceRow.style.display = 'none';
      return;
    }
    this.monitoringEvidenceRow.style.display = '';
    this.monitoringEvidence.innerHTML = html;
  }

  /** 離脱と撮影の間隔の行 (#724)。共有の記録が無い proof では隠す。値は data-* の状態契約にも出す (E2E が CLI と比べる) */
  private updateMonitoringObservation(evidence: MonitoringEvidence | null): void {
    const html = buildMonitoringObservationHtml(evidence);
    const values = html === null ? null : evidence!.observation;
    const attributes: Array<[string, number | null | undefined]> = [
      ['data-absences', values?.absences],
      ['data-short-absences', values?.shortAbsences],
      ['data-short-absence-total-ms', values?.shortAbsenceTotalMs],
      ['data-absences-without-capture', values?.absencesWithoutCapture],
      ['data-longest-capture-interval-ms', values?.longestCaptureIntervalMs],
    ];
    for (const [name, value] of attributes) {
      if (value === null || value === undefined) this.monitoringObservation.removeAttribute(name);
      else this.monitoringObservation.setAttribute(name, String(value));
    }
    this.monitoringObservationRow.style.display = html === null ? 'none' : '';
    this.monitoringObservation.innerHTML = html ?? '-';
  }

  reset(): void {
    // Reset all cards to pending state
    const icons = [this.typingIcon, this.chainIcon, this.poswIcon];
    const badges = [this.typingBadge, this.chainBadge, this.poswBadge];

    icons.forEach((icon) => {
      icon.className = 'result-card-icon pending';
    });

    badges.forEach((badge) => {
      badge.className = 'result-card-badge pending';
      badge.textContent = '-';
    });

    // Reset status
    this.clearVerdictState();
    this.statusIcon.className = 'result-status-icon';
    this.statusIcon.innerHTML = '<i class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></i>';
    this.statusTitle.textContent = t('result.statusVerifying');
    this.statusFilename.textContent = '';

    // Reset stats
    this.statEvents.textContent = '-';
    this.statTime.textContent = '-';
    this.statSpeed.textContent = '-';

    // Reset code preview
    const codeEl = this.codePreview.querySelector('code');
    if (codeEl) {
      codeEl.textContent = '';
    }

    // Collapse all cards
    for (const card of document.querySelectorAll('.result-card')) setCardExpanded(card, false);
  }

  // ============================================================================
  // 検証進捗表示メソッド
  // ============================================================================

  /**
   * 検証進捗表示を開始（ファイル名を設定してタイマーを開始）
   */
  startProgress(filename: string): void {
    this.progressView.start(filename);
    this.show();
    this.showLoading();
  }

  /**
   * 検証をキャンセルしたタブの表示 (#331)。判定は無いので進捗 UI のまま「キャンセルした」と再検証の導線を出す。
   * showLoading が判定の data-* を外す (状態契約: 判定を表示していない間は属性を付けない)。
   */
  showCancelled(filename: string): void {
    this.progressView.cancel(filename);
    this.show();
    this.showLoading();
  }

  /**
   * 検証からの進み具合の通知を表示へ写す
   */
  reportProgress(details: ProgressDetails, overallPercent: number): void {
    this.progressView.report(details, overallPercent);
  }

  /**
   * 進捗タイマーを停止
   */
  stopProgressTimer(): void {
    this.progressView.stopTimer();
  }

  /**
   * 検証完了時の処理
   */
  finishProgress(): void {
    this.progressView.finish();
  }

  /**
   * 検証エラー時の処理
   */
  errorProgress(step: VerificationStepType, errorMessage?: string): void {
    this.progressView.fail(step, errorMessage);
  }

  // ============================================================================
  // 信頼度表示メソッド
  // ============================================================================

  /**
   * 信頼度バッジを描画
   */
  private renderTrustBadge(trustResult: TrustResult): void {
    const colorMap: Record<TrustLevel, string> = {
      verified: 'success',
      noted: 'noted',
      partial: 'warning',
      failed: 'error',
    };
    const iconMap: Record<TrustLevel, string> = {
      verified: 'codicon codicon-pass',
      noted: 'codicon codicon-info',
      partial: 'codicon codicon-warning',
      failed: 'codicon codicon-error',
    };

    const { level, issues } = trustResult;

    this.statusIcon.className = `result-status-icon ${colorMap[level]}`;
    // 状態契約: 総合判定の生の値 (verified | noted | partial | failed)。色クラスでは区別しない。
    this.statusIcon.dataset.level = level;
    this.statusIcon.innerHTML = `<i class="${iconMap[level]}" aria-hidden="true"></i>`;

    // イシューリストの表示
    if (issues.length > 0) {
      this.renderIssuesList(issues);
    } else {
      this.clearIssuesList();
    }
  }

  /**
   * 最上部の見出し (整合性) と、その下の時刻の文を描画する (#1441)。状態契約: 見出しは `data-finding` (`IntegrityFinding` の値) と、
   * 連結が切れた位置の `data-broken-at` (イベントの番号)。
   */
  private renderHeadline(headline: IntegrityHeadline, assurance: AssuranceResult | undefined): void {
    this.statusTitle.textContent = integrityHeadlineText(headline);
    this.statusTitle.dataset.finding = headline.finding;
    if (headline.brokenAt === undefined) {
      delete this.statusTitle.dataset.brokenAt;
    } else {
      this.statusTitle.dataset.brokenAt = String(headline.brokenAt);
    }
    this.renderTimeText(assurance ?? null);
  }

  /** 時刻の文。言うことが無いとき (判定を出していない・検査していない) は、要素ごと隠して `data-temporal` も外す */
  private renderTimeText(assurance: AssuranceResult | null): void {
    const text = assurance ? temporalHeadlineText(assurance.temporal, assurance.integrity) : null;
    this.statusTime.textContent = text ?? '';
    this.statusTime.hidden = text === null;
    if (assurance && text !== null) {
      this.statusTime.dataset.temporal = assurance.temporal;
    } else {
      delete this.statusTime.dataset.temporal;
    }
  }

  /**
   * イシューリストを描画 (並びは TrustCalculator が決めた重い順のまま)
   */
  private renderIssuesList(issues: TrustIssue[]): void {
    // 既存のイシューリストを削除
    this.clearIssuesList();

    // イシューリストコンテナを作成
    const issuesContainer = document.createElement('div');
    issuesContainer.className = 'trust-issues';
    issuesContainer.id = 'trust-issues-list';

    for (const issue of issues) {
      const issueEl = document.createElement('div');
      issueEl.className = `trust-issue-item ${issue.severity}`;
      // 状態契約 (E2E が翻訳テキストではなくこれを読む。verify/AGENTS.md)
      issueEl.dataset.component = issue.component;
      issueEl.dataset.severity = issue.severity;

      issueEl.innerHTML = `
        <i class="${ISSUE_ICON[issue.severity]}" aria-hidden="true"></i>
        <span class="trust-issue-component">${escapeHtml(this.getComponentLabel(issue.component))}</span>
        <span class="trust-issue-message">${escapeHtml(issue.message)}</span>
      `;

      issuesContainer.appendChild(issueEl);
    }

    // ステータスカードの後に挿入
    this.statusCard.after(issuesContainer);
  }

  /**
   * イシューリストをクリア
   */
  private clearIssuesList(): void {
    const existing = document.getElementById('trust-issues-list');
    if (existing) {
      existing.remove();
    }
  }

  /**
   * コンポーネント名のラベルを取得
   */
  private getComponentLabel(component: string): string {
    const labels: Record<string, string> = {
      metadata: t('trust.components.metadata'),
      version: t('trust.components.version'),
      chain: t('trust.components.chain'),
      posw: t('trust.components.posw'),
      screenshots: t('trust.components.screenshots'),
      source: t('trust.components.source'),
      anchoring: t('trust.components.anchoring'),
      exam: t('trust.components.exam'),
      typing: t('trust.components.typing'),
    };
    return labels[component] || component;
  }

  /**
   * チェーン検証エラー詳細を表示
   */
  private renderChainErrorDetails(details?: ChainErrorDetails): void {
    if (!details) {
      this.chainErrorDetails.style.display = 'none';
      return;
    }

    this.chainErrorDetails.style.display = 'block';

    // エラー位置
    const position = `${details.errorAt.toLocaleString()} / ${details.totalEvents.toLocaleString()} (${((details.errorAt / details.totalEvents) * 100).toFixed(1)}%)`;
    this.chainErrorPosition.textContent = position;

    // エラー種別 (use i18n translations)
    const errorTypeKey = `chain.errorDetails.errorTypes.${details.errorType}` as const;
    const errorTypeLabel = t(errorTypeKey) || details.errorType;
    this.chainErrorType.textContent = errorTypeLabel;

    // エラーメッセージ
    this.chainErrorMessage.textContent = details.message;

    // ハッシュ値（存在する場合のみ表示）
    if (details.expectedHash) {
      this.chainErrorExpectedRow.style.display = 'flex';
      this.chainErrorExpected.textContent = details.expectedHash;
    } else {
      this.chainErrorExpectedRow.style.display = 'none';
    }

    if (details.computedHash) {
      this.chainErrorComputedRow.style.display = 'flex';
      this.chainErrorComputed.textContent = details.computedHash;
    } else {
      this.chainErrorComputedRow.style.display = 'none';
    }

    // タイムスタンプ詳細（タイムスタンプエラーの場合のみ）
    if (
      details.errorType === 'timestamp' &&
      details.previousTimestamp !== undefined &&
      details.currentTimestamp !== undefined
    ) {
      this.chainErrorTimestampRow.style.display = 'flex';
      this.chainErrorTimestamp.textContent = `${details.previousTimestamp.toFixed(2)}ms → ${details.currentTimestamp.toFixed(2)}ms`;
    } else {
      this.chainErrorTimestampRow.style.display = 'none';
    }
  }
}

/**
 * Anchoring カードの coverage 行 (署名 cp が有効なとき)。署名 cp 数と割合に、最後の署名 cp が指す
 * イベント位置を添える (#295)。割合だけでは「どこで署名が途切れたか」が読めない。
 * 値は検証済みの数値だけで、proof 由来の文字列を含まない (textContent に入る)。
 */
export function buildAnchoringCoverageText(coverage: SignedCheckpointsVerificationResult['coverage']): string {
  const pct = (coverage.coverageRatio * 100).toFixed(1);
  const base = `${coverage.signedCount} (${pct}%)`;
  if (coverage.lastSignedEventIndex === null) return base;
  return `${base} · ${t('result.anchoringLastSigned', { index: coverage.lastSignedEventIndex })}`;
}

/**
 * 未署名の末尾 (#295) の警告文。最後の署名 cp より後にイベントが残るときだけ返す。
 * 末尾はサーバ時刻の上界を持たず、三層保証の時刻アンカーも `anchored` にならない
 * (shared の `deriveAssurance`)。ここは表示だけで、判定は導出し直さない。
 */
export function anchoringUnsignedTailWarning(coverage: SignedCheckpointsVerificationResult['coverage']): string | null {
  if (coverage.unsignedTailEvents <= 0 || coverage.lastSignedEventIndex === null) return null;
  return t('result.anchoringUnsignedTail', {
    count: coverage.unsignedTailEvents,
    index: coverage.lastSignedEventIndex,
  });
}

/**
 * 試験束縛カードの「問題」行の文言を組み立てる (#273)。`renderExamBindingCard` の純粋部分。
 *
 * 束縛が合格したときだけ検証済み manifest の識別子を表示する。package 未提供・束縛失敗では
 * proof の自己申告値なので、検証済みに見せないよう「自己申告・未検証」を添える。
 * 戻り値は textContent に入れる (HTML ではない)。
 */
export function buildExamIdentifierLabel(eb: NonNullable<ResultData['examBinding']>): string {
  const verified = eb.binding?.valid ? eb.binding.verifiedIds : undefined;
  const ids = verified ?? eb;
  const variant = ids.variant ? ` / ${ids.variant}` : '';
  const label = `${ids.examId} / ${ids.problemId}${variant}`;
  return verified ? label : `${label} (${t('result.examSelfReported')})`;
}

/**
 * 試験束縛カードの見た目の状態 (#281)。`renderExamBindingCard` の純粋部分。
 *
 * 問題パッケージ未提供は root 束縛しか見ていない = 完全束縛ではないので、root が合っていても
 * success (緑) にはせず、中立の pending にする (信頼度が「exam だが問題パッケージ未読込」を note にするのと
 * 同じ向き。読み込んでいないのは検証する側の都合で、提出の落ち度ではない。#1441)。root が合わなければ error。
 */
export function examBindingCardStatus(eb: NonNullable<ResultData['examBinding']>): 'success' | 'pending' | 'error' {
  if (!eb.binding) return eb.rootValid ? 'pending' : 'error';
  return eb.binding.valid ? 'success' : 'error';
}

/** 試験束縛カードの SEB の行の文 (#1053) */
const SEB_RESULT_TEXT: Record<SebMatchCode, string> = {
  'seb-match': 'result.examSebMatch',
  'seb-opened-outside': 'result.examSebOpenedOutside',
  'seb-config-key-mismatch': 'result.examSebMismatch',
  'seb-not-recorded': 'result.examSebNotRecorded',
};

/** 「外部入力」の行の文。外部の入力の記録と、出所を確認できない内部ペーストの記録を、別の言葉で出す。 */
const EXTERNAL_INPUT_TEXT: Record<InputOrigin, string> = {
  'pure-typing': 'result.externalInputNo',
  external: 'result.externalInputYes',
  'unverified-internal-paste': 'result.externalInputUnverified',
  mixed: 'result.externalInputMixed',
};

/** 入力の出どころの短い言い方。外部と出所不明の両方があれば、両方を並べる。 */
function inputOriginLabel(origin: InputOrigin, labels: { pure: string; external: string; unverified: string }): string {
  switch (origin) {
    case 'pure-typing':
      return labels.pure;
    case 'external':
      return labels.external;
    case 'unverified-internal-paste':
      return labels.unverified;
    case 'mixed':
      return `${labels.external} · ${labels.unverified}`;
  }
}

/**
 * 三層保証バッジ列 (ADR-0020) の内側 HTML を組み立てる。`renderAssurance` の純粋部分。
 *
 * DOM に触れないので単体テストできる。**戻り値はそのまま innerHTML に入る** ため、
 * 埋め込む値は例外なく `escapeHtml` を通すこと (#210)。
 */
export function buildAssuranceStripHtml(
  assurance: AssuranceResult,
  mode?: ResultData['mode'],
  processSummary?: ProcessSummary
): string {
  // #214: fast モード (PoSW 未再計算) は proven ではないので緑にしない。確かめていないだけで、合わない所が
  // あるわけではないので、警告の色にもせず中立色で「一部未検証」であることを出す (#1441)。
  let integrityClass: string;
  let integrityValue: string;
  let integrityHint: string;
  switch (assurance.integrity) {
    case 'proven':
      integrityClass = 'success';
      integrityValue = t('assurance.integrityProven');
      integrityHint = t('assurance.integrityHint');
      break;
    case 'partial':
      integrityClass = 'neutral';
      integrityValue = t('assurance.integrityPartial');
      integrityHint = t('assurance.integrityPartialHint');
      break;
    case 'not-evaluated':
      // #995: 検査していない。失敗 (赤) ではないので中立色で出す。
      integrityClass = 'neutral';
      integrityValue = t('assurance.notEvaluated');
      integrityHint = t('assurance.notEvaluatedHint');
      break;
    default:
      integrityClass = 'error';
      integrityValue = t('assurance.integrityFailed');
      integrityHint = t('assurance.integrityHint');
  }

  let temporalClass: string;
  let temporalValue: string;
  // 検査していないので、署名が無いとも言えない (時刻アンカーのカードと同じ「未評価」にする。#1442)
  const temporal = assurance.integrity === 'not-evaluated' ? 'not-evaluated' : assurance.temporal;
  switch (temporal) {
    case 'not-evaluated':
      temporalClass = 'neutral';
      temporalValue = t('assurance.notEvaluated');
      break;
    case 'anchored':
      temporalClass = 'success';
      temporalValue = t('assurance.temporalAnchored');
      break;
    case 'exam-t0':
      temporalClass = 'success';
      temporalValue = t('assurance.temporalExamT0');
      break;
    case 'partial':
      temporalClass = 'warning';
      temporalValue = t('assurance.temporalPartial');
      break;
    default:
      // 証拠が無いだけで、合わないのではない (#1441)
      temporalClass = 'neutral';
      temporalValue = t('assurance.temporalUnanchored');
  }

  const p = assurance.provenance;
  const provenanceParts: string[] = [
    assurance.integrity === 'not-evaluated'
      ? t('assurance.notEvaluated')
      : inputOriginLabel(inputOriginOf(p.pureTyping, processSummary), {
          pure: t('assurance.pureTypingYes'),
          external: t('assurance.pureTypingNo'),
          unverified: t('assurance.unverifiedInternalPaste'),
        }),
  ];
  // 検査していない証明の「シグナル 0」は、手掛かりが無いという意味にならないので出さない (#1320)
  if (p.notableSignals !== null && !(assurance.integrity === 'not-evaluated' && p.notableSignals === 0)) {
    provenanceParts.push(`${t('assurance.signals')} ${p.notableSignals}`);
  }

  // mode は proof.json 由来 (自己申告) — 入力層で allowlist 済みだが、`t()` は未登録キーを
  // キー文字列のまま返すため、表示層でも必ずエスケープする (#210 は二重に防ぐ)。
  // data-axis / data-level / data-pure-typing / data-mode は状態契約 (verify/AGENTS.md)。
  // 値は shared の enum そのもので、色クラス (neutral が整合性と時刻アンカーで同じ) では区別しない。
  // 著述性はレベルを持たない advisory なので data-level を出さない (ADR-0009 / ADR-0020)。
  const modeChip = mode
    ? `<span class="assurance-chip neutral" data-axis="mode" data-mode="${escapeHtml(mode)}" title="${escapeHtml(t('assurance.modeSelfAsserted'))}">
         <span class="assurance-chip-label">${escapeHtml(t('assurance.modeLabel'))}</span>
         <span class="assurance-chip-value">${escapeHtml(t(`assurance.mode.${mode}`))}</span>
       </span>`
    : '';

  return `
    <span class="assurance-chip ${integrityClass}" data-axis="integrity" data-level="${escapeHtml(assurance.integrity)}" title="${escapeHtml(integrityHint)}">
      <span class="assurance-chip-label">${t('assurance.integrity')}</span>
      <span class="assurance-chip-value">${escapeHtml(integrityValue)}</span>
    </span>
    <span class="assurance-chip ${temporalClass}" data-axis="temporal" data-level="${escapeHtml(assurance.temporal)}" title="${escapeHtml(t('assurance.temporalHint'))}">
      <span class="assurance-chip-label">${t('assurance.temporal')}</span>
      <span class="assurance-chip-value">${temporalValue}</span>
    </span>
    <span class="assurance-chip advisory" data-axis="provenance" data-pure-typing="${p.pureTyping ? 'true' : 'false'}" title="${escapeHtml(t('assurance.provenanceHint'))}">
      <span class="assurance-chip-label">${t('assurance.provenance')}</span>
      <span class="assurance-chip-value">${provenanceParts.map((x) => escapeHtml(x)).join(' · ')}</span>
    </span>
    ${modeChip}
  `;
}

/**
 * `#assurance-strip` に三層保証の状態契約 (verify/AGENTS.md「状態契約」) を書く。
 * 値は shared の `deriveAssurance` が返す生の enum で、翻訳テキストや色クラスに依存しない。
 */
export function applyAssuranceState(
  el: HTMLElement,
  assurance: AssuranceResult,
  processSummary?: ProcessSummary
): void {
  el.dataset.integrity = assurance.integrity;
  el.dataset.temporal = assurance.temporal;
  el.dataset.pureTyping = assurance.provenance.pureTyping ? 'true' : 'false';
  el.dataset.inputOrigin =
    assurance.integrity === 'not-evaluated'
      ? 'not-evaluated'
      : inputOriginOf(assurance.provenance.pureTyping, processSummary);
}

/** 判定を表示していない状態 = 属性が無い、を表す (値 `none` などは使わない)。 */
export function clearAssuranceState(el: HTMLElement): void {
  delete el.dataset.integrity;
  delete el.dataset.temporal;
  delete el.dataset.pureTyping;
  delete el.dataset.inputOrigin;
}

/**
 * スクリーンショット検証行の内側 HTML を組み立てる。`updateScreenshotVerification` の純粋部分。
 *
 * verify-cli の `Screenshots:` セクションと**同じ 3 状態**を出す (#213):
 *
 * - `undefined` (未検査): 「検査していない」と明示する。行を隠すと「スクショ 0 枚のセッション」と
 *   区別できず、検査していない事実が緑に見える (overclaim)
 * - `chainOnly > 0`: チェーンに記録があるのに manifest に entry が無い (warning)
 * - それ以外: 検証済み / 欠損 (warning) / 不一致 (error) の内訳。色は信頼度の issue の重さと同じにする
 *
 * `evaluated` が false (対応していない版・構造不正) なら、照合の相手の記録を確かめていないので「未評価」とだけ出す (#1442)。
 *
 * 戻り値が `null` のときだけ行を隠す (検査済みで画像も画像の記録も無いセッション。CLI も沈黙する)。
 */
export function buildScreenshotVerificationHtml(
  summary: ScreenshotVerificationSummary | undefined,
  evaluated = true
): string | null {
  if (!summary) {
    return `<span class="muted">${escapeHtml(t('result.screenshotsNotChecked'))}</span>`;
  }

  const { total, verified, missing, tampered, chainOnly } = summary;
  if (total === 0 && chainOnly === 0) return null;
  if (!evaluated) return `<span class="muted">${escapeHtml(t('assurance.notEvaluated'))}</span>`;

  const parts: string[] = [];

  if (total > 0) {
    if (missing === 0 && tampered === 0) {
      parts.push(`<span class="success">${escapeHtml(t('result.screenshotsAllVerified', { verified, total }))}</span>`);
    } else if (tampered === 0) {
      parts.push(`<span class="warning">${escapeHtml(t('result.screenshotsMissing', { missing, total }))}</span>`);
    } else if (missing === 0) {
      parts.push(
        `<span class="error">${escapeHtml(t('result.screenshotsSomeInvalid', { invalid: tampered, total }))}</span>`
      );
    } else {
      parts.push(
        `<span class="error">${escapeHtml(t('result.screenshotsMissingAndTampered', { missing, tampered }))}</span>`
      );
    }
  }

  if (chainOnly > 0) {
    parts.push(`<span class="warning">${escapeHtml(t('result.screenshotsChainOnly', { count: chainOnly }))}</span>`);
  }

  return parts.join(' ');
}

/**
 * 監視の記録の行の内側 HTML (#722 / ADR-0061)。値は shared の `summarizeMonitoringEvidence` (verify-cli の
 * `--- Monitoring ---` と同じ要約) で、数値と固定の語彙だけを出す。受理の判定はしない (表示だけ)。
 *
 * 監視の記録 (撮影・共有の開始・共有なしの選択) が 1 件も無い proof では行を隠す (監視を使わない授業の proof に
 * 不足を出さない)。整合性が通っていない proof は呼び出し側が `null` を渡す (改ざん proof の値で監視を語らない)。
 */
export function buildMonitoringEvidenceHtml(evidence: MonitoringEvidence | null): string | null {
  if (!evidence) return null;
  const { screenshots: shots, screenShare: share } = evidence;
  if (shots.chainRecorded === 0 && share.starts === 0 && share.optOuts === 0) return null;

  const parts: string[] = [];
  if (!shots.inspectable) {
    parts.push(
      `<span class="muted">${escapeHtml(t('result.monitoringScreenshotsNotInspectable', { recorded: shots.chainRecorded }))}</span>`
    );
  } else if (shots.chainRecorded === 0) {
    // 「画面共有なし」を選んだ記録では撮影が無いのが当たり前で、合わないのではない (#1441)
    const noneClass = share.optOuts > 0 && share.starts === 0 ? 'muted' : 'warning';
    parts.push(`<span class="${noneClass}">${escapeHtml(t('result.monitoringScreenshotsNone'))}</span>`);
  } else {
    const missing = shots.missingFromManifest + shots.missingImages;
    parts.push(
      missing === 0 && shots.tampered === 0
        ? `<span class="success">${escapeHtml(t('result.monitoringScreenshotsVerified', { verified: shots.verified, recorded: shots.chainRecorded }))}</span>`
        : `<span class="warning">${escapeHtml(t('result.monitoringScreenshotsIncomplete', { recorded: shots.chainRecorded, missing, tampered: shots.tampered }))}</span>`
    );
  }

  if (share.starts === 0) {
    // 共有なしの選択は、記録に残った選択の事実 (信頼度の note と同じ重さ)。共有の記録そのものが無いときだけ警告にする
    parts.push(
      share.optOuts > 0
        ? `<span class="muted">${escapeHtml(t('result.monitoringShareOptedOut'))}</span>`
        : `<span class="warning">${escapeHtml(t('result.monitoringShareNotRecorded'))}</span>`
    );
  } else if (share.gaps.length === 0) {
    parts.push(`<span class="success">${escapeHtml(t('result.monitoringShareContinuous'))}</span>`);
  } else {
    const seconds = Math.round(share.gaps.reduce((sum, g) => sum + g.durationMs, 0) / 1000);
    parts.push(
      `<span class="warning">${escapeHtml(t('result.monitoringShareGaps', { count: share.gaps.length, seconds }))}</span>`
    );
  }
  parts.push(`<span class="muted">${escapeHtml(t('result.monitoringNote'))}</span>`);
  return parts.join(' ');
}

/**
 * 離脱と撮影の間隔の行の内側 HTML (#724)。shared が数えた値を、良し悪しの色を付けずに出す (verify-cli の
 * `--- Monitoring ---` と同じ値)。共有の記録が無い proof では `null` (共有していないのを「撮れなかった」と見せない)。
 */
export function buildMonitoringObservationHtml(evidence: MonitoringEvidence | null): string | null {
  if (!evidence) return null;
  const { absences, shortAbsences, shortAbsenceTotalMs, absencesWithoutCapture, longestCaptureIntervalMs } =
    evidence.observation;
  if (longestCaptureIntervalMs === null) return null;

  const lines = [
    t('result.monitoringAbsences', {
      absences,
      threshold: SHORT_ABSENCE_MS / 1000,
      short: shortAbsences,
      seconds: formatTenths(shortAbsenceTotalMs),
    }),
    t('result.monitoringAbsencesWithoutCapture', { count: absencesWithoutCapture }),
    t('result.monitoringLongestCaptureInterval', { seconds: formatTenths(longestCaptureIntervalMs) }),
  ];
  return [
    `<span>${lines.map((line) => escapeHtml(line)).join('<br>')}</span>`,
    `<span class="muted">${escapeHtml(t('result.monitoringObservationNote'))}</span>`,
  ].join('<br>');
}

/** 秒で小数 1 桁まで。短い離脱は 1 秒未満もあるので、丸めて 0 秒に見せない */
function formatTenths(ms: number): string {
  return (ms / 1000).toFixed(1);
}
