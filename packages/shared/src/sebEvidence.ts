/**
 * SEB (Safe Exam Browser) の記録と、配布物の SEB の指定 (Config Key) の照合、その opt-in の受理要件
 * (#1053 / ADR-0064 決定 3 の 5・ADR-0069 決定 5、system-spec §6.4)。配布物は、試験の問題パッケージと、授業・課題の `.tcclass`
 * (#1639 / ADR-1051、system-spec §5.2.2)。
 *
 * 検証 Web と verify-cli が同じ結果を出すための純関数で、**照合するのはここだけ**。受理に使うのは採点者が verify-cli の
 * `--require-seb` を立てたときだけで、Web は表示だけ (ADR-0061 の監視証拠の要件と同じ形)。
 *
 * 守ること:
 * - **材料は検証を通った値だけ**: 記録は署名・鍵・`chainHash` の検査を通ったもの (`detail.sebAttestations`)、Config Key は
 *   束縛の検査をすべて通った問題パッケージのもの (`detail.examBinding.seb`)。渡されただけのパッケージの値は使わない。授業の
 *   配布物には署名も束縛も無いので、採点者が渡した原本の値をそのまま使い、結果はいつも参考 (`--require-seb` の材料にしない)
 * - **信頼しない環境の鍵の記録は数えない** (#987。時刻アンカーと同じ扱い)。番号だけを添える
 * - **「合わない」と「照合の対象外」を分ける**: 対象外 (SEB の指定が無い・パッケージが無い・束縛を確かめていない・記録しない
 *   仕様) は記録について何も言わない。`--require-seb` を立てたら、対象外も受理しない (SEB で受けたと確かめられないので)
 * - **受験者が書ける値を結果に入れない**: 記録の `url` とハッシュは返さず、code とイベントの番号だけを返す
 * - **「一致」は SEB で受けたことの証明ではない**: Config Key は .seb ファイルから計算できるので、.seb を持つ人は SEB の外でも
 *   合う値を作れる (ADR-0064 の Consequences)。「合わない」「記録が無い」も不正の認定ではない (SEB を終えずに別の .seb を
 *   開いた・サーバに届かなかった、でも起きる)
 */

import type {
  AcceptancePolicyResult,
  AcceptancePolicyViolation,
  SebPolicy,
  SebViolationCode,
} from './acceptancePolicy.js';
import type { ClassAttachmentCheck } from './exam/classAttachments.js';
import type { SpecId, SpecVerificationResult } from './specs/types.js';
import type { SebAttestationPayloadV1 } from './specs/typingProofV2/payloads.js';
import type { AnyClassPackage } from './types/exam.js';
import type { StoredEvent } from './types/proof.js';
import { iterateSha256HexSync } from './utils/hashUtils.js';

/** 照合した結果。並びは優先順 (先に当たったものを返す) */
export type SebMatchCode =
  /** SEB の指定がある問題を SEB の外で開いた記録 (`sebAbsent`) が 1 件でもある */
  | 'seb-opened-outside'
  /** 数えた記録のうち 1 件でも、Config Key のハッシュがどの Config Key とも合わない */
  | 'seb-config-key-mismatch'
  /** 数えられる記録が 1 件も無い */
  | 'seb-not-recorded'
  /** 数えた記録がすべて、どれかの Config Key に合う */
  | 'seb-match';

/** 照合の対象にならない理由。並びは優先順 */
export type SebNotApplicableCode =
  /** SEB を記録しない仕様の proof (typing-proof@2 でない) */
  | 'seb-unsupported-spec'
  /** 問題パッケージを渡されていない */
  | 'seb-package-not-provided'
  /** 渡された問題パッケージへの束縛を確かめられていない (検査に落ちた・proof に試験の束縛が無い) */
  | 'seb-binding-not-verified'
  /** 問題パッケージが SEB を指定していない (`seb: null`) */
  | 'seb-not-specified';

/** 照合した結果と、その材料になったイベントの番号 */
export interface EvaluatedSebEvidence {
  status: 'evaluated';
  code: SebMatchCode;
  /** Config Key に合った記録 (`sebAttestation`) */
  matchedEventIndexes: number[];
  /** どの Config Key にも合わない記録 */
  mismatchedEventIndexes: number[];
  /** SEB の外で開いた記録 (`sebAbsent`) */
  absentEventIndexes: number[];
  /** 信頼しない環境の鍵で署名されているので数えない記録 */
  untrustedEnvironmentEventIndexes: number[];
}

export type SebEvidence = EvaluatedSebEvidence | { status: 'not-applicable'; code: SebNotApplicableCode };

/** 授業の配布物で、照合の対象にならない理由。並びは優先順 */
export type ClassSebNotApplicableCode =
  /** 配布物が SEB を指定していない (`tcclass/4` でない) */
  | 'seb-not-specified'
  /** SEB を記録しない仕様の proof (typing-proof@2 でない) */
  | 'seb-unsupported-spec'
  /** 渡された配布物の答案ではない */
  | 'seb-other-package';

export type ClassSebEvidence = EvaluatedSebEvidence | { status: 'not-applicable'; code: ClassSebNotApplicableCode };

/**
 * 検証を通った proof から取り出した、照合の材料。**受験者が書ける値 (URL とハッシュ) を含む**ので、このまま画面や出力に出さない
 */
export type SebRecords =
  /** SEB を記録しない仕様の proof */
  | { recordedBySpec: false }
  | {
      recordedBySpec: true;
      /** 署名・鍵・`chainHash` の検査を通って数える `sebAttestation` */
      attestations: { eventIndex: number; url: string; configKeyHash: string }[];
      absentEventIndexes: number[];
      untrustedEnvironmentEventIndexes: number[];
    };

export interface SebRecordsInput {
  /** `verifyProofBySpec` の結果 */
  verification: SpecVerificationResult;
  /** 整合性が通ったか (`projectSpecResult` の `result.integrityValid`。問題束縛の失敗は含まない) */
  integrityValid: boolean;
  /** 検証した proof のイベント */
  events: readonly StoredEvent[];
}

export interface SebEvidenceInput extends SebRecordsInput {
  /** 検証器に問題パッケージを渡したか */
  examPackageProvided: boolean;
}

/** 仕様が SEB を記録するか。仕様を足して書き忘れると tsc が落ちる */
const SPEC_RECORDS_SEB: Readonly<Record<SpecId, boolean>> = {
  'legacy-typing-proof@1.2.0': false,
  'typing-proof@2': true,
};

/** 違反の文。固定の英文で、proof 由来の値を含まない */
export const SEB_VIOLATION_MESSAGES: Readonly<Record<SebViolationCode, string>> = {
  'seb-opened-outside': 'SEB is required but the proof records that the exam was opened outside SEB',
  'seb-config-key-mismatch': 'SEB is required but a SEB record does not match any Config Key of the exam package',
  'seb-not-recorded': 'SEB is required but the proof has no SEB record that counts',
  'seb-unsupported-spec': 'SEB is required but the spec of this proof does not record SEB',
  'seb-package-not-provided': 'SEB is required but no exam package was provided to match the SEB records against',
  'seb-binding-not-verified': 'SEB is required but the proof is not verified to be bound to the exam package',
  'seb-not-specified': 'SEB is required but the exam package does not specify SEB',
};

/**
 * SEB が `SafeExamBrowser.security.configKey` で返す値: `SHA-256(fragment を除いた URL + Config Key)` の小文字 16 進。
 * 実機 (macOS の SEB 3.7.2) で確かめた式 (ADR-0064)。
 */
function sebConfigKeyHash(url: string, configKey: string): string {
  const fragment = url.indexOf('#');
  return iterateSha256HexSync((fragment === -1 ? url : url.slice(0, fragment)) + configKey, 1);
}

function matchCodeOf(evidence: Omit<EvaluatedSebEvidence, 'status' | 'code'>): SebMatchCode {
  if (evidence.absentEventIndexes.length > 0) return 'seb-opened-outside';
  if (evidence.mismatchedEventIndexes.length > 0) return 'seb-config-key-mismatch';
  if (evidence.matchedEventIndexes.length === 0) return 'seb-not-recorded';
  return 'seb-match';
}

/**
 * 検証を通った proof から SEB の記録を取り出す (純関数)。整合性が通らなかった proof と、検査を実施していない proof は null:
 * 記録の中身を信用できないので、何も言わない。
 */
export function collectSebRecords({ verification, integrityValid, events }: SebRecordsInput): SebRecords | null {
  const { support, detail } = verification;
  // 検査を実施していない proof (対応していない版・上限・中断) も integrityValid は false
  if (!integrityValid || support.spec === undefined) return null;
  if (!SPEC_RECORDS_SEB[support.spec]) return { recordedBySpec: false };
  if (!detail || !('sebAttestations' in detail) || detail.sebAttestations === null) return null;
  const { verifiedEventIndexes, untrustedEnvironmentEventIndexes } = detail.sebAttestations;
  return {
    recordedBySpec: true,
    attestations: verifiedEventIndexes.map((eventIndex) => {
      const { url, configKeyHash } = (events[eventIndex]!.data as unknown as { payload: SebAttestationPayloadV1 })
        .payload;
      return { eventIndex, url, configKeyHash };
    }),
    absentEventIndexes: events.flatMap((event, index) => (event.type === 'sebAbsent' ? [index] : [])),
    untrustedEnvironmentEventIndexes: [...untrustedEnvironmentEventIndexes],
  };
}

function matchRecords(
  records: Extract<SebRecords, { recordedBySpec: true }>,
  configKeys: readonly string[]
): EvaluatedSebEvidence {
  const matched: number[] = [];
  const mismatched: number[] = [];
  for (const { eventIndex, url, configKeyHash } of records.attestations) {
    const matches = configKeys.some((key) => sebConfigKeyHash(url, key) === configKeyHash);
    (matches ? matched : mismatched).push(eventIndex);
  }
  const indexes = {
    matchedEventIndexes: matched,
    mismatchedEventIndexes: mismatched,
    absentEventIndexes: [...records.absentEventIndexes],
    untrustedEnvironmentEventIndexes: [...records.untrustedEnvironmentEventIndexes],
  };
  return { status: 'evaluated', code: matchCodeOf(indexes), ...indexes };
}

/**
 * SEB の記録を、問題パッケージの Config Key と照合する (純関数)。記録を取り出せない proof (`collectSebRecords` が null) は null
 */
export function summarizeSebEvidence(input: SebEvidenceInput): SebEvidence | null {
  const records = collectSebRecords(input);
  if (!records) return null;
  if (!records.recordedBySpec) return { status: 'not-applicable', code: 'seb-unsupported-spec' };
  if (!input.examPackageProvided) return { status: 'not-applicable', code: 'seb-package-not-provided' };
  const { detail } = input.verification;
  const seb = detail && 'sebAttestations' in detail ? detail.examBinding?.seb : undefined;
  if (seb === undefined) return { status: 'not-applicable', code: 'seb-binding-not-verified' };
  if (seb === null) return { status: 'not-applicable', code: 'seb-not-specified' };
  return matchRecords(records, seb.configKeys);
}

/** 授業・課題の作業スペースの URL (`[/seb]/w/class/<classId>/<設定>`。ADR-0062) の classId。その形でなければ null */
function classIdOfUrl(url: string): string | null {
  try {
    const encoded = /^(?:\/seb)?\/w\/class\/([^/]+)\//i.exec(new URL(url).pathname)?.[1];
    return encoded === undefined ? null : decodeURIComponent(encoded);
  } catch {
    return null;
  }
}

/**
 * SEB の記録を、授業・課題の配布物 (`.tcclass`) の Config Key と照合する (純関数。#1639)。`check` は同じ proof の
 * `checkClassAttachments` の結果で、どの配布物の答案かはそこから決める。
 *
 * どの問題の答案か分からない proof (`unidentified`。雛形も教材も無い問題と、学生が足したタブ) も照合する (指定は配布物に
 * 1 つで、問題によらない。補助の照合と同じ)。ただし、記録の URL が別の classId の作業スペースなら、別の配布物の答案とする。
 */
export function summarizeClassSebEvidence(
  records: SebRecords | null,
  check: Pick<ClassAttachmentCheck, 'code'>,
  classPackage: AnyClassPackage
): ClassSebEvidence | null {
  if (!records) return null;
  if (!('seb' in classPackage)) return { status: 'not-applicable', code: 'seb-not-specified' };
  if (!records.recordedBySpec) return { status: 'not-applicable', code: 'seb-unsupported-spec' };
  const recordedInOtherClass = records.attestations.some(({ url }) => {
    const classId = classIdOfUrl(url);
    return classId !== null && classId !== classPackage.classId;
  });
  if (check.code === 'problem-mismatch' || (check.code === 'unidentified' && recordedInOtherClass)) {
    return { status: 'not-applicable', code: 'seb-other-package' };
  }
  return matchRecords(records, classPackage.seb.configKeys);
}

/** `checkClassAttachments` の結果に、SEB の照合の結果を添える (検証 Web と verify-cli が、検証の後に通る) */
export function withClassSebEvidence(
  check: ClassAttachmentCheck,
  records: SebRecords | null,
  classPackage: AnyClassPackage
): ClassAttachmentCheck {
  const seb = summarizeClassSebEvidence(records, check, classPackage);
  return seb ? { ...check, seb } : check;
}

/** SEB の要件を立てたか。 */
export function hasSebPolicy(policy: SebPolicy): boolean {
  return policy.requireSeb === true;
}

/** SEB の要件の違反を返す (純関数)。一致以外は、照合の対象外も含めてすべて違反で、code が理由になる。 */
export function evaluateSebPolicy(evidence: SebEvidence, policy: SebPolicy): AcceptancePolicyViolation[] {
  if (!hasSebPolicy(policy) || evidence.code === 'seb-match') return [];
  return [{ code: evidence.code, message: SEB_VIOLATION_MESSAGES[evidence.code] }];
}

/**
 * 受理ポリシーの結果に SEB の要件を合流させる。要件を立てなければ `policy` をそのまま返す (結果の形を変えない)。
 * 受理ポリシーを評価していない proof (`policy.evaluated: false`) では違反を足さない (ADR-0043 決定 3)。
 * 評価した proof なのに `evidence` が無ければ、fail-closed で投げる。
 */
export function applySebPolicy(
  policy: AcceptancePolicyResult,
  evidence: SebEvidence | null,
  requirements: SebPolicy
): AcceptancePolicyResult {
  if (!hasSebPolicy(requirements)) return policy;
  const sebApplied = { requireSeb: true };
  if (!policy.evaluated) return { ...policy, sebApplied };
  if (!evidence) throw new Error('SEB evidence is required to evaluate the SEB policy');
  return { ...policy, sebApplied, violations: [...policy.violations, ...evaluateSebPolicy(evidence, requirements)] };
}
