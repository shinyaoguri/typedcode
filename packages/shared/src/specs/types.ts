/**
 * 仕様別の検証 (#809 / ADR-0053) の入力と共通の結果の型。
 *
 * **ここの型名は内部用**。外部へ公開する名前と enum の値は #811 (SDK) で確定するので、それまでは
 * shared の中と verify / verify-cli の切り替え作業 (#811) からだけ使う前提で置く。
 *
 * 結果は ADR-0053 §4 の軸を分けて返す:
 * - `support`: 入力をどの仕様の検証器で読んだか (対応状況)
 * - `checks`: 検査ごとの pass / fail / not-checked / not-applicable
 * - `integrity` と `limitations`: 保証範囲 (`checks` から導く整合性と、省略・欠落した検査)
 * - `trust`: 信頼に使った鍵一覧の識別と、証拠に現れた鍵ごとの信頼状態
 * - `acceptance`: 受理ポリシー (ADR-0043) への適合
 * - `evaluation`: 評価時刻とモード (入力の写し)
 */

import type { AcceptancePolicy, AcceptancePolicyViolation, ProofPolicyViolationCode } from '../acceptancePolicy.js';
import type { IntegrityLevel } from '../assurance.js';
import type { CheckpointKeyEnvironment, CheckpointPublicKey } from '../checkpointKeys/index.js';
import type { RegistryKeyTrustStatus } from '../checkpointKeys/keyValidity.js';
import type { ExamBindingVerificationResult, ExamTimeBox, ExamVerifiedIdentifiers } from '../exam/examPackage.js';
import type { ExamStarterCheck } from '../exam/examStarter.js';
import type { SignedCheckpointsVerificationResult } from '../types/signedCheckpoint.js';
import type { ExamAuthorityKey } from '../examAuthorityKeys/index.js';
import type { ChainFailureCode } from '../types/verification.js';
import type {
  FullVerificationResult,
  RootAnchorFailureCode,
  VerificationMode,
  VerificationProgressCallback,
} from '../verification.js';
import type { LanguageHistoryEntryV1 } from './typingProofV1/languageHistory.js';
import type { ExamPackageSebV2 } from './typingProofV2/examPackage.js';

/**
 * 共通の結果の形の版。結果の形を変えたら上げる (仕様の版とも、アプリの版とも別。ADR-0053 §1)。
 * 2 (#914): 軸 `declarations`、受理方針の `acceptedSpecs` と違反 `spec-not-accepted`、`detail` の仕様ごとの union
 * 3 (#987): `trust.keys` の `untrustedEnvironment`。`trust.snapshot.digest` の入力に `checkpointKeyEnvironments` が入る
 * 4 (#1060): `notEvaluated`。`support` が `supported` でも `integrity` が `not-evaluated` (`detail` 無し) になりうる
 * 5 (#1141): `typing-proof@2` の `detail` (`TypingProofV2Detail`)、`chain` の受領と SEB の記録のコード、鍵の role `seb-attestation`
 */
export const SPEC_RESULT_SCHEMA = 5 as const;

/**
 * 登録済みの仕様の識別子 (ADR-0053 §2)。legacy の typing proof 1.2.0 (2026-11-20 メンテナ決定) と、
 * 新仕様 typing-proof@1 (#914。system-spec §4.11)・typing-proof@2 (#1141。§4.12)
 */
export type SpecId = 'legacy-typing-proof@1.2.0' | 'typing-proof@1' | 'typing-proof@2';

/** 登録済みの仕様の一覧 (`acceptedSpecs` の省略は、これをすべて受理する) */
export const REGISTERED_SPEC_IDS: readonly SpecId[] = ['legacy-typing-proof@1.2.0', 'typing-proof@1', 'typing-proof@2'];

/**
 * 仕様別の入口の受理方針。ADR-0043 の要件に、受理する仕様の選択 (ADR-0053 §3) を足したもの。
 * `acceptedSpecs` に含まれない仕様の proof は、整合性を変えず acceptance の違反 `spec-not-accepted` になる。
 * 省略は登録済みの仕様をすべて受理する。
 */
export interface SpecAcceptancePolicy extends AcceptancePolicy {
  acceptedSpecs?: readonly SpecId[];
}

/** 適用した受理方針 (立てなかった要件も false、`acceptedSpecs` は省略なら登録済みのすべて) */
export type SpecAppliedAcceptancePolicy = Required<AcceptancePolicy> & { acceptedSpecs: SpecId[] };

/** `acceptedSpecs` に含まれない仕様の proof (#914 / ADR-0053 §3) */
export interface SpecNotAcceptedViolation {
  code: 'spec-not-accepted';
  /** 固定の英文 (proof 由来の値を含まない) */
  message: string;
}

/** 仕様別の入口が返す違反。監視証拠と SEB の要件は、検証の後で呼び出し側が評価するのでここには出ない */
export type SpecAcceptanceViolation = AcceptancePolicyViolation<ProofPolicyViolationCode> | SpecNotAcceptedViolation;

/**
 * 受理方針の評価の結果 (`AcceptancePolicyResult` に `acceptedSpecs` を足した形)。
 * 整合性が `failed` / `not-evaluated` なら評価せず `evaluated: false`、`violations` は空。
 */
export interface SpecAcceptanceResult {
  applied: SpecAppliedAcceptancePolicy;
  evaluated: boolean;
  violations: SpecAcceptanceViolation[];
}

/**
 * 信頼の入力。既定の registry に黙って落とさないよう、呼び出し側が必ず渡す (空配列は「何も信頼しない」)。
 * `label` は呼び出し側が付ける snapshot の名前 (例: 配布した registry の版)。結果に写すだけで判定に使わない。
 */
export interface SpecTrustInput {
  label?: string;
  /**
   * 署名 cp と session token の鍵の一覧。**信頼しない環境の鍵も除かずに渡す**: 除くと「registry に無い鍵」と区別できず、
   * 正しく署名された証拠が失敗になる (#987)。
   */
  checkpointKeys: readonly CheckpointPublicKey[];
  /**
   * 時刻の証拠に数える鍵の環境 (#987。範囲は `trustedCheckpointKeyEnvironments` で決める)。範囲の外の環境の鍵による
   * 署名 cp・session token は、検査をすべて通っても「証拠が無い」ものとして扱う (検査は `not-applicable`、整合性は落とさない。
   * 鍵は `trust.keys` の `untrustedEnvironment` に出る)。署名・連鎖・有効期間の検査の失敗は環境に依らず失敗のまま。
   */
  checkpointKeyEnvironments: readonly CheckpointKeyEnvironment[];
  examAuthorityKeys: readonly ExamAuthorityKey[];
}

/** 検証の作業量の上限 (#1060)。どれも既定は無い (渡さなければ制限しない) */
export interface SpecVerificationLimits {
  /**
   * 検証するイベントの数の上限 (0 以上の整数。それ以外は TypeError)。ちょうど上限なら検証する。超えたら検証器を呼ばず、
   * `integrity: 'not-evaluated'` と `notEvaluated.code: 'max-events-exceeded'` を返す。
   * 識別と構造の検査は先に済ませる (`support` は実際の値になる) ので、入力の大きさの上限の代わりにはならない。
   */
  maxEvents?: number;
}

export interface SpecVerificationContext {
  /** 既定は `full` (`verifyProofFile` と同じ)。`fast` は PoSW の再計算を省く */
  mode?: VerificationMode;
  trust: SpecTrustInput;
  /** 受理ポリシー (ADR-0043) と受理する仕様 (`acceptedSpecs`)。省略はすべての要件を立てず、すべての仕様を受理する */
  policy?: SpecAcceptancePolicy;
  /**
   * 評価時刻 (ISO 8601)。必須。結果の `evaluation.time` にそのまま写す。
   * いまのどの仕様の規則も評価時刻を判定に使わない (鍵の有効期間は証拠側の `serverTimestamp`・
   * `issuedAt`・`releaseTime` で判定する) ので、いまは記録だけ。隠れた時計 (`Date.now()`) に頼らないために入力で受ける。
   */
  evaluationTime: string;
  /**
   * 試験の問題パッケージを JSON.parse した値。legacy 1.2.0 は `.tcexam` (`parseExamPackageManifest` と
   * `verifyExamBinding`)、typing-proof@1 は exam-package@1 (`parseExamPackageV1`)、typing-proof@2 は exam-package@2
   * (`parseExamPackageV2`) として入口が自分で読む。
   * 呼び出し側が「束縛は検証済み」と申告する口は無い (ADR-0054 §1)。
   */
  examPackage?: unknown;
  /** 提出時刻 (epoch ms)。試験の time-box (advisory) に渡すだけ */
  submissionTimeMs?: number;
  onProgress?: VerificationProgressCallback;
  /**
   * 中断 (#1060)。中断されたら、検証の結果を返さずに `signal.reason` で reject し、その後は `onProgress` を呼ばない
   * (中断は「失敗」でも「未対応」でもない)。渡すと、検証が一定の仕事量ごとにイベントループの次の task へ譲る。
   */
  signal?: AbortSignal;
  /** 作業量の上限 (#1060) */
  limits?: SpecVerificationLimits;
}

/** 対応状況 */
export type SpecSupportStatus = 'supported' | 'unsupported' | 'malformed';

/** `support.code`。`supported` のときは付かない */
export type SpecSupportCode =
  /** 入力が object でない (null・配列・プリミティブ) */
  | 'not-an-object'
  /** legacy の識別子 `version` が無い */
  | 'version-missing'
  /** `version` が文字列でない、または `MAJOR.MINOR.PATCH` でない */
  | 'version-malformed'
  /** `version` は正しい形だが登録が無い (1.2.0 以外) */
  | 'version-not-registered'
  /** 新形式の識別子 (`kind` / `specVersion`) の形が不正、または片方しか無い */
  | 'kind-malformed'
  /** 新形式の識別子は正しい形だが登録が無い (登録済みは `typing-proof@1` と `typing-proof@2`) */
  | 'kind-not-registered'
  /** 版は登録済みだが、その仕様の検証器に渡せる構造をしていない */
  | 'structure-invalid';

/**
 * 入力が名乗った識別子のうち、結果に載せてよいもの (shared/AGENTS.md 不変条件 11)。生の文字列は載せない:
 * `version` は厳密に parse できた数字から組み直した値、`kind` は決めた文字種に合う値、`specVersion` は整数だけ。
 */
export interface SpecDeclaredIdentifier {
  version?: string;
  kind?: string;
  specVersion?: number;
}

export interface SpecSupport {
  status: SpecSupportStatus;
  /** `supported` のときだけ付く */
  spec?: SpecId;
  declared?: SpecDeclaredIdentifier;
  code?: SpecSupportCode;
}

export type SpecCheckStatus = 'pass' | 'fail' | 'not-checked' | 'not-applicable';

export type SpecCheckCode =
  | 'typing-proof-hash-mismatch'
  /**
   * 新仕様: `fingerprint.hash` か、`fingerprint.components` から再計算した hash
   * (`SHA-256(UTF-8(C(components)))`) が root に入った `typingProofData.fingerprintHash` と合わない (#914)
   */
  | 'fingerprint-mismatch'
  | 'event-metadata-mismatch'
  | 'root-mismatch'
  | ChainFailureCode
  | 'final-hash-mismatch'
  | 'content-mismatch'
  | 'checkpoint-mismatch'
  /** 署名 cp の証拠が合わない (署名・連鎖・照合値) */
  | 'signed-checkpoint-invalid'
  /**
   * 署名 cp の鍵を信頼できない (未登録・失効・期間外・registry のエントリ不正)。`trust.keys` に状態がある。
   * 信頼しない環境の鍵 (#987) はここに入らない (失敗ではなく「証拠が無い」)
   */
  | 'signed-checkpoint-key-untrusted'
  | RootAnchorFailureCode
  /** token と署名 cp の sessionId が食い違う (別セッションの token の流用) */
  | 'token-session-mismatch'
  /** 渡された問題パッケージが manifest として読めない */
  | 'exam-package-malformed'
  /** 出題者鍵を信頼できない。`trust.keys` に状態がある */
  | 'exam-authority-key-untrusted'
  /** 問題束縛の検査のどれかが合わない (legacy の内訳は `detail.examBinding`) */
  | 'exam-binding-invalid'
  /** 新仕様: 申告の `mode` が anchor と合わない (`mode === 'exam'` ⇔ exam の anchor。#914) */
  | 'mode-mismatch'
  /** 新仕様: 申告の `language` がチェーンの言語の履歴の最後と合わない (#731) */
  | 'language-mismatch'
  /** 新仕様: 言語の履歴が規則に合わない (`languageSet` の形、内容を持つイベントより前の記録。#731) */
  | 'language-history-invalid'
  /** 新仕様: 言語の履歴のどれかが試験の許可言語に入らない (#731) */
  | 'exam-language-not-allowed'
  /** typing-proof@2 (`chain`): 署名 cp の受領の記録が、その cp の指すイベントより前にある (#1141) */
  | 'checkpoint-receipt-order'
  /** typing-proof@2 (`chain`): 署名 cp の受領の記録の `envelopeHash` が、同じ `checkpointIndex` の署名 cp と合わない */
  | 'checkpoint-receipt-mismatch'
  /** typing-proof@2 (`chain`): SEB の記録の鍵を信頼できない (未登録・失効・期間外)。`trust.keys` に状態がある */
  | 'seb-attestation-key-untrusted'
  /** typing-proof@2 (`chain`): SEB の記録の署名が合わない */
  | 'seb-attestation-invalid'
  /** typing-proof@2 (`chain`): SEB の記録の `environment` が、署名した鍵の環境と違う */
  | 'seb-attestation-environment-mismatch'
  /** typing-proof@2 (`chain`): SEB の記録の `chainHash` が、この proof の root でも、記録より前のイベントの hash でもない */
  | 'seb-attestation-chain-mismatch';

export interface SpecCheck {
  status: SpecCheckStatus;
  code?: SpecCheckCode;
}

export interface SpecChecks {
  /** 仕様の検証器に渡せる構造か (イベント配列の構造検査を含む) */
  structure: SpecCheck;
  /** `typingProofHash` と内容のハッシュ、メタデータの再カウント */
  metadata: SpecCheck;
  /** チェーンの root の再計算 (アンカー無し / sessionStartToken / exam v1 / exam v2) */
  root: SpecCheck;
  /**
   * イベントの連結 (sequence・時刻・previousHash・反復数・hash)。typing-proof@2 では、連結が通った後で、チェーンの中の記録
   * (署名 cp の受領・SEB の記録) と外の証拠の食い違いもここに載る (#1141)
   */
  chain: SpecCheck;
  /** PoSW の `intermediateHash` の再計算。PoSW の無い typing-proof@2 では、どのモードでも `not-applicable` */
  posw: SpecCheck;
  finalHash: SpecCheck;
  /** 内容の再生と `content` の一致 */
  content: SpecCheck;
  /** 未署名 cp の照合値 */
  checkpoints: SpecCheck;
  /** 信頼しない環境の鍵の署名 cp は、検査をすべて通ったら署名 cp が無いのと同じ `not-applicable` (#987) */
  signedCheckpoints: SpecCheck;
  /**
   * sessionStartToken による root のサーバアンカー (ADR-0017)。信頼しない環境の鍵の token は、検査をすべて通ったら
   * token が無いのと同じ `not-applicable` (#987)
   */
  sessionAnchor: SpecCheck;
  /** 試験の問題パッケージへの束縛 (ADR-0006) */
  problemBinding: SpecCheck;
  /**
   * 申告 (`mode`・`language`) が証拠と合うか (#914)。新仕様だけが持ち、legacy 1.2.0 は
   * 申告を束縛しないので常に `not-applicable` (system-spec §8.1)
   */
  declarations: SpecCheck;
}

export type SpecLimitationCode =
  /** legacy 1.2.0 の `version` は `typingProofHash` の入力ではなく、証拠に束縛されていない (新仕様には付かない) */
  | 'legacy-spec-version-unbound'
  /** fast モードで PoSW を再計算していない (ADR-0031)。PoSW の無い typing-proof@2 には付かない */
  | 'posw-not-recomputed'
  /** exam の proof だが問題パッケージを渡されず、問題束縛を確かめていない */
  | 'problem-package-not-provided'
  /** 出題者鍵の有効期間を出題者の自己申告 (`releaseTime`) で判定している (system-spec §6.4 手順 1) */
  | 'exam-key-anchor-self-declared';

/** `seb-attestation` は typing-proof@2 の SEB の記録の鍵 (registry は署名 cp と同じ。#1141) */
export type SpecKeyRole = 'checkpoint' | 'session-token' | 'exam-authority' | 'seb-attestation';

export interface SpecTrustedKey {
  role: SpecKeyRole;
  /** registry にある鍵は registry の値。未登録の鍵は決めた文字種に合うときだけ載せる */
  keyId?: string;
  /** 鍵の登録と有効期間の状態。環境を信頼するかは含まない (`untrustedEnvironment`) */
  status: RegistryKeyTrustStatus;
  /**
   * 鍵の環境が信頼の範囲 (`SpecTrustInput.checkpointKeyEnvironments`) の外のときだけ、その環境 (registry の値。エントリに
   * 環境が無ければ `unlabeled`) を載せる (#987)。この鍵の証拠は時刻アンカーに数えない。鍵についての事実なので、
   * 検査が失敗した proof でも付く。出題者鍵は環境を持たないので付かない
   */
  untrustedEnvironment?: CheckpointKeyEnvironment | 'unlabeled';
  /**
   * 判定に使った証拠側の時刻 (ISO 8601 に正規化。署名 cp と SEB の記録は `serverTimestamp`、token は `issuedAt`、
   * 出題者鍵は `releaseTime`)。同じ鍵・同じ状態の署名 cp が複数あるときは最後のもの
   */
  anchor?: string;
}

export interface SpecTrustResult {
  snapshot: {
    label?: string;
    /** `{ checkpointKeys, checkpointKeyEnvironments, examAuthorityKeys }` を `deterministicStringify` した SHA-256 (16 進) */
    digest: string;
  };
  keys: SpecTrustedKey[];
}

/** 対応している proof なのに、検証を始めなかった理由 (#1060)。失敗 (`failed`) でも未対応 (`support`) でもない */
export interface SpecNotEvaluated {
  /** イベントの数が `limits.maxEvents` を超えた */
  code: 'max-events-exceeded';
}

/**
 * 整合性。値の語彙は ADR-0020 / ADR-0031 と同じだが、`checks` だけから導く別の値:
 * どれかが `fail` なら `failed`、`fail` が無くどれかが `not-checked` なら `partial`、すべて `pass` か
 * `not-applicable` なら `proven`。`unsupported` / `malformed` と、`notEvaluated` が付いた結果では
 * `not-evaluated`。
 * 鍵を信頼できない失敗・token の検証失敗・sessionId の不一致も `failed` になる (legacy の `integrityValid` より
 * 甘くしない)。`assurance.integrity` (署名 cp・token の失敗を時刻アンカー層に数える) とも、
 * `FullVerificationResult.integrityValid` (問題束縛を含まない) とも別 (system-spec §6.5.3)
 */
export type SpecIntegrity = IntegrityLevel;

/**
 * legacy 1.2.0 の元の結果。**共通契約ではない** (仕様ごとに形が違い、#811 の公開型には入れない)。
 * 表示の移行期間に、既存の UI が読んでいる値を取り出すためだけに置く。
 */
export interface LegacyTypingProofDetail {
  legacyProof: FullVerificationResult;
  examBinding?: ExamBindingVerificationResult;
}

/** typing-proof@1 と @2 の問題束縛の内訳 (共通契約ではない)。束縛の検査をすべて通ったときだけ `verifiedIds` が付く */
export interface TypingProofV1ExamBindingDetail {
  /** 署名済みの core の値 (examId・variant) と、bundle の検索と問題の hash が守る problemId */
  verifiedIds?: ExamVerifiedIdentifiers;
  /** 封印 starter と templateInjection の照合 (legacy の 5b と同じ) */
  starter?: ExamStarterCheck;
  /** 時間窓 (advisory。ADR-0013。結論に合流させない) */
  timeBox?: ExamTimeBox;
}

/** typing-proof@2 の問題束縛の内訳。exam-package@2 だけが持つ項目を足したもの */
export interface TypingProofV2ExamBindingDetail extends TypingProofV1ExamBindingDetail {
  /**
   * 問題パッケージの SEB の指定 (null は「SEB を求めない」)。`verifiedIds` と同じく、束縛の検査をすべて通ったときだけ付く。
   * 付いていなければ、渡されただけのパッケージの値なので SEB の記録との照合に使えない (#1053)
   */
  seb?: ExamPackageSebV2 | null;
}

/**
 * typing-proof@1 の内訳。**共通契約ではない** (#811 の公開型には入れない)。表示の移行期間に、
 * 結果の軸に載らない値 (言語の履歴・署名 cp の被覆と密度・問題束縛の内訳) を取り出すために置く。
 */
export interface TypingProofV1Detail {
  /** チェーンから導いた言語の履歴。規則に合わなければ null */
  languageHistory: LanguageHistoryEntryV1[] | null;
  /**
   * 署名 cp の被覆と密度 (受理方針の材料) と、post-hoc (事後の一括署名。#320) の照合 (`temporal`。legacy の
   * `verifySignedCheckpoints` と同じ `computeTemporal` の値。署名 cp が無ければ null。#939)。署名 cp の検査を通らなければ null。
   * 信頼しない環境の鍵の署名 cp は数えない (署名 cp が無いときと同じ値。#987)
   */
  signedCheckpoints: Pick<SignedCheckpointsVerificationResult, 'coverage' | 'density' | 'temporal'> | null;
  /** exam の proof にパッケージを渡したときだけ */
  examBinding?: TypingProofV1ExamBindingDetail;
}

/** 検索・置換の窓からの編集と、その記録 (`replacePerformed`) の対応 */
export interface ReplacementRecordsDetail {
  /** 置換の編集 (`edit.kind` が `replace` / `replaceAll`) の件数 */
  editCount: number;
  /** `replacePerformed` の件数 */
  recordCount: number;
  /**
   * 同じ番号 (`group`) の `replacePerformed` が無い置換の編集。**記録の欠けで、不正の証拠ではない** (検査は落とさない)。
   * `eventIndexes` はその編集のイベントの番号
   */
  unrecorded: Array<{ group: number; eventIndexes: number[] }>;
}

/** 署名 cp の受領の記録 (`checkpointReceived`) */
export interface CheckpointReceiptsDetail {
  count: number;
  /**
   * 署名 cp と突き合わせて合った受領。受領のイベントは、その cp の `serverTimestamp` より後に記録された (時刻の下界)。
   * `eventIndex` は受領のイベントの番号
   */
  lowerBounds: Array<{ eventIndex: number; checkpointIndex: number; serverTimestamp: string }>;
  /** 指す署名 cp が proof に無い受領のイベントの番号。失敗にせず、時刻の下界に数えない */
  missingCheckpointEventIndexes: number[];
  /** 署名 cp が信頼しない環境の鍵のもの (#987) なので、時刻の下界に数えない受領のイベントの番号 */
  untrustedEnvironmentEventIndexes: number[];
}

/** SEB の中で受験したことの署名付きの記録 (`sebAttestation`) */
export interface SebAttestationsDetail {
  count: number;
  /** 検査をすべて通り、信頼する環境の鍵で署名された記録のイベントの番号 */
  verifiedEventIndexes: number[];
  /** 検査は通ったが、信頼しない環境の鍵 (#987) なので数えない記録のイベントの番号 */
  untrustedEnvironmentEventIndexes: number[];
}

/**
 * typing-proof@2 の内訳。**共通契約ではない** (`TypingProofV1Detail` と同じ扱い)。typing-proof@1 の項目に、チェーンの中の
 * 記録の突き合わせ (system-spec §4.12) を足したもの。足した 3 つは、イベントの連結を確かめられなければ null
 */
export interface TypingProofV2Detail extends TypingProofV1Detail {
  replacements: ReplacementRecordsDetail | null;
  /** 署名 cp の検査を通らないか、受領の記録が署名 cp と食い違えば null */
  checkpointReceipts: CheckpointReceiptsDetail | null;
  /** SEB の記録のどれかが検査を通らなければ null */
  sebAttestations: SebAttestationsDetail | null;
  examBinding?: TypingProofV2ExamBindingDetail;
}

/** 仕様ごとの内訳。どの形かは `support.spec` で決まる */
export type SpecVerificationDetail = LegacyTypingProofDetail | TypingProofV1Detail | TypingProofV2Detail;

export interface SpecVerificationResult {
  resultSchema: typeof SPEC_RESULT_SCHEMA;
  support: SpecSupport;
  /** `supported` の proof の検証を始めなかったときだけ付く (#1060)。検査はすべて `not-checked`、`detail` は付かない */
  notEvaluated?: SpecNotEvaluated;
  integrity: SpecIntegrity;
  checks: SpecChecks;
  limitations: SpecLimitationCode[];
  trust: SpecTrustResult;
  acceptance: SpecAcceptanceResult;
  evaluation: { time: string; mode: VerificationMode };
  detail?: SpecVerificationDetail;
}
