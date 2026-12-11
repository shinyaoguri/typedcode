/**
 * proofVerification - verify (web) の検証実行 (Web Worker から呼ばれる純ロジック)
 *
 * **検証そのものは shared の `verifyProofFile` に全面委譲する** (#211)。ここは
 * 「shared の結果を UI 型 (VerificationResultData) に写す」だけのアダプタで、判定ロジックを
 * 書かない (verify/AGENTS.md の不変条件: shared の検証ロジックを再実装しない)。
 *
 * 過去にここでレイヤを再合成していたため、
 * - `sessionStartToken` ↔ 署名 cp の sessionId 突合 (spec §6.3) が web だけ欠落
 * - `chainValid` に署名 cp の失敗を畳み込み、整合性チップが誤って FAILED になる (ADR-0020 違反)
 * という乖離が生まれていた。web↔CLI パリティは `__tests__/webCliParity.test.ts` が固定する (#216)。
 */

import {
  CHECKPOINT_PUBLIC_KEYS,
  EXAM_AUTHORITY_KEYS,
  deriveAssurance,
  findCheckpointPublicKey,
  identifyProofSpec,
  parseVersionStrict,
  runAnalysis,
  summarizeAnalysisForAssurance,
  verifyExamBinding,
  verifyProofBySpec,
  verifyProofFile,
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
  FullVerificationResult,
  ProofFile as SharedProofFile,
  SignedCheckpointsVerificationResult,
  SpecId,
  SpecSupport,
  SpecVerificationContext,
  StoredEvent,
} from '@typedcode/shared';
import type {
  AnchorEnvelopeIssue,
  AnchorKeyInfo,
  AnchorPoint,
  LanguageHistoryEntry,
  PoswMode,
  ProofFile,
  SignedCheckpointReport,
  VerificationMode,
  VerificationResultData,
} from '../types.js';
import { trustedKeyEnvironmentsForBuild } from './checkpointKeyTrust.js';
import { projectSpecResult, rejectedBinding } from './specResult.js';

/** legacy の proof に、legacy の形式でない問題パッケージを渡したときの束縛の失敗の理由 (verify-cli の同名の定数と同じ文) */
const LEGACY_PROOF_NEEDS_LEGACY_PACKAGE =
  'This proof is a legacy typing proof, which cannot be bound to an exam-package@1 file (a .tcexam package is required)';

/** 検証以前に弾く不備 (i18n キー)。Worker はこれを sendError で返す。 */
export type UnsupportedProofReason = 'errors.unsupportedFormat' | 'errors.noEvents';

export interface RunProofVerificationOptions {
  mode?: VerificationMode;
  /** 試験モード (ADR-0006): 問題パッケージ。あれば exam 束縛を完全検証する。 */
  manifest?: ExamPackageManifest;
  /**
   * 試験モード: 問題パッケージ `exam-package@1` (JSON.parse した値。形は読み込み側が確かめ済み。#941)。`manifest` とは同時に渡さない。
   * 新仕様 (typing-proof@1) の proof は束縛を shared の仕様の入口が検証する。legacy の proof は束縛できないので失敗にする。
   */
  examPackageV1?: unknown;
  /** チェーン検証の進捗 (current, total)。shared の `VerificationProgressCallback` と同形。 */
  onChainProgress?: (current: number, total: number) => void;
  /** 公開鍵レジストリ (テストから注入)。未指定なら shared の既定 registry。 */
  signedCheckpointKeyRegistry?: readonly CheckpointPublicKey[];
  /**
   * staging の鍵で署名された token / 署名 cp を時刻証拠に数えるか (#321)。未指定ならビルド時の値
   * (`BUILD_TRUSTS_STAGING_KEYS`。staging と PR プレビューのビルドだけ true)。テストから両方を確かめるための口。
   */
  trustStagingKeys?: boolean;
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
   * 仕様別の入口に渡す評価時刻 (ISO 8601)。未指定なら実行時の時刻。typing-proof@1 の規則は評価時刻を判定に使わず結果に写すだけ
   * (system-spec §6.5) なので、結論は時刻に依存しない。テストが固定するための口で、UI からは渡さない。
   */
  evaluationTime?: string;
}

/**
 * 新形式の識別子 (`kind` / `specVersion`) を名乗る入力か。名乗るなら legacy の版のゲートには落とさない (shared の識別と同じ)。
 * proof だけでなく問題パッケージにも使う (`exam-package@1` か従来の `.tcexam` かを中身で分ける。verify-cli の `declaresNewFormat` と同じ。#941)。
 */
export function declaresNewFormat(proof: unknown): boolean {
  return typeof proof === 'object' && proof !== null && ('kind' in proof || 'specVersion' in proof);
}

/**
 * proof を shared の `verifyProofBySpec` に流すか (#934 / #916 D2。verify-cli の `usesSpecEntry` と同じ分け方)。
 * 流すのは typing-proof@1 と、新形式の識別子を持つのに対応していない (未登録の版・構造不正) 入力だけ。後者は legacy の版のゲートへ
 * 落とさず、仕様の入口の `unsupported` / `malformed` で失敗にする。legacy 1.2.0 と `version` だけを持つ旧版は従来の
 * `verifyProofFile` の経路 (結果の表示も変えない。legacy の入口の置き換えは #811)。
 */
export function usesSpecEntry(proof: unknown, support: SpecSupport = identifyProofSpec(proof)): boolean {
  if (support.status === 'supported') return support.spec === 'typing-proof@1';
  return declaresNewFormat(proof);
}

/**
 * 検証に入る前の形式チェック。null なら検証可能。
 * metadata (v3.0.0 以降) と events が無い proof は検証対象外として UI にエラーを出す。
 */
export function findUnsupportedProofReason(proof: ProofFile): UnsupportedProofReason | null {
  // 新形式の識別子を持つ入力の構造は仕様の入口が確かめる (結果に失敗の理由が出る)。legacy の形を要求しない
  if (usesSpecEntry(proof)) return null;
  // content は空文字列を許可（初期化のみのファイル）
  const hasContent = proof.content !== undefined && proof.content !== null;
  if (!proof.typingProofHash || !proof.typingProofData || !hasContent) {
    return 'errors.unsupportedFormat';
  }
  if (!proof.proof?.events) {
    return 'errors.noEvents';
  }
  return null;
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
  let iterations = 0;

  for (const event of eventsWithPoSW) {
    const posw = event.posw as { iterations: number; computeTimeMs: number };
    totalComputeTime += posw.computeTimeMs;
    if (iterations === 0) {
      iterations = posw.iterations;
    }
  }

  const avgTimeMs = eventsWithPoSW.length > 0 ? totalComputeTime / eventsWithPoSW.length : 0;

  return {
    count: eventsWithPoSW.length,
    avgTimeMs,
    totalTimeMs: totalComputeTime,
    iterations,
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

/** 自己申告 version のうち、表示してよい形 (`MAJOR.MINOR.PATCH` の数字だけ) に正規化する (#223) */
function normalizeDeclaredVersion(version: unknown): string | undefined {
  const parsed = parseVersionStrict(version);
  return parsed ? `${parsed.major}.${parsed.minor}.${parsed.patch}` : undefined;
}

/**
 * 検証を実行し UI 型の結果を返す。
 *
 * 手順は verify-cli (`packages/verify-cli/src/verify.ts`) と同じ順序:
 * exam 束縛 → `verifyProofFile` → `runAnalysis` (advisory)。
 */
export async function runProofVerification(
  proof: ProofFile,
  options: RunProofVerificationOptions = {}
): Promise<VerificationResultData> {
  const mode: VerificationMode = options.mode ?? 'full';
  const sharedProof = proof as unknown as SharedProofFile;
  // 仕様ごとに検証器を分ける (#934 / #916 D2)。新仕様 (typing-proof@1) だけを shared の `verifyProofBySpec` に流し、
  // legacy は従来の `verifyProofFile` の経路のまま (結果の表示も変えない。legacy の入口の置き換えは #811)。
  const support = identifyProofSpec(proof);
  const viaSpec = usesSpecEntry(proof, support);
  const packageProvided = !!options.manifest || options.examPackageV1 !== undefined;
  const events: StoredEvent[] = Array.isArray(proof.proof?.events) ? proof.proof.events : [];
  const totalEvents = events.length;

  let result: FullVerificationResult;
  let examResult: VerificationResultData['exam'];
  let spec: SpecId | undefined;
  let languageHistory: LanguageHistoryEntry[] | null | undefined;
  let postHocUnchecked = false;

  if (viaSpec) {
    // typing-proof@1 (と、新形式の識別子を持つが仕様の検証器に渡せない入力): 仕様の入口で検証し、既存の表示が読む形へ写す。
    // 写し方は verify-cli (`specResult.ts`) と同じ判定。問題パッケージは `exam-package@1` を `examPackage` に渡して束縛を検証させる。
    // legacy の `.tcexam` (manifest) は仕様の入口が `exam-package-malformed` で弾くので、渡したのに束縛できない失敗になる (verify-cli と同じ)。
    const projection = projectSpecResult({
      proof,
      events,
      packageProvided,
      spec: await verifyProofBySpec(proof, {
        mode,
        trust: trustInput(options),
        evaluationTime: options.evaluationTime ?? new Date().toISOString(),
        examPackage: options.examPackageV1 ?? options.manifest,
        onProgress: options.onChainProgress,
      }),
    });
    result = projection.result;
    examResult = projection.exam;
    spec = projection.spec ?? undefined;
    // `typing-proof@1` として検証できたときだけ履歴を載せる (仕様の検証器に渡せなかった入力は履歴の概念を持たない)
    languageHistory = projection.spec === 'typing-proof@1' ? projection.languageHistory : undefined;
    postHocUnchecked = projection.postHocUnchecked;
  } else {
    // 1. 試験モード (ADR-0006): package が渡されたら**必ず**完全束縛を検証する。
    //    #218: `proof.exam &&` を条件にすると exam ブロックの無い proof で束縛が黙って無効になる
    //    (CLI 側と同じ fail-open)。shared の `verifyExamBinding` が exam 無しを fail-closed で弾く。
    //    root アンカー gate (#131) の exam 免除は「検証済み束縛」に基づくので verifyProofFile より前に計算する。
    let examBinding: NonNullable<VerificationResultData['exam']>['binding'];
    if (options.manifest) {
      try {
        examBinding = await verifyExamBinding(sharedProof, options.manifest, {
          ...(options.examAuthorityRegistry ? { examAuthorityRegistry: options.examAuthorityRegistry } : {}),
        });
      } catch (err) {
        examBinding = {
          valid: false,
          packageSignatureValid: false,
          packageHashMatches: false,
          rootMatches: false,
          problemContentHashMatches: false,
          identifiersMatch: false,
          timeBox: null,
          reason: `Exam binding verification threw: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    } else if (options.examPackageV1 !== undefined) {
      // legacy の proof は exam-package@1 に束縛できない。黙って無視せず失敗にする (verify-cli と同じ。#941)
      examBinding = rejectedBinding(LEGACY_PROOF_NEEDS_LEGACY_PACKAGE);
    }

    // 2. 検証本体。metadata / chain / finalHash / content / checkpoint / 署名 cp /
    //    sessionStartToken 突合 の合成はすべて shared 側 (CLI と同一の結論)。
    result = await verifyProofFile(sharedProof, options.onChainProgress, {
      mode,
      examBindingVerified: examBinding?.valid === true,
      signedCheckpointKeyRegistry: options.signedCheckpointKeyRegistry,
      trustedKeyEnvironments: trustedKeyEnvironmentsForBuild(options.trustStagingKeys),
    });

    // #218: package を渡したのに exam ブロックが無い proof も結果に載せる (present: false)。
    // 総合判定 (isOverallValid) はこの binding の失敗で落ちる。
    examResult = proof.exam
      ? {
          present: true,
          rootValid: result.rootValid ?? false,
          packageProvided,
          binding: examBinding,
        }
      : examBinding
        ? { present: false, rootValid: false, packageProvided: true, binding: examBinding }
        : undefined;
  }

  const signedCheckpoints = result.signedCheckpoints ?? EMPTY_SIGNED_CHECKPOINTS;

  // 3. 分析層 (ADR-0009): 検証と直交する post-hoc 分析。advisory であって判定ではない
  //    (valid には一切反映しない)。分析の失敗は検証結果を落とさない。分析器ごとの throw・期限切れ・
  //    不正な出力は runAnalysis が analyzerStatus に記録して resolve する (#301) ので、解決しない
  //    分析器があっても検証結果は期限後に返る。catch は orchestrator 自体の想定外の失敗への保険。
  let analysis: AnalysisReport | undefined;
  try {
    analysis = await runAnalysis({ proof: sharedProof, verification: result }, options.analyzers, {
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
    versionStatus: result.versionStatus,
    declaredVersion: normalizeDeclaredVersion(proof.version),
    chainValid: result.chainValid,
    finalHashValid: result.finalHashValid,
    contentValid: result.contentValid,
    checkpointValid: result.checkpointValid,
    isPureTyping: result.isPureTyping,
    message: result.errorMessage,
    errorAt: result.errorAt,
    totalEvents,
    poswStats: calculatePoSWStats(proof.proof.events),
    verificationMode: mode,
    poswMode: poswModeFor(mode),
    signedCheckpointValid: signedCheckpoints.anchored ? signedCheckpoints.valid : undefined,
    signedCheckpointAnchored: signedCheckpoints.anchored,
    signedCheckpointCoverage: signedCheckpoints.coverage,
    signedCheckpointTemporal: signedCheckpoints.temporal,
    signedCheckpointDensity: signedCheckpoints.density,
    signedCheckpointReason: signedCheckpoints.reason,
    signedCheckpointUntrustedKeys: signedCheckpoints.untrustedKeys,
    signedCheckpointReport: viaSpec
      ? buildSpecSignedCheckpointReport(proof.checkpoints ?? [], signedCheckpoints, options.signedCheckpointKeyRegistry)
      : buildSignedCheckpointReport(proof.checkpoints ?? [], signedCheckpoints, options.signedCheckpointKeyRegistry),
    analysis,
    exam: examResult,
    ...(spec !== undefined ? { spec } : {}),
    ...(languageHistory !== undefined ? { languageHistory } : {}),
    ...(postHocUnchecked ? { postHocUnchecked } : {}),
  };
}

/**
 * 仕様の入口 (typing-proof@1) の署名 cp のカード用の詳細。個別の cp の結果 (`details`) は shared が返さず、署名 cp の検査は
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

/** 仕様別の入口に渡す信頼。鍵の一覧は絞らず、このビルドが時刻証拠に数える環境の範囲を渡す (verify-cli の `trustInput` と同じ。#987) */
function trustInput(options: RunProofVerificationOptions): SpecVerificationContext['trust'] {
  return {
    label: 'verify',
    checkpointKeys: options.signedCheckpointKeyRegistry ?? CHECKPOINT_PUBLIC_KEYS,
    checkpointKeyEnvironments: trustedKeyEnvironmentsForBuild(options.trustStagingKeys),
    examAuthorityKeys: options.examAuthorityRegistry ?? EXAM_AUTHORITY_KEYS,
  };
}

/**
 * UI の総合判定。verify-cli の `valid` (= `verifyProofFile` の valid × exam 束縛 × スクショ改竄)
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
    // CLI は shared の `poswSkipped` を直接渡す — こちらの `poswMode` はその写像 (`poswModeFor`)。
    poswSkipped: result.poswMode === 'skipped',
  };
}

/**
 * 三層保証を導出する (`deriveAssurance(buildAssuranceInput(...))` + 新仕様の時刻層の安全網)。
 *
 * 新仕様 (typing-proof@1) の post-hoc (#320) は、shared が返す照合 (`temporal`) を `specResult.ts` が写し、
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
