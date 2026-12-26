/**
 * 試験の入力条件 (外からの貼り付けの許可・禁止と、切る補助) と、証明の記録の照合、その opt-in の受理要件
 * (#1324、ADR-1017 決定 5、system-spec §6.4)。
 *
 * 検証 Web と verify-cli が同じ結果を出すための純関数で、**照合するのはここだけ** (`sebEvidence.ts` と同じ形)。受理に使うのは
 * 採点者が verify-cli の `--require-input-conditions` を立てたときだけで、Web は表示だけ。
 *
 * 守ること:
 * - **材料は検証を通った値だけ**: 記録は整合性を通った proof のもの、条件は束縛の検査をすべて通った問題パッケージのもの
 *   (`detail.examBinding.input`)。渡されただけのパッケージの値は使わない
 * - **`insertReplacementText` だけでは数えない**: 音声入力・単語予測・補完も同じ種類で残り、支援技術の利用者を違反にしてしまう。
 *   プロセス要約の `externalInputCount` はこれを含むので使わない
 * - **記録があることまでしか言わない**: 不正の認定ではない (貼り付けの検出が働かず拒めなかったときも、記録は残る)
 */

import type {
  AcceptancePolicyResult,
  AcceptancePolicyViolation,
  InputConditionsPolicy,
  InputConditionsViolationCode,
} from './acceptancePolicy.js';
import type { SpecId, SpecVerificationResult } from './specs/types.js';
import type { StoredEvent } from './types/proof.js';
import { checkTypingAssist, type TypingAssistCheck } from './typingAssist.js';
import { normalizeEol, pasteRecordOf } from './typingProof/pasteRecords.js';
import { SessionProvenanceLedger, hashedEditOf, insertedCharCount } from './typingProof/structuralEdit.js';

/** 貼り付けとドロップの照合の結果 */
export type ExternalInputCode =
  /** 禁止で、外部入力の記録が無い */
  | 'external-input-none'
  /** 禁止で、外部入力の記録がある */
  | 'external-input-recorded'
  /** 出題者が許可した */
  | 'external-input-allowed'
  /** 出題者が指定していない */
  | 'external-input-not-specified';

export interface ExternalInputCheck {
  code: ExternalInputCode;
  /** 禁止のときだけ: 外部入力の記録 (操作 1 回につき 1 つ。記録の順) */
  eventIndexes: number[];
  /**
   * 禁止のときだけ: 答案の中の貼り付けという記録はあるが、この証明だけでは元のコピーを確かめられないもの。別のタブ (別の問題)
   * からコピーすると、正直な記録でもこの形になるので、外部入力には数えない
   */
  unconfirmedInternalPastes: number[];
}

/** 照合できない理由。並びは優先順 */
export type InputConditionsNotApplicableCode =
  /** 入力条件に要る記録を持たない仕様の proof (typing-proof@2 でない) */
  | 'input-unsupported-spec'
  /** 問題パッケージを渡されていない */
  | 'input-package-not-provided'
  /** 渡された問題パッケージへの束縛を確かめられていない (検査に落ちた・proof に試験の束縛が無い) */
  | 'input-binding-not-verified';

export interface EvaluatedInputConditions {
  status: 'evaluated';
  externalInput: ExternalInputCheck;
  assist: TypingAssistCheck;
}

export type InputConditionsEvidence =
  | EvaluatedInputConditions
  | { status: 'not-applicable'; code: InputConditionsNotApplicableCode };

export interface InputConditionsEvidenceInput {
  /** `verifyProofBySpec` の結果 */
  verification: SpecVerificationResult;
  /** 整合性が通ったか (`projectSpecResult` の `result.integrityValid`。問題束縛の失敗は含まない) */
  integrityValid: boolean;
  /** 検証器に問題パッケージを渡したか */
  examPackageProvided: boolean;
  /** 検証した proof のイベント */
  events: readonly StoredEvent[];
}

/** 仕様が、照合に要る記録 (編集の原因と補助の宣言) を持つか。仕様を足して書き忘れると tsc が落ちる */
const SPEC_RECORDS_INPUT_CONDITIONS: Readonly<Record<SpecId, boolean>> = {
  'legacy-typing-proof@1.2.0': false,
  'typing-proof@2': true,
};

/** 違反の文。固定の英文で、proof 由来の値を含まない */
export const INPUT_CONDITIONS_VIOLATION_MESSAGES: Readonly<Record<InputConditionsViolationCode, string>> = {
  'external-input-recorded':
    'Input conditions are required but the proof records text pasted or dropped from outside, which the exam package does not allow',
  'assist-differs':
    'Input conditions are required but the proof records typing aids as on that the exam package turns off',
  'assist-declaration-missing':
    'Input conditions are required but the proof does not record that the typing aids were off in every check',
  'input-unsupported-spec': 'Input conditions are required but the spec of this proof does not record them',
  'input-package-not-provided': 'Input conditions are required but no exam package was provided to compare with',
  'input-binding-not-verified':
    'Input conditions are required but the proof is not verified to be bound to the exam package',
};

type PasteAction = 'paste' | 'drop';

/** 本文に文字を入れた 1 回の操作 (同じ番号の編集。複数カーソルの貼り付けや「すべて置換」は編集が複数になる) */
interface InsertOperation {
  eventIndex: number;
  group: number;
  /** 外からの文字列が入る原因。それ以外の原因は null */
  action: PasteAction | 'replace' | null;
  texts: string[];
}

function operationOf(event: StoredEvent, eventIndex: number): InsertOperation | null {
  const edit = event.type === 'contentChange' ? hashedEditOf(event) : null;
  if (!edit || insertedCharCount(event) === 0) return null;
  const external = edit.replacementSource === 'pasted' || edit.replacementSource === 'mixed';
  return {
    eventIndex,
    group: edit.group,
    action: edit.kind === 'paste' || edit.kind === 'drop' ? edit.kind : external ? 'replace' : null,
    texts: [event.data as string],
  };
}

/** 内部の貼り付けの記録が、この操作のものか。複数行をカーソルの数だけ分けて貼ると、1 行ずつの編集になる */
function insertsPastedText(operation: InsertOperation, pasted: string): boolean {
  const texts = operation.texts.map(normalizeEol);
  if (texts.every((text) => text === pasted)) return true;
  return [...texts].sort().join('\n') === pasted.split('\n').sort().join('\n');
}

/** 貼った文字列が、この証明の本文か検証済みのコピーにあるか。クリップボードと本文で改行が違うことがある */
function isConfirmed(ledger: SessionProvenanceLedger, text: string): boolean {
  const lf = normalizeEol(text);
  return [text, lf, lf.replace(/\n/g, '\r\n')].some((candidate) => ledger.isSessionDerived(candidate));
}

/**
 * 外部入力の記録を数える。数えるのは、`externalInput`、内部の貼り付けの記録と結び付かない貼り付け・ドロップの編集、外からの
 * 文字列での置換 (ADR-1017 決定 5)。`externalInput` と、それが入れた編集は 1 回に数える。
 *
 * editor は貼り付けの記録を先に、本文の編集を後に残す。記録と編集を結ぶのは、間にほかの文字の挿入が無いときだけ。
 */
function collectExternalInput(events: readonly StoredEvent[]): Omit<ExternalInputCheck, 'code'> {
  const eventIndexes: number[] = [];
  const unconfirmedInternalPastes: number[] = [];
  const ledger = new SessionProvenanceLedger();
  /** まだ編集と結び付いていない、直前の貼り付けの記録 */
  let pending: { action: PasteAction; internalText: string | null } | null = null;
  let operation: InsertOperation | null = null;

  const close = () => {
    const closing = operation;
    const record = pending;
    operation = null;
    if (!closing) return;
    pending = null;
    if (closing.action === null) return;
    if (record?.internalText === null) {
      // 別のタブで貼った文字列での置換も、`externalInput` (貼り付け) が先に残る (#1195)
      if (record.action === (closing.action === 'drop' ? 'drop' : 'paste')) return;
    } else if (record && closing.action === 'paste' && insertsPastedText(closing, record.internalText)) {
      return;
    }
    eventIndexes.push(closing.eventIndex);
  };

  for (const [eventIndex, event] of events.entries()) {
    const record = pasteRecordOf(event);
    if (record) {
      close();
      if (record.internal) {
        if (!isConfirmed(ledger, event.data as string)) unconfirmedInternalPastes.push(eventIndex);
        pending = { action: 'paste', internalText: record.text };
      } else {
        eventIndexes.push(eventIndex);
        pending = { action: event.inputType === 'insertFromDrop' ? 'drop' : 'paste', internalText: null };
      }
    } else {
      const next = operationOf(event, eventIndex);
      if (next && operation && next.group === operation.group && next.action === operation.action) {
        operation.texts.push(...next.texts);
      } else if (next) {
        close();
        operation = next;
      }
    }
    ledger.checkAndApply(event);
  }
  close();
  return { eventIndexes, unconfirmedInternalPastes };
}

function checkExternalInput(setting: 'allow' | 'deny' | null, events: readonly StoredEvent[]): ExternalInputCheck {
  if (setting !== 'deny') {
    const code = setting === 'allow' ? 'external-input-allowed' : 'external-input-not-specified';
    return { code, eventIndexes: [], unconfirmedInternalPastes: [] };
  }
  const records = collectExternalInput(events);
  return { code: records.eventIndexes.length > 0 ? 'external-input-recorded' : 'external-input-none', ...records };
}

/**
 * 出題者の指定した入力条件を、証明の記録と照合する (純関数)。整合性が通らなかった proof と、検査を実施していない proof は
 * null: 記録の中身を信用できないので、何も言わない。
 */
export function summarizeInputConditions(input: InputConditionsEvidenceInput): InputConditionsEvidence | null {
  const { verification, integrityValid, examPackageProvided, events } = input;
  const { support, detail } = verification;
  // 検査を実施していない proof (対応していない版・上限・中断) も integrityValid は false
  if (!integrityValid || support.spec === undefined) return null;
  if (!SPEC_RECORDS_INPUT_CONDITIONS[support.spec]) {
    return { status: 'not-applicable', code: 'input-unsupported-spec' };
  }
  if (!examPackageProvided) return { status: 'not-applicable', code: 'input-package-not-provided' };
  const conditions = detail && 'sebAttestations' in detail ? detail.examBinding?.input : undefined;
  if (conditions === undefined) return { status: 'not-applicable', code: 'input-binding-not-verified' };
  return {
    status: 'evaluated',
    externalInput: checkExternalInput(conditions?.externalText ?? null, events),
    assist: checkTypingAssist(conditions?.assist, events),
  };
}

/** 入力条件の要件を立てたか。 */
export function hasInputConditionsPolicy(policy: InputConditionsPolicy): boolean {
  return policy.requireInputConditions === true;
}

/**
 * 入力条件の要件の違反を返す (純関数)。照合できなかったことも違反にする。「指定なし」と「許可」は、破る条件が無いので違反に
 * しない (SEB の要件との違い)。
 */
export function evaluateInputConditionsPolicy(
  evidence: InputConditionsEvidence,
  policy: InputConditionsPolicy
): AcceptancePolicyViolation[] {
  if (!hasInputConditionsPolicy(policy)) return [];
  const violation = (code: InputConditionsViolationCode): AcceptancePolicyViolation => ({
    code,
    message: INPUT_CONDITIONS_VIOLATION_MESSAGES[code],
  });
  if (evidence.status === 'not-applicable') return [violation(evidence.code)];
  const { externalInput, assist } = evidence;
  return [
    ...(externalInput.code === 'external-input-recorded' ? [violation(externalInput.code)] : []),
    ...(assist.code === 'assist-differs' || assist.code === 'assist-declaration-missing'
      ? [violation(assist.code)]
      : []),
  ];
}

/**
 * 受理ポリシーの結果に入力条件の要件を合流させる。要件を立てなければ `policy` をそのまま返す (結果の形を変えない)。
 * 受理ポリシーを評価していない proof (`policy.evaluated: false`) では違反を足さない (ADR-0043 決定 3)。
 * 評価した proof なのに `evidence` が無ければ、fail-closed で投げる。
 */
export function applyInputConditionsPolicy(
  policy: AcceptancePolicyResult,
  evidence: InputConditionsEvidence | null,
  requirements: InputConditionsPolicy
): AcceptancePolicyResult {
  if (!hasInputConditionsPolicy(requirements)) return policy;
  const inputConditionsApplied = { requireInputConditions: true };
  if (!policy.evaluated) return { ...policy, inputConditionsApplied };
  if (!evidence) throw new Error('Input conditions evidence is required to evaluate the input conditions policy');
  return {
    ...policy,
    inputConditionsApplied,
    violations: [...policy.violations, ...evaluateInputConditionsPolicy(evidence, requirements)],
  };
}
