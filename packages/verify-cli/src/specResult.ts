/**
 * 仕様別の入口 (`verifyProofBySpec`) の共通の結果を、verify-cli の既存の出力 (三層保証・分析・exit code) が読む形へ写す (#933 / #916 D1)。
 *
 * 純関数だけを置く。新仕様 `typing-proof@1` の結果 (shared の `SpecVerificationResult`) を、legacy の
 * `FullVerificationResult` と同じ形の「射影」にして、`verify.ts` の後半 (分析・三層保証・出力) をそのまま使えるようにする。
 *
 * 写し方の規則 (shared/AGENTS.md 不変条件 15「legacy より甘くしない」と同じ考え方):
 * - **自由文を読まない**。写す元は `checks` の `status` / `code`・`limitations`・`trust.keys`・`acceptance`・`detail` だけ
 * - **`pass` にできるのは `pass` だけ**。`not-checked` / `not-applicable` を成功に数えるのは、legacy も数える所
 *   (fast の PoSW・cp が無い・token が無い) だけ。`chainValid` / `metadataValid` は対応する検査がすべて `pass` のときだけ true
 * - **`fail` は 1 つでも落とす**。`integrityValid` は問題束縛を除く検査に `fail` が無いときだけ true (legacy の
 *   `FullVerificationResult.integrityValid` が問題束縛を含まないのと同じ)。`valid` はそれに問題束縛と受理ポリシーを足す
 * - 理由の文は固定の英文。proof 由来の値 (keyId・言語・識別子) を差し込まない
 * - shared が返さない情報は作らない (`errorAt`・署名 cp の個別の `details` は無い)。post-hoc (#320) の照合 `temporal` は
 *   shared が `detail.signedCheckpoints.temporal` に返す (#939) のでそのまま写し、時刻アンカー層は legacy と同じく
 *   `postHocSuspected` で決まる。署名 cp が検査を通ったのに `temporal` が無い結果だけは、照合していないものを
 *   「事後の一括署名ではない」と読ませないよう、`verify.ts` が時刻アンカー層を `anchored` に上げない (`temporalCapped`。安全網)
 */

import {
  verifyProofMetadata,
  type AcceptancePolicyResult,
  type ExamBindingVerificationResult,
  type FullVerificationResult,
  type ProofData,
  type RootAnchorFailure,
  type RootAnchorFailureCode,
  type SignedCheckpointsVerificationResult,
  type SpecCheck,
  type SpecCheckCode,
  type SpecId,
  type SpecSupport,
  type SpecVerificationResult,
  type TypingProofV1Detail,
} from '@typedcode/shared';
import type { CLIExamResult } from './verify.js';

/** 言語の履歴の 1 件 (shared の `LanguageHistoryEntryV1`) */
export type LanguageHistoryEntry = NonNullable<TypingProofV1Detail['languageHistory']>[number];

type Events = ReadonlyArray<{ inputType?: string | null }>;

/** 写像の結果。`verify.ts` が後半の処理に渡す */
export interface SpecProjection {
  /** legacy の `FullVerificationResult` と同じ形の射影 (分析器にもこれを渡す) */
  result: FullVerificationResult;
  spec: SpecId | null;
  /** チェーンから導いた言語の履歴。導けなければ (規則違反・仕様の検証器に渡せなかった) null */
  languageHistory: LanguageHistoryEntry[] | null;
  exam: CLIExamResult | undefined;
  /**
   * 署名 cp が検査を通り時刻アンカー層が `anchored` になりうるのに、shared の結果に post-hoc (#320) の照合 (`temporal`) が
   * 無い。`verify.ts` が三層保証の temporal を `partial` に抑える (安全網。shared は #939 から照合を返すので、通常は false)。
   */
  postHocUnchecked: boolean;
}

/** `describeCheckCode` の文。proof 由来の値を含めない (stdout へ出るので) */
const CODE_TEXT: Readonly<Record<string, string>> = {
  'typing-proof-hash-mismatch': 'typingProofHash or the content hash does not match the proof data',
  'fingerprint-mismatch': 'the device fingerprint does not match the hash bound into the chain root',
  'event-metadata-mismatch': 'event metadata does not match the recorded events',
  'root-mismatch': 'the chain root does not match (mode, anchor or initial hash was altered)',
  'final-hash-mismatch': 'the final hash does not match the verified chain',
  'content-mismatch': 'the replayed content does not match the proof content',
  'checkpoint-mismatch': 'a checkpoint does not match the event it points to',
  'signed-checkpoint-invalid': 'a signed checkpoint failed verification (signature, chain or consistency)',
  'signed-checkpoint-key-untrusted': 'a signed checkpoint is signed by a key this verifier does not trust',
  'token-unknown-key': 'the session start token key is not trusted by this verifier',
  'token-invalid': 'the session start token could not be verified',
  'token-fingerprint-mismatch': 'the session start token was issued for another device fingerprint',
  'token-session-mismatch': 'the session start token belongs to another session than the signed checkpoints',
  'exam-package-malformed': 'the exam package is not a valid exam-package@1 file',
  'exam-authority-key-untrusted': 'the exam package is signed by a key this verifier does not trust',
  'exam-binding-invalid': 'the proof is not bound to the exam package',
  'exam-language-not-allowed': 'a language used in the proof is not allowed by the exam package',
  'mode-mismatch': 'the declared mode does not match the chain anchor',
  'language-mismatch': 'the declared language does not match the language history recorded in the chain',
  'language-history-invalid': 'the language history recorded in the chain breaks the rules',
  'sequence-mismatch': 'event sequence numbers are not consecutive',
  'timestamp-regression': 'event timestamps go backwards',
  'previous-hash-mismatch': 'an event does not chain to the previous hash',
  'posw-iterations-mismatch': 'an event declares a PoSW iteration count other than the spec value',
  'posw-mismatch': 'a PoSW intermediate hash does not match',
  'hash-mismatch': 'an event hash does not match',
};

/** 検査の `code` を 1 文にする。知らない code は code をそのまま出す (固定の語彙なので無害) */
export function describeCheckCode(code: SpecCheckCode | undefined): string {
  if (code === undefined) return 'verification failed';
  return CODE_TEXT[code] ?? code;
}

/** 新形式の識別子を持つが対応していない・構造が不正な入力の理由 (`support.code`) */
function describeSupport(support: SpecSupport): string {
  switch (support.code) {
    case 'kind-not-registered':
      return 'Unsupported proof spec (kind / specVersion is not registered in this verifier; use an up-to-date verify-cli)';
    case 'kind-malformed':
      return 'Malformed proof spec identifier (kind / specVersion)';
    case 'structure-invalid':
      return 'The proof does not have the structure its spec requires';
    default:
      return `Unsupported proof format (${support.code ?? support.status})`;
  }
}

/** 失敗の代表 1 つを選ぶ順 (`verifyProofFile` が `errorMessage` に採る順に沿わせた診断の順) */
const FAILURE_ORDER = [
  'structure',
  'root',
  'metadata',
  'chain',
  'posw',
  'finalHash',
  'content',
  'checkpoints',
  'declarations',
  'signedCheckpoints',
  'sessionAnchor',
  'problemBinding',
] as const satisfies ReadonlyArray<keyof SpecVerificationResult['checks']>;

function firstFailure(spec: SpecVerificationResult): SpecCheck | undefined {
  for (const name of FAILURE_ORDER) {
    const check = spec.checks[name];
    if (check.status === 'fail') return check;
  }
  return undefined;
}

const passed = (check: SpecCheck): boolean => check.status === 'pass';
/** legacy も成功に数える状態 (`pass` と、対象が無い `not-applicable`) */
const passedOrNotApplicable = (check: SpecCheck): boolean =>
  check.status === 'pass' || check.status === 'not-applicable';

const ROOT_ANCHOR_CODES: ReadonlySet<string> = new Set<RootAnchorFailureCode>([
  'token-unknown-key',
  'token-invalid',
  'token-fingerprint-mismatch',
]);

/** 署名 cp の被覆が無いとき (署名 cp が無い・検査を通らなかった) の値。legacy の `computeCoverage(events, [])` と同じ */
function emptyCoverage(eventCount: number): SignedCheckpointsVerificationResult['coverage'] {
  return {
    signedCount: 0,
    lastSignedEventIndex: null,
    coverageRatio: 0,
    unsignedTailEvents: eventCount,
    terminalAnchored: false,
  };
}

function projectSignedCheckpoints(
  spec: SpecVerificationResult,
  eventCount: number
): SignedCheckpointsVerificationResult {
  const check = spec.checks.signedCheckpoints;
  const evidence = spec.detail && 'languageHistory' in spec.detail ? spec.detail.signedCheckpoints : null;
  // 個別の cp の結果 (`details`) は shared が返さない。作らない
  const base = { details: [], temporal: null };
  if (check.status === 'pass') {
    return {
      ...base,
      // post-hoc の照合 (#939)。無ければ null のままにし、`postHocUnchecked` が時刻アンカー層を抑える
      temporal: evidence?.temporal ?? null,
      valid: true,
      anchored: true,
      coverage: evidence?.coverage ?? emptyCoverage(eventCount),
      density: evidence?.density ?? null,
    };
  }
  if (check.status === 'not-applicable') {
    return {
      ...base,
      valid: true,
      anchored: false,
      coverage: evidence?.coverage ?? emptyCoverage(eventCount),
      density: null,
    };
  }
  // fail (と、あってはならない not-checked): 署名 cp はあるが信頼できない。fail-closed
  return {
    ...base,
    valid: false,
    anchored: true,
    coverage: emptyCoverage(eventCount),
    density: null,
    reason: describeCheckCode(check.code),
  };
}

function projectPolicy(spec: SpecVerificationResult): AcceptancePolicyResult {
  const { acceptedSpecs: _accepted, ...applied } = spec.acceptance.applied;
  return {
    applied,
    evaluated: spec.acceptance.evaluated,
    // `spec-not-accepted` は `acceptedSpecs` を渡さない verify-cli では起きない。起きたら `valid` が落ちる (下) ので落とさず型だけ合わせる
    violations: spec.acceptance.violations.filter(
      (v) => v.code !== 'spec-not-accepted'
    ) as AcceptancePolicyResult['violations'],
  };
}

interface ProofClaims {
  exam?: { examId: string; problemId: string; variant?: string | null };
}

const NO_EXAM_BLOCK_REASON = 'Proof has no exam block';

/** 失敗した束縛 (全項目 false)。理由だけを持つ。個別の項目が false なのは「通らなかった」であって「その検査が失敗した」ではない */
export function rejectedBinding(reason: string): ExamBindingVerificationResult {
  return {
    valid: false,
    packageSignatureValid: false,
    packageHashMatches: false,
    rootMatches: false,
    problemContentHashMatches: false,
    identifiersMatch: false,
    timeBox: null,
    reason,
  };
}

function projectExam(
  claims: ProofClaims,
  spec: SpecVerificationResult,
  packageProvided: boolean
): CLIExamResult | undefined {
  const detail = spec.detail && 'languageHistory' in spec.detail ? spec.detail.examBinding : undefined;
  const check = spec.checks.problemBinding;
  if (!claims.exam) {
    // #218: package を渡したのに exam ブロックが無い proof も失敗にする (採点ゲートのサイレント無効化を許さない)
    return packageProvided
      ? {
          present: false,
          packageProvided: true,
          rootBindingValid: false,
          binding: rejectedBinding(NO_EXAM_BLOCK_REASON),
        }
      : undefined;
  }
  const verifiedIds = check.status === 'pass' ? detail?.verifiedIds : undefined;
  let binding: ExamBindingVerificationResult | undefined;
  if (packageProvided) {
    binding =
      check.status === 'pass'
        ? {
            valid: true,
            packageSignatureValid: true,
            packageHashMatches: true,
            rootMatches: passed(spec.checks.root),
            problemContentHashMatches: true,
            identifiersMatch: true,
            timeBox: detail?.timeBox ?? null,
            ...(verifiedIds ? { verifiedIds } : {}),
            ...(detail?.starter ? { starter: detail.starter } : {}),
          }
        : {
            ...rejectedBinding(describeCheckCode(check.code)),
            timeBox: detail?.timeBox ?? null,
            ...(detail?.starter ? { starter: detail.starter } : {}),
          };
  }
  return {
    present: true,
    examId: verifiedIds?.examId ?? claims.exam.examId,
    problemId: verifiedIds?.problemId ?? claims.exam.problemId,
    variant: verifiedIds ? verifiedIds.variant : (claims.exam.variant ?? null),
    identifiersVerified: verifiedIds !== undefined,
    packageProvided,
    rootBindingValid: passed(spec.checks.root),
    binding,
    // typing-proof@1 の束縛は 1 つの検査 (署名・packageHash・識別子・復号・問題の hash・starter・許可言語) なので、段ごとの合否を作らない
    ...(binding ? { bindingSummary: { valid: binding.valid } } : {}),
  };
}

export interface ProjectInput {
  /** `verifyProofBySpec` に渡した入力そのもの (新形式の識別子を持つ入力) */
  proof: unknown;
  events: Events;
  spec: SpecVerificationResult;
  packageProvided: boolean;
}

/** `verifyProofBySpec` の結果を、`FullVerificationResult` の形の射影と表示用の値に写す */
export function projectSpecResult(input: ProjectInput): SpecProjection {
  const { spec, events } = input;
  const supported = spec.support.status === 'supported' && spec.support.spec !== undefined;
  const checks = spec.checks;
  const eventCount = events.length;

  const metadataValid =
    supported &&
    passed(checks.structure) &&
    passed(checks.metadata) &&
    passed(checks.root) &&
    passedOrNotApplicable(checks.declarations);
  const chainValid =
    supported &&
    passed(checks.chain) &&
    checks.posw.status !== 'fail' &&
    passed(checks.finalHash) &&
    passed(checks.content) &&
    passedOrNotApplicable(checks.checkpoints);

  // 問題束縛を除く検査に `fail` が無く、かつ構造・メタデータ・root・チェーンが `pass` であること
  // (legacy の `integrityValid` は問題束縛を含まない)。`not-checked` のまま返った検査を成功に数えない
  const integrityValid =
    metadataValid &&
    chainValid &&
    (Object.keys(checks) as Array<keyof typeof checks>).every(
      (name) => name === 'problemBinding' || checks[name].status !== 'fail'
    );
  const bindingFailed = checks.problemBinding.status === 'fail';
  const policy = projectPolicy(spec);
  const policyClean = spec.acceptance.violations.length === 0;
  const valid = integrityValid && !bindingFailed && policyClean;

  const sessionFailure = checks.sessionAnchor.status === 'fail' ? checks.sessionAnchor.code : undefined;
  const rootAnchorFailure: RootAnchorFailure | undefined =
    sessionFailure !== undefined && ROOT_ANCHOR_CODES.has(sessionFailure)
      ? { code: sessionFailure as RootAnchorFailureCode, reason: describeCheckCode(sessionFailure) }
      : undefined;

  const failure = firstFailure(spec);
  let errorMessage: string | undefined;
  if (!supported) errorMessage = describeSupport(spec.support);
  else if (failure) errorMessage = describeCheckCode(failure.code);
  else if (!policyClean) errorMessage = spec.acceptance.violations[0]?.message;

  const detail = spec.detail && 'languageHistory' in spec.detail ? spec.detail : undefined;
  const claims = input.proof as ProofClaims;

  const sessionAnchored = passed(checks.sessionAnchor);
  const signedCheckpoints = projectSignedCheckpoints(spec, eventCount);

  const result: FullVerificationResult = {
    valid,
    integrityValid,
    policy,
    metadataValid,
    rootValid: passed(checks.root),
    chainValid,
    finalHashValid: checks.finalHash.status !== 'fail',
    contentValid: checks.content.status !== 'fail',
    checkpointValid: checks.checkpoints.status !== 'fail',
    isPureTyping: supported ? isPureTyping(input.proof, events) : false,
    poswSkipped: spec.limitations.includes('posw-not-recomputed'),
    signedCheckpoints,
    rootAnchored: sessionAnchored,
    sessionTokenMismatch: sessionFailure === 'token-session-mismatch',
  };
  if (errorMessage !== undefined) result.errorMessage = errorMessage;
  if (checks.chain.status === 'fail' && checks.chain.code !== undefined && isChainFailureCode(checks.chain.code)) {
    result.chainFailure = checks.chain.code;
  }
  if (rootAnchorFailure) result.rootAnchorFailure = rootAnchorFailure;
  // 新形式の識別子を持つのに仕様の検証器に渡せない入力は、legacy の版のゲートと同じ「版の不合格」に写す (`failedCheck: 'version'`)
  if (!supported) result.versionStatus = 'malformed';

  return {
    result,
    spec: spec.support.spec ?? null,
    languageHistory: detail?.languageHistory ?? null,
    exam: supported ? projectExam(claims, spec, input.packageProvided) : undefined,
    postHocUnchecked:
      supported && signedCheckpoints.anchored && signedCheckpoints.valid && signedCheckpoints.temporal === null,
  };
}

function isChainFailureCode(code: string): code is NonNullable<FullVerificationResult['chainFailure']> {
  return (
    code === 'sequence-mismatch' ||
    code === 'timestamp-regression' ||
    code === 'previous-hash-mismatch' ||
    code === 'posw-iterations-mismatch' ||
    code === 'posw-mismatch' ||
    code === 'hash-mismatch'
  );
}

/** legacy と同じ再カウント (`verifyProofMetadata`) の `isPureTyping`。構造は仕様の検証器が確かめ済み */
function isPureTyping(proof: unknown, events: Events): boolean {
  const data = (proof as { typingProofData?: unknown }).typingProofData;
  return verifyProofMetadata(data as ProofData, events as never).isPureTyping;
}
