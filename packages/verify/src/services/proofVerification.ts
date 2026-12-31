/**
 * proofVerification - verify (web) の検証実行 (Web Worker から呼ばれる純ロジック)
 *
 * **検証そのものは `@typedcode/verifier` (`legacy-view` の `verifyProofWithDetail`。中身は shared の仕様別の入口
 * `verifyProofBySpec`) に全面委譲する** (#211 / #995 / #1123)。ここは「shared の結果を UI 型 (VerificationResultData) に
 * 写す」だけのアダプタで、判定ロジックを書かない (verify/AGENTS.md の不変条件: shared の検証ロジックを再実装しない)。
 *
 * 過去にここでレイヤを再合成していたため、
 * - `sessionStartToken` ↔ 署名 cp の sessionId 突合 (spec §6.3) が web だけ欠落
 * - `chainValid` に署名 cp の失敗を畳み込み、整合性チップが誤って FAILED になる (ADR-0020 違反)
 * という乖離が生まれていた。web↔CLI パリティは `__tests__/webCliParity.test.ts` が固定する (#216)。
 */

import {
  CHECKPOINT_PUBLIC_KEYS,
  deriveAssurance,
  findCheckpointPublicKey,
  runAnalysis,
  summarizeAnalysisForAssurance,
  summarizeCheckpointReceipts,
  summarizeCoverageIntervals,
  summarizePoswCheck,
  summarizeRecordedOperations,
  summarizeInputConditions,
  summarizeSebEvidence,
  collectSebRecords,
} from '@typedcode/shared';
import type {
  AnalysisReport,
  Analyzer,
  AssuranceInput,
  AssuranceResult,
  CheckpointData,
  CheckpointPublicKey,
  ExamAuthorityKey,
  ExamPackageManifest,
  ProofFile as SharedProofFile,
  SignedCheckpointsVerificationResult,
  StoredEvent,
} from '@typedcode/shared';
import { officialTrustSnapshot, type TrustSnapshot, type VerifyOptions } from '@typedcode/verifier';
import { verifyProofWithDetail, type ProofWithDetail } from '@typedcode/verifier/legacy-view';
import type {
  AnchorEnvelopeIssue,
  AnchorKeyInfo,
  AnchorPoint,
  PoswMode,
  ProofFile,
  SignedCheckpointReport,
  VerificationMode,
  VerificationResultData,
} from '../types.js';
import { BUILD_TRUSTS_BETA_KEYS, BUILD_TRUSTS_STAGING_KEYS } from './checkpointKeyTrust.js';
import { projectSpecResult } from './specResult.js';

export interface RunProofVerificationOptions {
  mode?: VerificationMode;
  /** 試験モード (ADR-0006): 問題パッケージ `.tcexam`。検証せずに入口へ渡し、束縛は入口が検証する (#995)。 */
  manifest?: ExamPackageManifest;
  /**
   * 試験モード: 問題パッケージ `exam-package@N` (JSON.parse した値。形は読み込み側が確かめ済み。#941)。`manifest` とは同時に渡さない。
   * proof の仕様に合わない形式 (legacy の proof に `exam-package@2`、typing-proof@2 の proof に従来の `.tcexam` など) は束縛の失敗になる。
   */
  sealedExamPackage?: unknown;
  /** チェーン検証の進捗 (current, total)。shared の `VerificationProgressCallback` と同形。 */
  onChainProgress?: (current: number, total: number) => void;
  /** 公開鍵レジストリ (テストから注入)。未指定なら shared の既定 registry。 */
  signedCheckpointKeyRegistry?: readonly CheckpointPublicKey[];
  /**
   * staging の鍵で署名された token / 署名 cp を時刻証拠に数えるか (#321)。未指定ならビルド時の値
   * (`BUILD_TRUSTS_STAGING_KEYS`。staging と PR プレビューのビルドだけ true)。テストから両方を確かめるための口。
   */
  trustStagingKeys?: boolean;
  /**
   * beta の鍵で署名された token / 署名 cp を時刻証拠に数えるか (#845)。未指定ならビルド時の値
   * (`BUILD_TRUSTS_BETA_KEYS`。beta のビルドだけ true)。
   */
  trustBetaKeys?: boolean;
  /** 出題者鍵レジストリ (テストから注入)。未指定なら shared の既定 registry (`EXAM_AUTHORITY_KEYS`) */
  examAuthorityRegistry?: readonly ExamAuthorityKey[];
  /**
   * 分析器 (テストから注入, #301)。未指定なら shared の `defaultAnalyzers`。Web は外部分析器を
   * 読み込まないので、失敗・期限切れの分析器を差して検証結果が返ることを確かめるための継ぎ目。
   */
  analyzers?: readonly Analyzer[];
  /** 分析器 1 つあたりの期限 (ms, テストから注入)。未指定なら shared の `ANALYZER_TIMEOUT_MS`。 */
  analysisTimeoutMs?: number;
  /**
   * 仕様別の入口に渡す評価時刻 (ISO 8601)。未指定なら実行時の時刻。いまの規則は評価時刻を判定に使わず結果に写すだけ
   * (system-spec §6.5) なので、結論は時刻に依存しない。テストが固定するための口で、UI からは渡さない。
   */
  evaluationTime?: string;
}

/**
 * 新形式の識別子 (`kind` / `specVersion`) を名乗る入力か (shared の識別と同じ分け方)。
 * proof だけでなく問題パッケージにも使う (`exam-package@N` か従来の `.tcexam` かを中身で分ける。verify-cli の `declaresNewFormat` と同じ。#941)。
 */
export function declaresNewFormat(proof: unknown): boolean {
  return typeof proof === 'object' && proof !== null && ('kind' in proof || 'specVersion' in proof);
}

function poswModeFor(mode: VerificationMode): PoswMode {
  switch (mode) {
    case 'fast':
      return 'skipped';
    case 'audit':
      // Phase 2 ではプレースホルダ (現状 full と同じ挙動)
      return 'full';
    default:
      return 'full';
  }
}

/**
 * PoSW統計を計算 (表示専用。判定には使わない)
 */
function calculatePoSWStats(events: StoredEvent[]): VerificationResultData['poswStats'] {
  const eventsWithPoSW = events.filter((event) => 'posw' in event && event.posw && typeof event.posw === 'object');

  if (eventsWithPoSW.length === 0) {
    return undefined;
  }

  let totalComputeTime = 0;

  for (const event of eventsWithPoSW) {
    const posw = event.posw as { computeTimeMs: number };
    totalComputeTime += posw.computeTimeMs;
  }

  const avgTimeMs = eventsWithPoSW.length > 0 ? totalComputeTime / eventsWithPoSW.length : 0;

  return {
    count: eventsWithPoSW.length,
    avgTimeMs,
    totalTimeMs: totalComputeTime,
  };
}

/** signed checkpoint 検証が省略された場合の空結果 (型を埋めるためのみ)。 */
const EMPTY_SIGNED_CHECKPOINTS: SignedCheckpointsVerificationResult = {
  valid: false,
  anchored: false,
  details: [],
  // anchored=false なので末尾の件数は表示にも保証にも使われない (イベント列を持たないので 0 で埋める)。
  coverage: {
    signedCount: 0,
    lastSignedEventIndex: null,
    coverageRatio: 0,
    unsignedTailEvents: 0,
    terminalAnchored: false,
  },
  temporal: null,
  density: null,
};

/**
 * 検証を実行し UI 型の結果を返す。
 *
 * 手順は verify-cli (`packages/verify-cli/src/verify.ts`) と同じ: すべての proof を `@typedcode/verifier` の
 * `verifyProofWithDetail` に渡し (版・仕様の識別と検証器の選択、問題パッケージの束縛の検証は shared の入口が行う。#995)、
 * 結果を写して `runAnalysis` (advisory) に渡す。
 */
export async function runProofVerification(
  proof: ProofFile,
  options: RunProofVerificationOptions = {}
): Promise<VerificationResultData> {
  return verifyToResultData(proof, options, (verifyOptions) => verifyProofWithDetail(proof, verifyOptions));
}

/**
 * verifier を呼んで、結果を UI 型に写す。proof 1 件の検証 (`runProofVerification`) と、提出物の proof 1 件の検証
 * (Worker の `verifySubmissionFileWithDetail`。#1264) が同じこれを通る。
 *
 * 進捗は、連結の検査を**通った**イベント 1 件ごとに来る。shared が止まった位置 (`errorAt`) を返すのは legacy だけなので、
 * 数えた件数から `chainBrokenAt` を出す (判定ではなく位置だけ。#1441)。
 */
export async function verifyToResultData(
  proof: ProofFile,
  options: RunProofVerificationOptions,
  verify: (verifyOptions: VerifyOptions) => Promise<Pick<ProofWithDetail, 'spec' | 'events'>>
): Promise<VerificationResultData> {
  let passedEvents = 0;
  const detail = await verify(
    verifierOptions({
      ...options,
      onChainProgress: (current, total) => {
        passedEvents = current;
        options.onChainProgress?.(current, total);
      },
    })
  );
  return resultDataOf(proof, detail, options, passedEvents);
}

/** verifier に渡す検証の options (`verifyProofWithDetail` と、提出物の proof 1 件の `verifySubmissionFileWithDetail` に共通) */
function verifierOptions(options: RunProofVerificationOptions): VerifyOptions {
  const mode: VerificationMode = options.mode ?? 'full';
  return {
    // verifier の mode は `full` / `fast` だけ (`audit` は shared の中でも `full` と同じ)。表示の `verificationMode` は Web の値のまま
    mode: mode === 'fast' ? 'fast' : 'full',
    trust: trustInput(options),
    evaluationTime: options.evaluationTime ?? new Date().toISOString(),
    // #218: package が渡されたら**必ず**束縛の結果を出す。exam ブロックの無い proof に渡したときも黙って無視しない
    // (`projectSpecResult` が失敗にする)。
    examPackage: options.sealedExamPackage ?? options.manifest,
    onProgress: options.onChainProgress,
  };
}

/** 連結の検査が止まったイベントの番号。全部のイベントを通ってから落ちた検査 (言語の記録など) には、止まった位置が無い */
function chainBrokenAt(
  result: { chainFailure?: string; errorAt?: number },
  passedEvents: number,
  totalEvents: number
): number | undefined {
  if (result.chainFailure === undefined) return undefined;
  if (result.errorAt !== undefined) return result.errorAt;
  return passedEvents < totalEvents ? passedEvents : undefined;
}

/** verifier の結果 (shared の結果と表示用の events) を UI 型の結果に写す */
async function resultDataOf(
  proof: ProofFile,
  detail: Pick<ProofWithDetail, 'spec' | 'events'>,
  options: RunProofVerificationOptions,
  passedEvents: number
): Promise<VerificationResultData> {
  const mode: VerificationMode = options.mode ?? 'full';
  const sharedProof = proof as unknown as SharedProofFile;
  const examPackage: unknown = options.sealedExamPackage ?? options.manifest;
  const { spec: specResult, events } = detail;
  // events は verifier が選ぶ (`readableEvents`)。仕様の検証器に渡せた入力は、入口が events の構造を確かめている
  const evaluated = specResult.support.status === 'supported';
  const totalEvents = events.length;
  const {
    result,
    exam: examResult,
    spec,
    support,
    languageHistory,
    postHocUnchecked,
  } = projectSpecResult({ proof, events, spec: specResult, examPackage });

  // typing-proof@2 で増えた記録 (#1145)。verify-cli と同じ関数・同じ引数で、表示側は数え直さない
  const recordedOperations = summarizeRecordedOperations({
    verification: specResult,
    chainValid: result.chainValid,
    events,
    content: proof.content,
  });
  // 署名 cp を受け取った記録から読める時刻の範囲 (#1147)。上と同じく、verify-cli と同じ関数・同じ引数
  const checkpointReceipts = summarizeCheckpointReceipts({
    verification: specResult,
    chainValid: result.chainValid,
    checkpoints: proof.checkpoints ?? [],
    eventCount: totalEvents,
  });
  // SEB の記録と問題パッケージの Config Key の照合 (#1053)。verify-cli の `--require-seb` と同じ関数。Web は表示だけで、合否に入れない
  const sebEvidence = summarizeSebEvidence({
    verification: specResult,
    integrityValid: result.integrityValid,
    examPackageProvided: examPackage !== undefined,
    events,
  });
  // 授業の配布物は検証の後に渡されるので、照合の材料だけを結果に載せる (#1639)
  const sebRecords = collectSebRecords({
    verification: specResult,
    integrityValid: result.integrityValid,
    events,
  });
  // 問題パッケージの入力条件と記録の照合 (#1324)。verify-cli の `--require-input-conditions` と同じ関数。上と同じく表示だけ
  const inputConditions = summarizeInputConditions({
    verification: specResult,
    integrityValid: result.integrityValid,
    examPackageProvided: examPackage !== undefined,
    events,
  });
  // 分析の材料の量を、署名 cp で区切った区間ごとに数えたもの (#1019)。上と同じく、verify-cli と同じ関数・同じ引数
  const coverageIntervals = summarizeCoverageIntervals({
    verification: specResult,
    chainValid: result.chainValid,
    checkpoints: proof.checkpoints ?? [],
    events,
  });
  const poswCheck = summarizePoswCheck(specResult);

  const isKindSpec = spec !== null && spec !== 'legacy-typing-proof@1.2.0';

  const signedCheckpoints = result.signedCheckpoints ?? EMPTY_SIGNED_CHECKPOINTS;

  // 分析層 (ADR-0009): 検証と直交する post-hoc 分析。advisory であって判定ではない
  //    (valid には一切反映しない)。分析の失敗は検証結果を落とさない。分析器ごとの throw・期限切れ・
  //    不正な出力は runAnalysis が analyzerStatus に記録して resolve する (#301) ので、解決しない
  //    分析器があっても検証結果は期限後に返る。catch は orchestrator 自体の想定外の失敗への保険。
  let analysis: AnalysisReport | undefined;
  try {
    // 検査していない入力の events は読める形とは限らないので、上で選んだものに差し替えて渡す (verify-cli と同じ)
    const analyzedProof = evaluated ? sharedProof : { ...sharedProof, proof: { ...sharedProof.proof, events } };
    analysis = await runAnalysis({ proof: analyzedProof, verification: result }, options.analyzers, {
      timeoutMs: options.analysisTimeoutMs,
    });
  } catch {
    analysis = undefined;
  }

  return {
    valid: result.valid,
    integrityValid: result.integrityValid,
    metadataValid: result.metadataValid,
    rootValid: result.rootValid,
    rootAnchored: result.rootAnchored,
    rootAnchorFailure: result.rootAnchorFailure,
    rootAnchorUntrustedKey: result.rootAnchorUntrustedKey,
    sessionTokenMismatch: result.sessionTokenMismatch,
    support,
    chainValid: result.chainValid,
    finalHashValid: result.finalHashValid,
    contentValid: result.contentValid,
    checkpointValid: result.checkpointValid,
    isPureTyping: result.isPureTyping,
    message: result.errorMessage,
    errorAt: result.errorAt,
    chainBrokenAt: chainBrokenAt(result, passedEvents, totalEvents),
    totalEvents,
    poswStats: evaluated ? calculatePoSWStats(events) : undefined,
    verificationMode: mode,
    // PoSW の無い仕様 (typing-proof@2。ADR-0068) は fast でも計算を省いていないので、付けない
    poswMode: specResult.checks.posw.status === 'not-applicable' ? undefined : poswModeFor(mode),
    signedCheckpointValid: signedCheckpoints.anchored ? signedCheckpoints.valid : undefined,
    signedCheckpointAnchored: signedCheckpoints.anchored,
    signedCheckpointCoverage: signedCheckpoints.coverage,
    signedCheckpointTemporal: signedCheckpoints.temporal,
    signedCheckpointDensity: signedCheckpoints.density,
    signedCheckpointReason: signedCheckpoints.reason,
    signedCheckpointUntrustedKeys: signedCheckpoints.untrustedKeys,
    signedCheckpointReport: !evaluated
      ? undefined
      : isKindSpec
        ? buildSpecSignedCheckpointReport(
            proof.checkpoints ?? [],
            signedCheckpoints,
            options.signedCheckpointKeyRegistry
          )
        : buildSignedCheckpointReport(proof.checkpoints ?? [], signedCheckpoints, options.signedCheckpointKeyRegistry),
    analysis,
    exam: examResult,
    // 仕様のカードは新仕様 (`kind` を名乗る typing-proof@N) のときだけ出す (legacy の表示は変えない)
    ...(isKindSpec ? { spec, languageHistory } : {}),
    ...(postHocUnchecked ? { postHocUnchecked } : {}),
    ...(recordedOperations ? { recordedOperations } : {}),
    ...(checkpointReceipts ? { checkpointReceipts } : {}),
    ...(coverageIntervals ? { coverageIntervals } : {}),
    ...(sebEvidence ? { sebEvidence } : {}),
    ...(sebRecords ? { sebRecords } : {}),
    ...(inputConditions ? { inputConditions } : {}),
    ...(poswCheck ? { poswCheck } : {}),
  };
}

/**
 * 新仕様 (typing-proof@N) の署名 cp のカード用の詳細。個別の cp の結果 (`details`) は shared が返さず、署名 cp の検査は
 * 全体で 1 つ (`pass` なら全部通った) なので、`validCount` は検査が通ったときだけ署名数にする (通らなければ 0)。
 * 信頼しない環境の鍵 (`untrustedKeys`) は、検査を全部通ったうえで数えなかったものなので、legacy と同じく署名数にする (#987)。
 */
function buildSpecSignedCheckpointReport(
  checkpoints: readonly CheckpointData[],
  result: SignedCheckpointsVerificationResult,
  registry: readonly CheckpointPublicKey[] | undefined
): SignedCheckpointReport {
  const report = buildSignedCheckpointReport(checkpoints, result, registry);
  const allPassed = (result.anchored && result.valid) || (result.untrustedKeys?.length ?? 0) > 0;
  return { ...report, validCount: allPassed ? report.signedCount : 0 };
}

/**
 * 検証に渡す信頼。公式の registry と、このビルドが時刻証拠に数える環境の範囲は `@typedcode/verifier` の
 * `officialTrustSnapshot` が決める (鍵の一覧は絞らない。staging の鍵は staging のビルド、beta の鍵は beta のビルドだけ数える。
 * verify-cli の `trustInput` と同じ。#987)。テスト鍵の注入口 (UI・URL・環境変数には出さない) が渡されたら、その一覧で置き換える。
 */
function trustInput(options: RunProofVerificationOptions): TrustSnapshot {
  const official = officialTrustSnapshot({
    allowStagingKeys: options.trustStagingKeys ?? BUILD_TRUSTS_STAGING_KEYS,
    allowBetaKeys: options.trustBetaKeys ?? BUILD_TRUSTS_BETA_KEYS,
    label: 'verify',
  });
  return {
    ...official,
    checkpointKeys: options.signedCheckpointKeyRegistry ?? official.checkpointKeys,
    examAuthorityKeys: options.examAuthorityRegistry ?? official.examAuthorityKeys,
  };
}

/**
 * UI の総合判定。verify-cli の `valid` (= shared の valid × exam 束縛 × スクショ改竄)
 * と**同じ合成**にする。ここが CLI とずれると「Web で OK / CLI で NG」が起きる。
 */
export function isOverallValid(
  result: VerificationResultData,
  options: { screenshotsTampered?: number } = {}
): boolean {
  // package が渡されたときのみ束縛失敗を全体 fail にする (proof 自己整合とは別軸の真正性)。
  const examBindingFailed = !!result.exam?.packageProvided && result.exam.binding?.valid === false;
  return result.valid && !examBindingFailed && (options.screenshotsTampered ?? 0) === 0;
}

/**
 * 三層保証 (ADR-0020) の導出入力を検証結果から組み立てる。
 *
 * verify-cli (`packages/verify-cli/src/verify.ts`) の同じ写像と**一致していること**が
 * web↔CLI パリティの要。導出そのものは shared の `deriveAssurance` に委譲する。
 */
export function buildAssuranceInput(
  result: VerificationResultData,
  options: { screenshotsTampered?: number } = {}
): AssuranceInput {
  return {
    // #995: 対応していない版・仕様と構造不正は検査していない。下の false を改ざんと読ませない (CLI の `evaluated` と同じ)。
    evaluated: result.support.status === 'supported',
    metadataValid: result.metadataValid,
    chainValid: result.chainValid,
    screenshotsTampered: options.screenshotsTampered,
    exam: result.exam
      ? {
          // #218: present を固定値にしない (CLI 側 verify.ts と同じ理由 — gate の誤用を
          // 改ざん扱いにしない)。
          present: result.exam.present,
          packageProvided: result.exam.packageProvided,
          bindingValid: result.exam.binding?.valid,
          withoutProctorCode: result.exam.withoutProctorCode,
        }
      : undefined,
    rootAnchored: result.rootAnchored ?? false,
    signedCheckpoints:
      result.signedCheckpointAnchored !== undefined
        ? {
            anchored: result.signedCheckpointAnchored,
            valid: result.signedCheckpointValid,
            sparse: result.signedCheckpointDensity?.sparse,
            postHocSuspected: result.signedCheckpointTemporal?.postHocSuspected,
            // #295: CLI 側 verify.ts と同じ写像。coverage が無ければ最終署名は確かめられないので false。
            terminal: result.signedCheckpointCoverage?.terminalAnchored ?? false,
          }
        : undefined,
    // #295: token と署名 cp の sessionId が食い違えば、その cp を時刻証拠に数えない (CLI と同じ)。
    sessionTokenMismatch: result.sessionTokenMismatch ?? false,
    isPureTyping: result.isPureTyping,
    analysis: result.analysis ? summarizeAnalysisForAssurance(result.analysis) : undefined,
    // #214: fast モードは PoSW を再計算していないので integrity を proven に上げない。
    // CLI は shared の `poswSkipped` を直接渡す — こちらの `poswMode` はその写像 (`poswModeFor`。PoSW の無い仕様は undefined)。
    poswSkipped: result.poswMode === 'skipped',
  };
}

/**
 * 三層保証を導出する (`deriveAssurance(buildAssuranceInput(...))` + 新仕様の時刻層の安全網)。
 *
 * 新仕様 (typing-proof@N) の post-hoc (#320) は、shared が返す照合 (`temporal`) を `specResult.ts` が写し、
 * `buildAssuranceInput` の `postHocSuspected` が legacy と同じく時刻アンカー層を決める (#939)。署名 cp が検査を通ったのに
 * 照合が無い結果 (`postHocUnchecked`) だけは、「事後の一括署名ではない」と読ませないよう `anchored` に上げず `partial` で
 * 止める (verify-cli の `temporalCapped` と同じ。legacy より甘くしない)。表示側 (TabController) はこちらを呼ぶ。
 */
export function deriveAssuranceForResult(
  result: VerificationResultData,
  options: { screenshotsTampered?: number } = {}
): AssuranceResult {
  const derived = deriveAssurance(buildAssuranceInput(result, options));
  return result.postHocUnchecked && derived.temporal === 'anchored' ? { ...derived, temporal: 'partial' } : derived;
}

/**
 * Signed checkpoint カードの「展開時の根拠」表示に渡す詳細情報を組み立てる。
 *
 * 含める情報:
 * - 検証の母集団: proof 内の checkpoint 総数 / 署名済み数 / valid 数
 * - 範囲: 最初の anchor (cp #0) と最後の anchor の (checkpointIndex, eventIndex,
 *   serverTimestamp, clientTimestamp)。Coverage 行の補強として使える。
 * - 鍵レジストリ整合: 各 envelope の keyId を一意化して registry を引き、
 *   description / status / validFrom 等を返す (鍵 rotation や revoke の根拠)。
 * - 失敗 / 警告 envelope の特定: verifySignedCheckpoints の details から
 *   valid=false や warning 付きのものを抜き出す。エラー位置の根拠になる。
 */
export function buildSignedCheckpointReport(
  checkpoints: readonly CheckpointData[],
  result: SignedCheckpointsVerificationResult,
  registry: readonly CheckpointPublicKey[] | undefined = CHECKPOINT_PUBLIC_KEYS
): SignedCheckpointReport {
  const signed = checkpoints.filter((cp) => cp.signature);
  const detailByEvent = new Map(result.details.map((d) => [d.eventIndex, d]));

  const firstEnvelope = signed[0]?.signature;
  const lastEnvelope = signed[signed.length - 1]?.signature;

  const toAnchor = (
    env:
      | { payload: { checkpointIndex: number; eventIndex: number; serverTimestamp: string; clientTimestamp: string } }
      | undefined
  ): AnchorPoint | undefined =>
    env
      ? {
          checkpointIndex: env.payload.checkpointIndex,
          eventIndex: env.payload.eventIndex,
          serverTimestamp: env.payload.serverTimestamp,
          clientTimestamp: env.payload.clientTimestamp,
        }
      : undefined;

  // 一意な keyId を抽出 (順序保持)
  const uniqueKeyIds: string[] = [];
  const seenKeyIds = new Set<string>();
  for (const cp of signed) {
    const kid = cp.signature?.keyId;
    if (!kid || seenKeyIds.has(kid)) continue;
    seenKeyIds.add(kid);
    uniqueKeyIds.push(kid);
  }

  const keys: AnchorKeyInfo[] = uniqueKeyIds.map((keyId) => {
    const entry = findCheckpointPublicKey(keyId, registry);
    if (!entry) {
      return { keyId, status: 'unknown' };
    }
    return {
      keyId,
      status: entry.status,
      algorithm: entry.algorithm,
      description: entry.description,
      validFrom: entry.validFrom,
      validUntil: entry.validUntil,
      revokedAt: entry.revokedAt,
    };
  });

  const failedEnvelopes: AnchorEnvelopeIssue[] = [];
  const warningEnvelopes: AnchorEnvelopeIssue[] = [];
  for (const cp of signed) {
    const payload = cp.signature?.payload;
    if (!payload) continue;
    const detail = detailByEvent.get(payload.eventIndex);
    if (detail && !detail.valid) {
      failedEnvelopes.push({
        checkpointIndex: payload.checkpointIndex,
        eventIndex: payload.eventIndex,
        reason: detail.reason ?? 'invalid',
      });
    }
    if (detail?.warning) {
      warningEnvelopes.push({
        checkpointIndex: payload.checkpointIndex,
        eventIndex: payload.eventIndex,
        reason: detail.warning,
      });
    }
  }

  const validCount = result.details.filter((d) => d.valid).length;

  return {
    totalCheckpoints: checkpoints.length,
    signedCount: signed.length,
    validCount,
    firstSeenAt: firstEnvelope?.payload.firstSeenAt,
    initialEventChainHash: firstEnvelope?.payload.initialEventChainHash,
    firstAnchor: toAnchor(firstEnvelope),
    lastAnchor: toAnchor(lastEnvelope),
    keys,
    failedEnvelopes,
    warningEnvelopes,
  };
}
