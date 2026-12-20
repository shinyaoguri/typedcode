/**
 * 仕様別の入口 (`verifyProofBySpec`) の共通の結果を、legacy の `FullVerificationResult` と同じ形の「射影」に写す (#942)。
 *
 * verify-cli (`src/specResult.ts`。#933) と verify (web) (`src/services/specResult.ts`。#934) が同じ規則を 2 か所に
 * 持っていたのを、ここ 1 か所に寄せた。アプリは射影を受け取り、後半 (分析・三層保証・出力 / 表示) を legacy と同じコードで通す。
 * 試験束縛は、判定と内訳 (`projectExamBinding`) までをここで決める。それを載せる形 (CLI の `CLIExamResult` と Web の
 * `VerificationResultData['exam']`) だけがアプリごとに違うので、各アプリに残す。
 *
 * legacy 1.2.0 (#995) は写さない: 入口が `detail.legacyProof` に返す `verifyProofFile` の結果そのものを射影にする。
 * 共通の `checks` から組み直すと、`errorMessage`・`errorAt`・署名 cp の `details` など、legacy の出力が出している値が失われる。
 * 下の規則は新仕様 (typing-proof@1・typing-proof@2) と、仕様の検証器に渡せなかった入力に当てはまる。
 *
 * 純関数だけを置く。写し方の規則 (不変条件 15「legacy より甘くしない」と同じ考え方):
 * - **自由文を読まない**。写す元は `checks` の `status` / `code`・`limitations`・`acceptance`・`detail` だけ
 * - **`pass` にできるのは `pass` だけ**。`not-checked` / `not-applicable` を成功に数えるのは、legacy も数える所
 *   (fast の PoSW・cp が無い・token が無い) と、仕様に無い検査 (typing-proof@2 の PoSW) だけ。`chainValid` / `metadataValid` は対応する検査がすべて `pass` のときだけ true
 * - **`fail` は 1 つでも落とす**。`integrityValid` は問題束縛を除く検査に `fail` が無く、構造・メタデータ・root・チェーンが
 *   `pass` のときだけ true (legacy の `FullVerificationResult.integrityValid` が問題束縛を含まないのと同じ)。`valid` はそれに
 *   問題束縛と受理ポリシーを足す
 * - 理由の文は固定の英文。proof 由来の値 (keyId・言語・識別子) を差し込まない
 * - shared が返さない情報は作らない (`errorAt`・署名 cp の個別の `details` は無い)。post-hoc (#320) の照合 `temporal` は
 *   `detail.signedCheckpoints.temporal` (#939) をそのまま写し、時刻アンカー層は legacy と同じく `postHocSuspected` で決まる。
 *   署名 cp が検査を通ったのに `temporal` が無い結果だけは `postHocUnchecked` を立て、アプリが時刻アンカー層を `anchored` に
 *   上げない (照合していないものを「事後の一括署名ではない」と読ませない安全網)
 * - 信頼しない環境の鍵の証拠 (#321 / #987) は、検査が `not-applicable` で `trust.keys` に `untrustedEnvironment` がある形で
 *   来る。legacy と同じ `rootAnchorUntrustedKey` / `untrustedKeys` に写し、アプリが「証拠が無い」理由を同じ文言で出す
 */

import type { AcceptancePolicyResult } from '../acceptancePolicy.js';
import type { UntrustedEnvironmentKey } from '../checkpointKeys/keyEnvironment.js';
import { parseExamPackageManifest, type ExamBindingVerificationResult } from '../exam/examPackage.js';
import type { SignedCheckpointsVerificationResult, StoredEvent } from '../types.js';
import { evaluatePureTyping } from '../typingProof/structuralEdit.js';
import type { FullVerificationResult, RootAnchorFailure, RootAnchorFailureCode } from '../verification.js';
import type { LanguageHistoryEntryV1 } from './typingProofV1/languageHistory.js';
import type {
  SpecCheck,
  SpecCheckCode,
  SpecId,
  SpecKeyRole,
  SpecNotEvaluated,
  SpecSupport,
  SpecVerificationResult,
} from './types.js';

type Events = ReadonlyArray<{ inputType?: string | null }>;

export interface SpecResultProjectionInput {
  /** `verifyProofBySpec` に渡した入力そのもの */
  proof: unknown;
  events: Events;
  spec: SpecVerificationResult;
}

export interface SpecResultProjectionOptions {
  /**
   * 仕様や版が登録されていない入力の理由に出す、更新を勧める検証器の名前
   * (`use an up-to-date <verifierName>`)。アプリが決める固定の語で、proof 由来の値を入れない。既定は `verifier`
   */
  verifierName?: string;
}

/** 写像の結果 (試験束縛の写しを除く)。アプリが後半の処理に渡す */
export interface SpecResultProjection {
  /** legacy の `FullVerificationResult` と同じ形の射影 (分析器にもこれを渡す) */
  result: FullVerificationResult;
  spec: SpecId | null;
  /**
   * 対応の判定 (入口の `support` そのもの)。`supported` 以外は検査を 1 つも実施していないので、アプリは結果の false を
   * 「失敗した」と読ませず、三層保証に `evaluated: false` を渡す (#995)
   */
  support: SpecSupport;
  /**
   * 対応している proof の検証を始めなかった理由 (入口の `notEvaluated` そのもの。#1060)。付いているときも `supported` 以外と同じく
   * 検査を 1 つも実施していない。上限 (`limits`) を渡した呼び出し側だけが受け取る
   */
  notEvaluated?: SpecNotEvaluated;
  /** チェーンから導いた言語の履歴。導けなければ (規則違反・仕様の検証器に渡せなかった) null */
  languageHistory: LanguageHistoryEntryV1[] | null;
  /**
   * 署名 cp が検査を通り時刻アンカー層が `anchored` になりうるのに、結果に post-hoc (#320) の照合 (`temporal`) が無い。
   * アプリが三層保証の temporal を `partial` に抑える (安全網。検証器は #939 から照合を返すので、通常は false)。
   */
  postHocUnchecked: boolean;
}

/** `describeCheckCode` の文。proof 由来の値を含めない (CLI の stdout と Web の表示に出るので) */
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
  'checkpoint-receipt-order': 'a signed checkpoint is recorded as received before the event it signs',
  'checkpoint-receipt-mismatch': 'a recorded checkpoint receipt does not match the signed checkpoint in the proof',
  'seb-attestation-key-untrusted': 'a SEB attestation is signed by a key this verifier does not trust',
  'seb-attestation-invalid': 'the signature of a SEB attestation does not match',
  'seb-attestation-environment-mismatch': 'a SEB attestation declares another environment than the key that signed it',
  'seb-attestation-chain-mismatch': 'a SEB attestation was issued for another chain or for a later point of this chain',
};

/** 仕様ごとに違う文 (ほかは `CODE_TEXT`) */
const SPEC_CODE_TEXT: Readonly<Partial<Record<SpecId, Readonly<Record<string, string>>>>> = {
  'typing-proof@2': { 'exam-package-malformed': 'the exam package is not a valid exam-package@2 file' },
};

/**
 * 検査の `code` を 1 文にする。知らない code は code をそのまま出す (固定の語彙なので無害)。`spec` は、仕様の名前が入る文を
 * その仕様のものにするために渡す (省略は typing-proof@1 の文)
 */
export function describeCheckCode(code: SpecCheckCode | undefined, spec?: SpecId): string {
  if (code === undefined) return 'verification failed';
  return (spec && SPEC_CODE_TEXT[spec]?.[code]) ?? CODE_TEXT[code] ?? code;
}

/**
 * 検査を実施しなかった入力 (`support.status` が `supported` でない) を、失敗の代表としてどの層に数えるか (#995)。
 * verify-cli の `failedCheck` と verify の issue の区分が同じ値を使う。
 *
 * - `version`: 版・仕様の識別子が無い・読めない・登録されていない。新形式の構造不正もここ (#933 から)
 * - `metadata`: 版は対応している (legacy 1.2.0) が、その構造を満たさない
 */
export function unsupportedLayer(support: SpecSupport): 'version' | 'metadata' {
  return support.code === 'structure-invalid' && support.declared?.version !== undefined ? 'metadata' : 'version';
}

/**
 * 検査を実施しなかった入力の理由 (`support.code`)。版は `identifyProofSpec` が数字から組み直した値だけを出す
 * (不変条件 11)。検査していないので、改ざんの有無に触れる言い方をしない。
 */
function describeSupport(support: SpecSupport, verifierName: string): string {
  switch (support.code) {
    case 'version-not-registered':
      return `Unsupported proof version ${support.declared?.version ?? '?'} (this ${verifierName} has no verification rules for it, so nothing was checked)`;
    case 'version-missing':
    case 'version-malformed':
      return 'Proof version is missing or not in MAJOR.MINOR.PATCH form';
    case 'kind-not-registered':
      return `Unsupported proof spec (kind / specVersion is not registered in this verifier; use an up-to-date ${verifierName})`;
    case 'kind-malformed':
      return 'Malformed proof spec identifier (kind / specVersion)';
    case 'structure-invalid':
      return 'The proof does not have the structure its spec requires';
    default:
      return `Unsupported proof format (${support.code ?? support.status})`;
  }
}

/** 対応している proof の検証を始めなかった理由の文 (#1060)。検査していないので、改ざんにも未対応にも触れない */
const NOT_EVALUATED_TEXT: Readonly<Record<SpecNotEvaluated['code'], string>> = {
  'max-events-exceeded': 'The proof has more events than the limit set for this verification, so nothing was checked',
};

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

/**
 * 検査を通ったが信頼しない環境だったために数えなかった鍵 (#987)。検査が `not-applicable` のときだけ呼ぶ: 失敗した検査の
 * 鍵を「証拠が無いだけ」と読ませない。keyId は registry の値 (結果に載せられない文字種なら `?`)。
 */
function untrustedEnvironmentKeys(spec: SpecVerificationResult, role: SpecKeyRole): UntrustedEnvironmentKey[] {
  return spec.trust.keys.flatMap((key) => {
    if (key.role !== role || key.untrustedEnvironment === undefined) return [];
    const keyId = key.keyId ?? '?';
    return [key.untrustedEnvironment === 'unlabeled' ? { keyId } : { keyId, environment: key.untrustedEnvironment }];
  });
}

function projectSignedCheckpoints(
  spec: SpecVerificationResult,
  eventCount: number
): SignedCheckpointsVerificationResult {
  const check = spec.checks.signedCheckpoints;
  const evidence = spec.detail && 'languageHistory' in spec.detail ? spec.detail.signedCheckpoints : null;
  // 個別の cp の結果 (`details`) は検証器が返さない。作らない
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
    const untrustedKeys = untrustedEnvironmentKeys(spec, 'checkpoint');
    return {
      ...base,
      // 信頼しない環境の鍵の署名 cp は、legacy と同じく `valid: false` / `anchored: false` に鍵を添える (#987)
      valid: untrustedKeys.length === 0,
      anchored: false,
      coverage: evidence?.coverage ?? emptyCoverage(eventCount),
      density: null,
      ...(untrustedKeys.length > 0 ? { untrustedKeys } : {}),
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

/** 検査を実施していない入力の署名 cp。失敗 (`anchored: true` / `valid: false`) ではなく、証拠として数えないだけ */
function notEvaluatedSignedCheckpoints(eventCount: number): SignedCheckpointsVerificationResult {
  return {
    valid: false,
    anchored: false,
    details: [],
    coverage: emptyCoverage(eventCount),
    temporal: null,
    density: null,
  };
}

function projectPolicy(spec: SpecVerificationResult): AcceptancePolicyResult {
  const { acceptedSpecs: _accepted, ...applied } = spec.acceptance.applied;
  return {
    applied,
    evaluated: spec.acceptance.evaluated,
    // `spec-not-accepted` は `acceptedSpecs` を渡さないアプリ (verify-cli・verify) では起きない。起きたら `valid` が落ちる
    // ので落とさず型だけ合わせる
    violations: spec.acceptance.violations.filter(
      (v) => v.code !== 'spec-not-accepted'
    ) as AcceptancePolicyResult['violations'],
  };
}

/**
 * legacy 1.2.0 の射影。`verifyProofFile` の結果をそのまま返す (#995)。
 *
 * 受理ポリシーも legacy の評価結果のままにする: 入口の `acceptance` は問題束縛の失敗でも評価を止めるが、legacy の出力は
 * 問題束縛を総合判定の別の項として足してきた。入口だけが知る違反 (`spec-not-accepted`) があるときだけ `valid` を落とす。
 */
function projectLegacyResult(
  spec: SpecVerificationResult,
  legacyProof: FullVerificationResult
): FullVerificationResult {
  const notAccepted = spec.acceptance.violations.find((v) => v.code === 'spec-not-accepted');
  return notAccepted ? { ...legacyProof, valid: false, errorMessage: notAccepted.message } : legacyProof;
}

/** `verifyProofBySpec` の結果を、`FullVerificationResult` の形の射影と表示用の値に写す (試験束縛は `projectExamBinding`) */
export function projectSpecResult(
  input: SpecResultProjectionInput,
  options: SpecResultProjectionOptions = {}
): SpecResultProjection {
  const { spec, events } = input;
  if (spec.detail && 'legacyProof' in spec.detail) {
    return {
      result: projectLegacyResult(spec, spec.detail.legacyProof),
      spec: spec.support.spec ?? null,
      support: spec.support,
      languageHistory: null,
      postHocUnchecked: false,
    };
  }
  const notEvaluated = spec.notEvaluated;
  // 検証器の検査を受けたか。未対応・構造不正と、検証を始めなかった proof (#1060) の検査は、失敗ではなく実施していない
  const evaluated =
    spec.support.status === 'supported' && spec.support.spec !== undefined && notEvaluated === undefined;
  const checks = spec.checks;
  const eventCount = events.length;

  const metadataValid =
    evaluated &&
    passed(checks.structure) &&
    passed(checks.metadata) &&
    passed(checks.root) &&
    passedOrNotApplicable(checks.declarations);
  const chainValid =
    evaluated &&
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
  if (notEvaluated) errorMessage = NOT_EVALUATED_TEXT[notEvaluated.code];
  else if (!evaluated) errorMessage = describeSupport(spec.support, options.verifierName ?? 'verifier');
  else if (failure) errorMessage = describeCheckCode(failure.code, spec.support.spec);
  else if (!policyClean) errorMessage = spec.acceptance.violations[0]?.message;

  const detail = spec.detail && 'languageHistory' in spec.detail ? spec.detail : undefined;

  const sessionAnchored = passed(checks.sessionAnchor);
  const signedCheckpoints = evaluated
    ? projectSignedCheckpoints(spec, eventCount)
    : notEvaluatedSignedCheckpoints(eventCount);

  const result: FullVerificationResult = {
    valid,
    integrityValid,
    policy,
    metadataValid,
    rootValid: passed(checks.root),
    chainValid,
    finalHashValid: evaluated && checks.finalHash.status !== 'fail',
    contentValid: evaluated && checks.content.status !== 'fail',
    checkpointValid: evaluated && checks.checkpoints.status !== 'fail',
    // legacy と同じ判定。`events` の構造は仕様の検証器が確かめ済み
    isPureTyping: evaluated && evaluatePureTyping(events as unknown as StoredEvent[]).isPureTyping,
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
  const untrustedTokenKey =
    checks.sessionAnchor.status === 'not-applicable' ? untrustedEnvironmentKeys(spec, 'session-token')[0] : undefined;
  if (untrustedTokenKey) result.rootAnchorUntrustedKey = untrustedTokenKey;

  return {
    result,
    spec: spec.support.spec ?? null,
    support: spec.support,
    ...(notEvaluated ? { notEvaluated } : {}),
    languageHistory: detail?.languageHistory ?? null,
    postHocUnchecked:
      evaluated && signedCheckpoints.anchored && signedCheckpoints.valid && signedCheckpoints.temporal === null,
  };
}

/** exam ブロックの無い proof に問題パッケージを渡したときの理由 (`verifyExamBinding` と同じ文) */
const NO_EXAM_BLOCK_REASON = 'Proof has no exam block';

/** legacy の proof に、legacy の形式でない問題パッケージを渡したときの理由 */
const LEGACY_PROOF_NEEDS_LEGACY_PACKAGE =
  'This proof is a legacy typing proof, which cannot be bound to an exam-package@1 file (a .tcexam package is required)';

/** 失敗した束縛 (全項目 false)。理由だけを持つ。個別の項目が false なのは「通らなかった」であって「その検査が失敗した」ではない */
function rejectedBinding(reason: string): ExamBindingVerificationResult {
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

export interface ExamBindingProjectionInput {
  /** `verifyProofBySpec` に渡した入力そのもの */
  proof: unknown;
  spec: SpecVerificationResult;
  /** `verifyProofBySpec` の `context.examPackage` に渡した値。undefined = 渡していない */
  examPackage: unknown;
}

export interface ExamBindingProjection {
  binding: ExamBindingVerificationResult;
  /**
   * 段ごとの合否 (署名・packageHash・root・問題の hash・識別子) が実際の検査の結果か。false なら、束縛は 1 つの検査で
   * (新仕様)、または束縛の検査に進めなかった。アプリは段ごとの項目を出さず、合否だけを出す
   */
  stepwise: boolean;
}

/**
 * 問題束縛の判定と内訳を、legacy の `ExamBindingVerificationResult` の形で返す (#995。verify-cli と verify が同じ関数を呼ぶ)。
 *
 * - 問題パッケージを渡していない・仕様の検証器に渡せなかった入力・検証を始めなかった proof (#1060) → undefined (束縛を語らない)
 * - 渡したのに束縛できない組み合わせは失敗にする: exam ブロックの無い proof (#218)、legacy の proof に exam-package@1 (#933)、
 *   新仕様の proof に、その仕様が組めない版のパッケージ (`.tcexam` を含む)。渡したパッケージを黙って無視しない
 */
export function projectExamBinding(input: ExamBindingProjectionInput): ExamBindingProjection | undefined {
  const { spec, examPackage } = input;
  if (examPackage === undefined || spec.support.status !== 'supported' || spec.notEvaluated) return undefined;
  const hasExam = !!(input.proof as { exam?: unknown }).exam;
  const check = spec.checks.problemBinding;

  if (spec.detail && 'legacyProof' in spec.detail) {
    if (parseExamPackageManifest(examPackage) === null) {
      return { binding: rejectedBinding(LEGACY_PROOF_NEEDS_LEGACY_PACKAGE), stepwise: false };
    }
    if (!hasExam) return { binding: rejectedBinding(NO_EXAM_BLOCK_REASON), stepwise: false };
    const binding = spec.detail.examBinding;
    return binding
      ? { binding, stepwise: true }
      : { binding: rejectedBinding(describeCheckCode(check.code)), stepwise: false };
  }

  if (!hasExam) return { binding: rejectedBinding(NO_EXAM_BLOCK_REASON), stepwise: false };
  const detail = spec.detail && 'languageHistory' in spec.detail ? spec.detail.examBinding : undefined;
  const extras = { timeBox: detail?.timeBox ?? null, ...(detail?.starter ? { starter: detail.starter } : {}) };
  if (!passed(check)) {
    return {
      binding: { ...rejectedBinding(describeCheckCode(check.code, spec.support.spec)), ...extras },
      stepwise: false,
    };
  }
  return {
    binding: {
      valid: true,
      packageSignatureValid: true,
      packageHashMatches: true,
      rootMatches: passed(spec.checks.root),
      problemContentHashMatches: true,
      identifiersMatch: true,
      ...extras,
      ...(detail?.verifiedIds ? { verifiedIds: detail.verifiedIds } : {}),
    },
    stepwise: false,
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
