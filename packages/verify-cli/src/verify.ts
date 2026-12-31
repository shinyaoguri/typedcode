/**
 * Verification logic for CLI
 * Uses shared verification utilities from @typedcode/shared
 */

import {
  runAnalysis,
  deriveAssurance,
  summarizeAnalysisForAssurance,
  summarizeCoverageIntervals,
  summarizeProcess,
  summarizeCheckpointReceipts,
  summarizePoswCheck,
  summarizeRecordedOperations,
  normalizeProofLanguage,
  type ExamAuthorityKey,
  type SpecId,
  type SpecSupport,
  type ProofFile,
  type VerificationProgressCallback,
  type VerificationMode,
  type FullVerificationResult,
  type Analyzer,
  type AnalysisReport,
  type AssuranceResult,
  type ProcessSummary,
  type CheckpointReceiptSummary,
  type CoverageIntervalSummary,
  type PoswCheckSummary,
  type RecordedOperations,
  type ExamBindingVerificationResult,
  type ScreenshotVerificationSummary,
  type CheckpointPublicKey,
  type RootAnchorFailure,
  type UntrustedEnvironmentKey,
  type AcceptancePolicyResult,
  type MonitoringEvidence,
  type MonitoringScreenshotInput,
  summarizeMonitoringEvidence,
  applyMonitoringPolicy,
  hasMonitoringPolicy,
  type SebEvidence,
  type SebRecords,
  collectSebRecords,
  summarizeSebEvidence,
  applySebPolicy,
  summarizeInputConditions,
  applyInputConditionsPolicy,
  hasInputConditionsPolicy,
  type InputConditionsEvidence,
  hasSebPolicy,
} from '@typedcode/shared';
import { officialTrustSnapshot, type TrustSnapshot, type VerifyOptions } from '@typedcode/verifier';
import { verifyProofWithDetail, type ProofWithDetail } from '@typedcode/verifier/legacy-view';
import { ProgressBar } from './progress.js';
import { projectSpecResult, type LanguageHistoryEntry } from './specResult.js';

// Re-export ProofFile for use in other modules
export type { ProofFile };

/**
 * 試験モード (ADR-0006) の grader 結果。
 * - present: proof に exam ブロックがあるか。**`false` でも `--exam-package` が渡されていれば
 *   このオブジェクトは作られる** (#218: gate のサイレント無効化を許さない)。その場合
 *   examId / problemId / variant は無く、binding が shared の fail-closed 分岐の結果を持つ。
 * - rootBindingValid: proof 自己完結の exam root 束縛 (shared の rootValid)。package 不要。
 *   非 exam proof (present=false) では意味を持たないので false 固定。
 * - binding: 問題パッケージが渡されたときのみ。署名 → packageHash → root → 内容ハッシュ → time-box。
 */
export type CLIExamResult =
  | {
      present: true;
      /**
       * 試験の識別子。`identifiersVerified` が true のときは検証済み manifest の値、false のときは
       * proof の**自己申告**値 (#273)。検証済みに見せないこと。
       */
      examId: string;
      problemId: string;
      variant: string | null;
      /** 識別子が束縛検証 (署名済み package との照合) を通った値か。package 未提供・束縛失敗では false */
      identifiersVerified: boolean;
      packageProvided: boolean;
      rootBindingValid: boolean;
      binding?: ExamBindingVerificationResult;
      /** 監督コードなしの試験か (#1624)。時刻アンカーを `exam-t0` にせず、開始の時刻の確かめ方を案内する */
      withoutProctorCode: boolean;
      /**
       * 束縛が段ごとの合否を持たないとき (typing-proof@2 の束縛は 1 つの検査。legacy の proof に exam-package@2 を渡した
       * 場合も) に付く。出力は `binding` の段ごとの項目 (署名・packageHash など) を出さず、この合否だけを出す。
       */
      bindingSummary?: { valid: boolean };
    }
  | {
      present: false;
      packageProvided: true;
      rootBindingValid: false;
      binding: ExamBindingVerificationResult;
    };

export interface CLIVerificationResult {
  valid: boolean;
  /**
   * 受理ポリシーと CLI の gate (exam 束縛・スクリーンショット・提出物) を足す前の結論
   * (shared の `FullVerificationResult.integrityValid`)。`--result-json` が載せる。
   */
  integrityValid: boolean;
  metadataValid: boolean;
  /** 以下 4 つと `sessionTokenMismatch` は shared の同名フィールド。`--result-json` の `failedCheck` を導く材料 */
  rootValid?: boolean;
  finalHashValid?: boolean;
  contentValid?: boolean;
  checkpointValid?: boolean;
  sessionTokenMismatch?: boolean;
  chainValid: boolean;
  isPureTyping: boolean;
  eventCount: number;
  duration: number;
  pasteEvents: number;
  dropEvents: number;
  errorAt?: number;
  errorMessage?: string;
  language: string;
  mode: VerificationMode;
  poswSkipped: boolean;
  /** PoSW の検査の区分と、仕様が定める反復数 (#1185。`PoSW:` の行)。検査していない proof では無い */
  poswCheck?: PoswCheckSummary;
  signedCheckpoints: FullVerificationResult['signedCheckpoints'];
  /** root がサーバアンカーされているか (ADR-0017) */
  rootAnchored: boolean;
  /**
   * token はあるが検証できなかった (#329。shared の `FullVerificationResult.rootAnchorFailure`)。
   * 改ざんではないので整合性は落ちないが、`valid` は false (exit 1)。`keyId` は proof 由来。
   */
  rootAnchorFailure?: RootAnchorFailure;
  /**
   * token の署名は検証できたが、鍵の環境 (既定では staging) を信頼しなかったので root をアンカーに数えなかった
   * (#321。shared の `FullVerificationResult.rootAnchorUntrustedKey`)。`valid` は落とさない。
   * 署名 cp の側は `signedCheckpoints.untrustedKeys`。
   */
  rootAnchorUntrustedKey?: UntrustedEnvironmentKey;
  /**
   * 受理ポリシー (#296 / ADR-0043) の評価結果 (shared の `FullVerificationResult.policy` そのもの)。
   * `--require-*` を 1 つも立てなければ `applied` は全部 false で、`violations` は空。
   * 整合性が落ちた proof では評価しない (`evaluated: false`)。
   */
  policy: AcceptancePolicyResult;
  /**
   * 監視証拠の要約 (#722 / ADR-0061)。`--require-screenshots` / `--require-screen-share` を立て、整合性が通った
   * proof のときだけ付く (要件を立てなければ結果の形を変えない。改ざん proof の値で監視を語らない)。
   */
  monitoring?: MonitoringEvidence;
  /**
   * SEB の記録と問題パッケージの Config Key の照合 (#1053。shared の `summarizeSebEvidence` の値そのもの)。`--require-seb` を
   * 立て、整合性が通った proof のときだけ付く (要件を立てなければ結果の形を変えない)。
   */
  seb?: SebEvidence;
  /**
   * 検証を通った SEB の記録 (授業の配布物との照合の材料。#1639)。受験者が書ける URL とハッシュを含むので、**どの出力にも載せない**。
   * 整合性が通らなかった proof には付かない
   */
  sebRecords?: SebRecords;
  /**
   * 問題パッケージの入力条件と記録の照合 (#1324。shared の `summarizeInputConditions` の値そのもの)。照合できた proof と、
   * `--require-input-conditions` を立てた proof のときだけ付く。
   */
  inputConditions?: InputConditionsEvidence;
  /** 分析層 (ADR-0009) の advisory レポート。判定ではない。 */
  analysis: AnalysisReport;
  /** 三層保証語彙 (ADR-0020)。実証拠から機械導出した表示用語彙 (valid の置換ではない)。 */
  assurance: AssuranceResult;
  /** プロセス要約 (Phase 8 W3)。制作過程の中立な記述。 */
  processSummary: ProcessSummary;
  /**
   * typing-proof@2 で増えた記録の要約 (#1145。shared の `summarizeRecordedOperations` の値そのもの)。検査を実施していない
   * proof には付かない。**検索語と置換の文字列を含む**ので、Tier A・S のバンドル (ADR-0024) には渡さない。
   */
  recordedOperations?: RecordedOperations;
  /**
   * 署名 cp を受け取った記録から読める時刻の範囲 (#1147。shared の `summarizeCheckpointReceipts` の値そのもの)。判定にも
   * exit code にも効かない。検査を実施していない proof には付かない。
   */
  checkpointReceipts?: CheckpointReceiptSummary;
  /**
   * 分析の材料の量を、署名チェックポイントで区切った区間ごとに数えたもの (#1019)。検査を実施していない proof には付かない。
   * サーバの時刻を含むので、`analysis` には入れず Tier A・S (ADR-0024) に出さない。
   */
  coverageIntervals?: CoverageIntervalSummary;
  /** 試験モードの束縛検証 (ADR-0006)。exam proof でないときは undefined。 */
  exam?: CLIExamResult;
  /**
   * この検証器がその proof の仕様に対応しているか (shared の `verifyProofBySpec` の `support`。#995)。`supported` 以外は
   * 検査を 1 つも実施していない (`valid: false`・`assurance.integrity: 'not-evaluated'`)。各検査の false を「失敗」と
   * 読ませない。`declared` は shared が正規化した値だけなので表示に使ってよい (生の `proof.version` は攻撃者が書ける —
   * shared AGENTS.md 不変条件 11)。
   */
  support: SpecSupport;
  /**
   * スクリーンショット検証 (#147)。ZIP 入力で計算されたときのみ。undefined = 未検査
   * (JSON 単体入力など)。判定は shared の summarizeScreenshotArtifacts (verify web と同一実装)。
   */
  screenshots?: ScreenshotVerificationSummary;
  /**
   * 検証に使った仕様 (shared の `identifyProofSpec`。#933)。legacy 1.2.0 は `legacy-typing-proof@1.2.0`、
   * 新仕様は `typing-proof@2`、仕様の検証器を選べなかった入力は null。
   */
  spec?: SpecId | null;
  /** 新仕様 (typing-proof@N) の言語の履歴 (チェーンの `languageSet` から導いた値)。legacy と、導けない入力は null */
  languageHistory?: LanguageHistoryEntry[] | null;
  /**
   * 時刻アンカー層を `anchored` に上げなかった (typing-proof@2 の署名 cp は検査を通ったが、shared の結果に post-hoc の
   * 照合 `temporal` が無い。#939 から shared は照合を返すので、通常は付かない安全網)。
   * 三層保証の temporal は `partial` に抑えてあり、出力が理由を 1 行出す。
   */
  temporalCapped?: boolean;
}

/**
 * Tier A バンドル (ADR-0024) の `integrityValid` へ渡す値を導く (#219)。
 *
 * - `CLIVerificationResult.valid` は `--require-root-anchor` などの **gate 込み**の総合判定なので、
 *   「派生元 proof が整合性検証を通ったか」という ADR-0024 の契約とはずれる。そのまま渡すと
 *   gate で落ちただけの proof が `integrityValid: false` かつ `assurance.integrity: 'proven'` という
 *   自己矛盾したレコードになる。
 * - `=== 'proven'` にしないのは、ADR-0031 (#253) で `IntegrityLevel` に `'partial'` が入り fast モードが
 *   `'partial'` になるため。`'partial'` は「実施していない検査がある」であって「整合性が失敗した」では
 *   ないので、ここで false に潰してはいけない。
 * - `!== 'failed'` と書かない (#995): `'not-evaluated'` (対応していない版・仕様。検査を実施していない) まで true になる。
 *   通してよい値を列挙する。
 */
export function toBundleIntegrityValid(assurance: AssuranceResult): boolean {
  return assurance.integrity === 'proven' || assurance.integrity === 'partial';
}

export interface VerifyProofOptions {
  mode?: VerificationMode;
  /**
   * `--exam-package` で渡された問題パッケージを JSON.parse した値 (`.tcexam` か `exam-package@2`。任意)。検証せずに
   * そのまま shared の入口へ渡し、署名・復号・内容の束縛は入口が検証する (#995。「検証済み」の申告を渡す口は無い)。
   * proof の仕様に合わない形式なら束縛の失敗になる (パッケージを渡したのに黙って無視しない。#933)。
   */
  examPackage?: unknown;
  /** Moodle 提出時刻 (epoch ms, 任意)。time-box の withinWindow 判定に使う。 */
  submittedAtMs?: number;
  /** anchoring 密度 gate (ADR-0016)。true で密度が疎な proof を fail させる (採点 opt-in, 受理ポリシー #296)。 */
  requireAnchorDensity?: boolean;
  /** root アンカー必須 (ADR-0017)。true で root 未アンカー (serverNonce トークン無し) を fail させる (採点 opt-in)。 */
  requireRootAnchor?: boolean;
  /** 署名 cp 必須 (#296)。true で署名 cp が 1 件も無い proof を fail させる (`--require-signed-checkpoints`)。 */
  requireSignedCheckpoints?: boolean;
  /** 最終署名必須 (#296)。true で最終イベントが署名 cp に覆われていない proof を fail させる (`--require-final-anchor`)。 */
  requireTerminalAnchor?: boolean;
  /**
   * 撮影画像の要件 (#722 / ADR-0061。`--require-screenshots`)。その proof のチェーンが記録した画像が ZIP にそろい、
   * 改ざんが無いこと。JSON 単体の入力は検査できないので違反になる。判定は shared の `evaluateMonitoringPolicy`。
   */
  requireScreenshots?: boolean;
  /**
   * 画面共有の要件 (#722 / ADR-0061。`--require-screen-share`)。その proof のチェーンに共有の開始が記録されていること。
   * 共有の空白は報告だけで、違反にしない (閾値は #724 の後)。
   */
  requireScreenShare?: boolean;
  /**
   * SEB の要件 (#1053 / ADR-0064。`--require-seb`)。`examPackage` が SEB を指定し、proof の SEB の記録がすべてその Config Key に
   * 合い、SEB の外で開いた記録が無いこと。照合の対象外 (パッケージが無い・束縛を確かめていない・記録しない仕様など) も違反になる。
   */
  requireSeb?: boolean;
  /**
   * 入力条件の要件 (#1324 / ADR-1017。`--require-input-conditions`)。`examPackage` の指定した貼り付けと入力の補助の条件に、
   * 記録が合うこと。照合できないとき (パッケージが無い・束縛を確かめていない・記録しない仕様) も違反になる。既定 false。
   */
  requireInputConditions?: boolean;
  /**
   * 分析に使う Analyzer 群 (ADR-0009 / プラットフォーム方針)。未指定なら shared の
   * `defaultAnalyzers`。採点者/研究者の外部アナライザを CLI が読み込んで差し込むための口。
   * advisory のまま — valid / exit code には一切影響しない (直交性維持)。
   */
  analyzers?: readonly Analyzer[];
  /**
   * 分析器 1 つあたりの期限 (ms, #301)。未指定なら shared の `ANALYZER_TIMEOUT_MS` (10 秒)。
   * CLI オプションには出さない — テストが期限切れの経路を実時間 10 秒待たずに通すための継ぎ目。
   */
  analysisTimeoutMs?: number;
  /**
   * ZIP 全体のスクリーンショット検証サマリ (#147)。呼び出し側 (cli.ts) が ZIP から
   * 一度だけ計算して全 proof に渡す (スクショはセッション単位で proof 横断のため)。
   * tampered > 0 は verify (web) の error 軸と同じく valid を落とす。未指定 = 未検査。
   */
  screenshotSummary?: ScreenshotVerificationSummary;
  /**
   * ZIP の画像ごとの判定 (#722)。proof ごとの帰属 (この proof のチェーンが記録した画像か) は shared の
   * `summarizeMonitoringEvidence` が決める。未指定 = 検査できない (JSON 単体の入力)。
   */
  monitoringScreenshots?: MonitoringScreenshotInput;
  /**
   * 署名 cp / セッション開始トークンの公開鍵レジストリ。未指定なら shared の既定 registry
   * (本番運用はこちら)。テスト鍵を注入して web↔CLI パリティを比較するための口 (#216)。
   */
  signedCheckpointKeyRegistry?: readonly CheckpointPublicKey[];
  /**
   * staging の鍵で署名された token / 署名 cp を時刻証拠に数えるか (#321。`--allow-staging-keys`)。
   * 既定 false は production と development の鍵だけを数える。信頼する環境の決め方は shared の
   * `trustedCheckpointKeyEnvironments` (verify の staging ビルドと同じ関数)。
   */
  allowStagingKeys?: boolean;
  /** beta の鍵で署名された token / 署名 cp を時刻証拠に数えるか (#845。`--allow-beta-keys`)。`allowStagingKeys` とは独立 */
  allowBetaKeys?: boolean;
  /**
   * 出題者鍵の registry (問題束縛用)。未指定なら shared の `EXAM_AUTHORITY_KEYS` (本番運用)。
   * テスト鍵を注入するための口で、**CLI のフラグには出さない**。任意の鍵を信頼させる口を本番の CLI に作らない。
   */
  examAuthorityKeyRegistry?: readonly ExamAuthorityKey[];
  /**
   * 仕様別の入口に渡す評価時刻 (ISO 8601)。未指定なら実行時の時刻。いまの規則は評価時刻を判定に使わず、
   * 結果に写すだけ (system-spec §6.5)。テストが固定するための口で、CLI のフラグには出さない。
   */
  evaluationTime?: string;
}

/**
 * オブジェクトを再帰的に凍結する (#238 c3)。
 *
 * 用途は `FullVerificationResult` の凍結ひとつ。**event 数に比例するデータには使わないこと**
 * (proof 本体は分析層が読む必要があり、コピーも凍結もコストが event 数に比例する)。
 * ES module は strict mode なので、凍結後の代入は黙って無視されるのではなく TypeError で throw する。
 * 分析器が throw しても orchestrator がその分析器を `failed` として記録して続ける契約 (shared の
 * `Analyzer` の JSDoc, #301) なので、行儀の悪い分析器 1 つが他の分析器を巻き添えにすることはない。
 */
function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.getOwnPropertyNames(value)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

/** 問題パッケージが新形式の識別子 (`kind` / `specVersion`) を名乗るか (shared の proof の識別と同じ分け方) */
export function declaresNewFormat(json: unknown): boolean {
  return typeof json === 'object' && json !== null && ('kind' in json || 'specVersion' in json);
}

/**
 * 検証に渡す信頼。公式の registry と時刻証拠に数える環境の範囲は `@typedcode/verifier` の `officialTrustSnapshot` が決める
 * (鍵の一覧は絞らず、staging の鍵は `--allow-staging-keys`、beta の鍵は `--allow-beta-keys` のときだけ数える。#987 / #845)。
 * テスト鍵の注入口 (CLI のフラグには出さない) が渡されたら、その一覧で置き換える。
 */
function trustInput(options: VerifyProofOptions): TrustSnapshot {
  const official = officialTrustSnapshot({
    allowStagingKeys: options.allowStagingKeys === true,
    allowBetaKeys: options.allowBetaKeys === true,
    label: 'verify-cli',
  });
  return {
    ...official,
    checkpointKeys: options.signedCheckpointKeyRegistry ?? official.checkpointKeys,
    examAuthorityKeys: options.examAuthorityKeyRegistry ?? official.examAuthorityKeys,
  };
}

/**
 * `@typedcode/verifier` に渡す options (proof 1 件の `verifyProofWithDetail` と、提出物の `verifySubmissionWithDetail` で同じ値)。
 *
 * すべての proof を verifier に渡す (中身は shared の仕様別の入口 `verifyProofBySpec`。#995 / #1123)。版・仕様の識別と検証器の
 * 選択、問題パッケージの束縛の検証は入口が行う。#218: package が渡されたら**必ず**束縛の結果を出す。exam ブロックの無い proof に
 * 渡したときも黙って無視しない (`projectSpecResult` が失敗にする)。
 * verifier の mode は `full` / `fast` だけ。`audit` は shared の中でも `full` と同じ (PoSW を飛ばすのは `fast` だけ) なので
 * `full` で渡す。出力の mode は CLI の値のまま
 */
export function verifierOptions(options: VerifyProofOptions): VerifyOptions {
  return {
    mode: options.mode === 'fast' ? 'fast' : 'full',
    trust: trustInput(options),
    policy: {
      requireAnchorDensity: options.requireAnchorDensity,
      requireRootAnchor: options.requireRootAnchor,
      requireSignedCheckpoints: options.requireSignedCheckpoints,
      requireTerminalAnchor: options.requireTerminalAnchor,
    },
    evaluationTime: options.evaluationTime ?? new Date().toISOString(),
    examPackage: options.examPackage,
    submissionTimeMs: options.submittedAtMs,
  };
}

/** proof 1 件の検証の表示 (空行と進捗)。`total` はその proof のイベントの数 (配列でなければ 0) */
export function startProofProgress(total: number): ProgressBar {
  console.log('');
  return new ProgressBar(total, 'Verifying');
}

/** verifier の proof 1 件の結果 (`legacy-view` の内訳) と、その表示の進捗・開始時刻 */
export interface VerifiedProofDetail {
  detail: Pick<ProofWithDetail, 'spec' | 'events'>;
  progressBar: ProgressBar;
  /** 検証を始めた時刻 (`performance.now()`)。`duration` の起点 */
  startTime: number;
}

export async function verifyProof(proof: ProofFile, options: VerifyProofOptions = {}): Promise<CLIVerificationResult> {
  const startTime = performance.now();
  const rawEvents: unknown = proof.proof?.events;
  const progressBar = startProofProgress(Array.isArray(rawEvents) ? rawEvents.length : 0);

  const onProgress: VerificationProgressCallback = (current) => {
    progressBar.update(current);
  };

  const detail = await verifyProofWithDetail(proof, { ...verifierOptions(options), onProgress });
  return interpretVerifiedProof(proof, { detail, progressBar, startTime }, options);
}

/**
 * verifier が検証した proof 1 件の結果を、CLI の結論 (受理の要件・スクリーンショット・分析・三層保証) へ写す。
 * proof 1 件の `verifyProof` と、提出物の 1 件ずつ (`verifyInput.ts`) が同じこれを通る。
 */
export async function interpretVerifiedProof(
  proof: ProofFile,
  { detail, progressBar, startTime }: VerifiedProofDetail,
  options: VerifyProofOptions = {}
): Promise<CLIVerificationResult> {
  const mode: VerificationMode = options.mode ?? 'full';
  const { spec: specResult, events } = detail;
  const evaluated = specResult.support.status === 'supported';
  // 検査していない入力で進捗を 100% にしない
  if (evaluated) progressBar.complete();
  else console.log();

  // events は verifier が選ぶ (`readableEvents`): 仕様の検証器に渡せた入力は入口が events の構造を確かめているのでそのまま、
  // 渡せなかった入力 (対応していない版など) は統計・分析が読める形のときだけ使う (読めない形なら空。結論は不合格のまま変わらない)
  const eventCount = events.length;

  const { result, exam, spec, support, languageHistory, postHocUnchecked } = projectSpecResult({
    proof,
    events,
    spec: specResult,
    examPackage: options.examPackage,
  });

  // #238 (c3): 検証結果を凍結してから分析層へ渡す。`AnalysisInput.verification` は
  // このオブジェクトそのものなので、凍結しないと外部 analyzer が `valid` 等を書き換えられる。
  // 小さなサマリ (signedCheckpoints.details は署名 cp 数ぶんで event 数には比例しない) なので
  // 深く凍結してよい。以降このオブジェクトは誰も書き換えない。
  deepFreeze(result);

  // Calculate statistics
  const pasteEvents = events.filter((e) => e.inputType === 'insertFromPaste').length;
  const dropEvents = events.filter((e) => e.inputType === 'insertFromDrop').length;

  // package が渡されたとき、束縛失敗は全体を fail にする (proof 自己整合とは別軸の真正性)。
  const examValid = exam?.binding ? exam.binding.valid : true;

  // #147: スクショ改ざんは verify (web) の error 軸 (TrustCalculator/integrity failed) と同じく
  // 全体 fail = exit 1 に合流させる。欠損/chainOnly は warning (web と同じ) で exit 非干渉。
  const screenshotsValid = (options.screenshotSummary?.tampered ?? 0) === 0;

  // proof 由来の自己申告値。生値のままだと Language: 行から改行や ANSI を stdout へ
  // 流し込める (#248 / #266)。allowlist に落として渡す。
  const language = normalizeProofLanguage(proof.language);
  const processSummary = summarizeProcess(events);
  const recordedOperations = summarizeRecordedOperations({
    verification: specResult,
    chainValid: result.chainValid,
    events,
    content: proof.content,
  });
  const checkpointReceipts = summarizeCheckpointReceipts({
    verification: specResult,
    chainValid: result.chainValid,
    checkpoints: proof.checkpoints ?? [],
    eventCount: events.length,
  });
  const coverageIntervals = summarizeCoverageIntervals({
    verification: specResult,
    chainValid: result.chainValid,
    checkpoints: proof.checkpoints ?? [],
    events,
  });
  const poswCheck = summarizePoswCheck(specResult);

  // 判定に効く値 (exit code を決める valid、および三層保証の integrity / authenticity の入力) は
  // **ここまでですべて確定している**。分析層より後に読むのは `analysis` だけ、という並びを保つこと。
  // #238 (c3): 以前は runAnalysis がここより前に走っており、`AnalysisInput.verification` 経由で
  // 外部 analyzer が `result.valid` を書き換えると改ざん proof が exit 0 になった。
  // ADR-0009 / ADR-0023 の「advisory は判定に漏れない」を、凍結 (上) と順序 (ここ) の二重で担保する。
  // 監視証拠の要件 (#722 / ADR-0061): 立てたときだけ、整合性が通った proof のチェーンから要約を作り、違反を受理ポリシーに
  // 合流させる。判定は shared (`evaluateMonitoringPolicy`)。整合性が落ちた proof では評価しない (ADR-0043 決定 3)。
  const monitoringRequirements = {
    requireScreenshots: options.requireScreenshots,
    requireScreenShare: options.requireScreenShare,
  };
  const monitoring =
    hasMonitoringPolicy(monitoringRequirements) && result.integrityValid && result.policy.evaluated
      ? summarizeMonitoringEvidence({ events, screenshots: options.monitoringScreenshots })
      : undefined;
  // SEB の要件 (#1053 / ADR-0064): 監視証拠と同じく立てたときだけ。照合と判定は shared (`sebEvidence.ts`)。問題束縛に落ちた proof は
  // 受理ポリシーを評価しないので違反は足さないが、照合できなかった理由は `seb` に残る
  const sebRequirements = { requireSeb: options.requireSeb };
  const seb = hasSebPolicy(sebRequirements)
    ? summarizeSebEvidence({
        verification: specResult,
        integrityValid: result.integrityValid,
        examPackageProvided: options.examPackage !== undefined,
        events,
      })
    : null;
  const sebRecords = collectSebRecords({
    verification: specResult,
    integrityValid: result.integrityValid,
    events,
  });
  // 入力条件 (#1324 / ADR-1017): 問題パッケージと照合できれば、要件を立てなくても参考として出す。合否に入れるのは立てたときだけ
  const inputRequirements = { requireInputConditions: options.requireInputConditions };
  const inputEvidence = summarizeInputConditions({
    verification: specResult,
    integrityValid: result.integrityValid,
    examPackageProvided: options.examPackage !== undefined,
    events,
  });
  const showsInputConditions = inputEvidence?.status === 'evaluated' || hasInputConditionsPolicy(inputRequirements);
  const policy = applyInputConditionsPolicy(
    applySebPolicy(applyMonitoringPolicy(result.policy, monitoring, monitoringRequirements), seb, sebRequirements),
    inputEvidence,
    inputRequirements
  );
  const addedViolations = policy.violations.slice(result.policy.violations.length);
  // ここで足した違反だけで落ちたときは、その理由を Error 行に出す (チェーンの成功の文言を出さない)
  const errorMessage = result.valid && addedViolations.length > 0 ? addedViolations[0]!.message : result.errorMessage;

  const valid = result.valid && examValid && screenshotsValid && addedViolations.length === 0;

  // 分析層 (ADR-0009): 検証と直交する post-hoc 分析。既定の分析器は方向性を示す
  // プレースホルダのみ。advisory であって判定ではない (検証の valid とは別軸)。
  // options.analyzers が渡れば (採点者/研究者の外部アナライザ) それを使う。未指定なら shared 既定。
  // 分析器ごとに期限があり (#301)、throw・期限切れ・不正な出力は analyzerStatus に残って先へ進む。
  // 解決しない Promise を返す分析器でも、検証結果の出力と exit code はここで止まらない。
  // 検査していない入力の events は読める形とは限らないので、上で選んだものに差し替えて渡す。
  const analyzedProof: ProofFile = evaluated ? proof : { ...proof, proof: { ...proof.proof, events } };
  const analysis = await runAnalysis({ proof: analyzedProof, verification: result }, options.analyzers, {
    timeoutMs: options.analysisTimeoutMs,
  });

  const duration = (performance.now() - startTime) / 1000;

  // 三層保証語彙 (ADR-0020): 実証拠のみから導出 (自己申告 mode は使わない)。
  // analysis は `process` 層 (notableSignals / reviewPriority) にしか流れない (shared/assurance.ts)。
  const derivedAssurance = deriveAssurance({
    // #995: 対応していない版・仕様と構造不正は検査していない。下の false を改ざんと読ませない。
    evaluated,
    metadataValid: result.metadataValid,
    chainValid: result.chainValid,
    exam: exam
      ? {
          // #218: present を固定値にしない。exam ブロックの無い proof への package 提供は
          // 「gate の誤用」であって改ざんではないので、integrity を failed に落とさせない
          // (deriveAssurance は present === true のときだけ束縛失敗を integrity に流す)。
          present: exam.present,
          packageProvided: exam.packageProvided,
          bindingValid: exam.binding?.valid,
          withoutProctorCode: exam.present && exam.withoutProctorCode,
        }
      : undefined,
    rootAnchored: result.rootAnchored ?? false,
    signedCheckpoints: result.signedCheckpoints
      ? {
          anchored: result.signedCheckpoints.anchored,
          valid: result.signedCheckpoints.valid,
          sparse: result.signedCheckpoints.density?.sparse,
          postHocSuspected: result.signedCheckpoints.temporal?.postHocSuspected,
          // #295: 最後の署名 cp が最終イベントまで届いていなければ anchored を名乗らない。
          terminal: result.signedCheckpoints.coverage.terminalAnchored,
        }
      : undefined,
    // #295: token と署名 cp の sessionId が食い違えば、その cp を時刻証拠に数えない。
    sessionTokenMismatch: result.sessionTokenMismatch ?? false,
    isPureTyping: result.isPureTyping,
    // ok の分析器が 1 つも無ければ undefined (= 分析未実行) になり、Authorship に `review 0%` を出さない (#301)。
    analysis: summarizeAnalysisForAssurance(analysis),
    // #147: ZIP 入力で検査したときのみ渡す (undefined = 未検査は integrity に影響しない)。
    screenshotsTampered: options.screenshotSummary?.tampered,
    // #214: fast モードは PoSW を再計算していないので integrity を proven に上げない。
    poswSkipped: result.poswSkipped ?? false,
  });
  // typing-proof@2 の post-hoc (#320) は、shared の `detail.signedCheckpoints.temporal` を `specResult.ts` が写し、上の
  // `postHocSuspected` が legacy と同じく時刻アンカー層を決める (#939)。`temporal` が無い結果 (照合していない) だけは、
  // 「事後の一括署名ではない」と読ませないよう `anchored` に上げず `partial` に抑える (安全網。legacy より甘くしない)。
  const temporalCapped = postHocUnchecked && derivedAssurance.temporal === 'anchored';
  const assurance: AssuranceResult = temporalCapped ? { ...derivedAssurance, temporal: 'partial' } : derivedAssurance;

  return {
    valid,
    integrityValid: result.integrityValid,
    metadataValid: result.metadataValid,
    rootValid: result.rootValid,
    finalHashValid: result.finalHashValid,
    contentValid: result.contentValid,
    checkpointValid: result.checkpointValid,
    sessionTokenMismatch: result.sessionTokenMismatch,
    chainValid: result.chainValid,
    isPureTyping: result.isPureTyping,
    eventCount,
    duration,
    pasteEvents,
    dropEvents,
    errorAt: result.errorAt,
    errorMessage,
    language,
    mode,
    poswSkipped: result.poswSkipped ?? false,
    signedCheckpoints: result.signedCheckpoints,
    rootAnchored: result.rootAnchored ?? false,
    rootAnchorFailure: result.rootAnchorFailure,
    rootAnchorUntrustedKey: result.rootAnchorUntrustedKey,
    policy,
    ...(monitoring ? { monitoring } : {}),
    ...(seb ? { seb } : {}),
    ...(sebRecords ? { sebRecords } : {}),
    ...(inputEvidence && showsInputConditions ? { inputConditions: inputEvidence } : {}),
    analysis,
    assurance,
    processSummary,
    ...(recordedOperations ? { recordedOperations } : {}),
    ...(checkpointReceipts ? { checkpointReceipts } : {}),
    ...(coverageIntervals ? { coverageIntervals } : {}),
    ...(poswCheck ? { poswCheck } : {}),
    exam,
    support,
    screenshots: options.screenshotSummary,
    spec,
    languageHistory,
    ...(temporalCapped ? { temporalCapped } : {}),
  };
}
