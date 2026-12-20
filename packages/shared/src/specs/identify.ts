/**
 * 入力から検証器を 1 つだけ選ぶ (#809 / ADR-0053 §2)。
 *
 * 選び方は**静的な registry への完全一致だけ**。大小比較や「同じ major だから」で対応済みにしない。
 * 1.0.0・1.1.0 は、当時の出力を固定したファイルが無く、元の規則で検証できていると確かめられないので
 * `unsupported` を返す (2026-11-20 メンテナ決定)。公式 Web / CLI はすべての proof をこの識別で受けるので、
 * これらの版を受理しない (#995)。版の判定はこの registry だけが行う (`verifyProofFile` の入口にあった、下限と major の
 * 比較で受理する従来のゲートは #1034 で撤去した)。
 *
 * 新形式 (`kind` + `specVersion`) は `typing-proof@1` (#914) と `typing-proof@2` (#1141) を登録する。識別子が合っても構造が
 * その仕様の形 (system-spec §5.3) でなければ `malformed` で、ほかの版の検証器へは落とさない。
 */

import { parseVersionStrict } from '../version.js';
import {
  verifyEventArrayStructure,
  verifyEventArrayStructureWithoutPosw,
  type EventArrayStructureResult,
} from '../verification.js';
import { LEGACY_1_2_0_EVENT_TYPES, TYPING_PROOF_V1_EVENT_TYPES, TYPING_PROOF_V2_EVENT_TYPES } from './eventTypes.js';
import { isPlainObjectV1 } from './typingProofV1/canonical.js';
import { EXAM_PACKAGE_SPEC_V1, PROOF_MODES_V1, TYPING_PROOF_SPEC_V1 } from './typingProofV1/constants.js';
import { validateFinalHashInputV1 } from './typingProofV1/formulas.js';
import { EXAM_PACKAGE_SPEC_V2, TYPING_PROOF_SPEC_V2 } from './typingProofV2/constants.js';
import type { SpecDeclaredIdentifier, SpecId, SpecSupport } from './types.js';

/** legacy の `version` → 仕様。キーは `MAJOR.MINOR.PATCH` の完全一致 */
const LEGACY_PROOF_SPECS: ReadonlyMap<string, SpecId> = new Map([['1.2.0', 'legacy-typing-proof@1.2.0']]);

/**
 * 新形式 (`kind` + 整数 `specVersion`。#810) → 仕様。キーは `${kind}@${specVersion}`。
 * 登録は `typing-proof@1` (#914) と `typing-proof@2` (#1141)。それ以外の正しい形の識別子は `unsupported`。
 */
const KIND_SPECS: ReadonlyMap<string, SpecId> = new Map<string, SpecId>([
  [TYPING_PROOF_SPEC_V1, 'typing-proof@1'],
  [TYPING_PROOF_SPEC_V2, 'typing-proof@2'],
]);

/** 仕様ごとの構造の検査。登録した仕様には必ず 1 つある */
const STRUCTURE_CHECKS: Readonly<Record<SpecId, (input: Record<string, unknown>) => boolean>> = {
  'legacy-typing-proof@1.2.0': (input) => isLegacyTypingProofStructure(input),
  'typing-proof@1': (input) => isTypingProofV1Structure(input),
  'typing-proof@2': (input) => isTypingProofV2Structure(input),
};

/** 仕様ごとのイベント配列の構造検査 (PoSW の無い仕様だけが `posw` を要求しない) */
const EVENT_ARRAY_CHECKS: Readonly<Record<SpecId, (events: unknown) => EventArrayStructureResult>> = {
  'legacy-typing-proof@1.2.0': verifyEventArrayStructure,
  'typing-proof@1': verifyEventArrayStructure,
  'typing-proof@2': verifyEventArrayStructureWithoutPosw,
};

const LEGACY_EVENT_TYPES: ReadonlySet<string> = new Set(LEGACY_1_2_0_EVENT_TYPES);
const V1_EVENT_TYPES: ReadonlySet<string> = new Set(TYPING_PROOF_V1_EVENT_TYPES);
const V2_EVENT_TYPES: ReadonlySet<string> = new Set(TYPING_PROOF_V2_EVENT_TYPES);

/** 結果に載せてよい `kind` の文字種 (不変条件 11。生の文字列を載せない) */
const KIND_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 新形式の `specVersion` として受ける値 (1 以上の安全な整数) */
function isSpecVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

/** 新形式の識別子 (`kind`・`specVersion`) のうち、形の正しいものだけを取り出す */
function declaredKindOf(input: Record<string, unknown>): SpecDeclaredIdentifier {
  const { kind, specVersion } = input;
  const declared: SpecDeclaredIdentifier = {};
  if (typeof kind === 'string' && KIND_PATTERN.test(kind)) declared.kind = kind;
  if (isSpecVersion(specVersion)) declared.specVersion = specVersion;
  return declared;
}

/** 形の正しい識別子に完全一致する登録済みの仕様 (片方でも欠けていれば、登録に無い) */
function registeredKindSpec(declared: SpecDeclaredIdentifier): SpecId | undefined {
  return KIND_SPECS.get(`${declared.kind}@${declared.specVersion}`);
}

/** 新形式の識別子 (`kind` / `specVersion` のどちらかのキーを持つ入力) を識別する */
function identifyKind(input: Record<string, unknown>): SpecSupport {
  const declared = declaredKindOf(input);
  if (declared.kind === undefined || declared.specVersion === undefined) {
    return { status: 'malformed', declared, code: 'kind-malformed' };
  }
  const spec = registeredKindSpec(declared);
  if (!spec) return { status: 'unsupported', declared, code: 'kind-not-registered' };
  if (!STRUCTURE_CHECKS[spec](input)) return { status: 'malformed', declared, code: 'structure-invalid' };
  return { status: 'supported', spec, declared };
}

/** `undefined` / `null` か、object であること */
function isAbsentOrObject(value: unknown): boolean {
  return value === undefined || value === null || isPlainObject(value);
}

/** events がどれも、その仕様が許す型か (`verifyEventArrayStructure` を通った後で呼ぶ) */
function eventTypesAllowed(events: readonly unknown[], allowed: ReadonlySet<string>): boolean {
  return events.every((event) => allowed.has((event as { type: string }).type));
}

/**
 * legacy 1.2.0 の検証器 (`verifyProofFile`) に渡せる構造か。中身の正しさ (ハッシュ・署名) は見ない。
 *
 * 見るのは、既存の検証器が欠けていると `Typing proof metadata is missing` などで落とす値と、
 * 型が違うと検証の途中で例外になる値:
 * - `typingProofHash` (文字列)・`typingProofData` (object、`metadata` も object)・`content` (文字列)
 * - `proof.events` (`verifyEventArrayStructure`。#221) と、どの型も `LEGACY_1_2_0_EVENT_TYPES` にあること (#914)
 * - `checkpoints` (配列、要素は object、`signature` があれば `payload` を持つ object)
 * - `sessionStartToken` (あれば `payload` を持つ object)・`exam`・`fingerprint` (あれば object)
 */
export function isLegacyTypingProofStructure(input: Record<string, unknown>): boolean {
  if (typeof input.typingProofHash !== 'string') return false;
  const data = input.typingProofData;
  if (!isPlainObject(data) || !isPlainObject(data.metadata)) return false;
  if (typeof input.content !== 'string') return false;
  const proof = input.proof;
  if (!isPlainObject(proof) || !verifyEventArrayStructure(proof.events).valid) return false;
  // legacy 1.2.0 に無いイベント型 (`languageSet` など、後の仕様で足した型) を持つ proof は 1.2.0 の proof ではない (#914)
  if (!eventTypesAllowed(proof.events as unknown[], LEGACY_EVENT_TYPES)) return false;

  const checkpoints = input.checkpoints;
  if (checkpoints !== undefined) {
    if (!Array.isArray(checkpoints)) return false;
    for (const cp of checkpoints) {
      if (!isPlainObject(cp)) return false;
      const signature = cp.signature;
      if (!isAbsentOrObject(signature)) return false;
      if (isPlainObject(signature) && !isPlainObject(signature.payload)) return false;
    }
  }

  const token = input.sessionStartToken;
  if (!isAbsentOrObject(token)) return false;
  if (isPlainObject(token) && !isPlainObject(token.payload)) return false;

  return isAbsentOrObject(input.exam) && isAbsentOrObject(input.fingerprint);
}

/** キー集合が `required` をすべて持ち、`required` と `optional` 以外を持たないか (値が undefined のキーは無いものとみなす) */
function hasKeys(obj: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  const allowed = new Set([...required, ...optional]);
  for (const [key, value] of Object.entries(obj)) {
    if (!allowed.has(key) || value === undefined) return false;
  }
  return required.every((key) => Object.hasOwn(obj, key));
}

// typing-proof@1 と @2 で共通のキー集合 (system-spec §5.3)
const V1_TOP_REQUIRED = [
  'kind',
  'specVersion',
  'mode',
  'language',
  'fingerprint',
  'typingProofHash',
  'typingProofData',
  'proof',
  'content',
] as const;
const V1_TOP_OPTIONAL = ['filename', 'metadata', 'checkpoints', 'sessionStartToken', 'exam'] as const;
const V1_PROOF_KEYS = ['totalEvents', 'finalHash', 'startTime', 'endTime', 'events'] as const;
const V1_EXAM_KEYS = [
  'packageSpec',
  'examId',
  'problemId',
  'variant',
  'packageHash',
  'problemContentHash',
  'startToken',
] as const;

const isFiniteNumber = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value);

/** signed envelope (token・署名 cp) として検証器に渡せるか: object で、`payload` も object */
function isEnvelopeShape(value: unknown): boolean {
  return isPlainObjectV1(value) && isPlainObjectV1(value.payload);
}

/** 新仕様の proof の構造のうち、版で違うもの */
interface TypingProofStructureRules {
  spec: 'typing-proof@1' | 'typing-proof@2';
  eventTypes: ReadonlySet<string>;
  examPackageSpec: string;
}

/** typing-proof@1 の検証器に渡せる構造か */
export function isTypingProofV1Structure(input: Record<string, unknown>): boolean {
  return isTypingProofStructure(input, {
    spec: 'typing-proof@1',
    eventTypes: V1_EVENT_TYPES,
    examPackageSpec: EXAM_PACKAGE_SPEC_V1,
  });
}

/**
 * typing-proof@2 の検証器に渡せる構造か (#1141)。イベントが `posw` を持つことも、`edit` や `data` の形も、ここでは見ない
 * (event の hash の計算が拒否し、チェーンの失敗になる)
 */
export function isTypingProofV2Structure(input: Record<string, unknown>): boolean {
  return isTypingProofStructure(input, {
    spec: 'typing-proof@2',
    eventTypes: V2_EVENT_TYPES,
    examPackageSpec: EXAM_PACKAGE_SPEC_V2,
  });
}

/**
 * 新仕様の検証器に渡せる構造か (system-spec §5.3)。中身の正しさ (hash・署名・照合値) は見ない。
 *
 * - 最上位・`typingProofData`・`proof`・`exam` のキー集合は完全一致 (未知のキーを許さない)。任意は
 *   `filename`・`metadata`・`checkpoints`・`sessionStartToken`・`exam` だけ (`fingerprint` は必須。root に入る
 *   fingerprintHash を components から再計算して照合するため)
 * - `mode` は値域 (`PROOF_MODES_V1`) の中、`language`・`content`・`typingProofHash` は文字列
 * - `typingProofData` は最終 hash の入力の形 (`validateFinalHashInputV1`)
 * - `proof.events` はその仕様のイベント配列の構造検査 (`EVENT_ARRAY_CHECKS`) を通り、どの型もその仕様の一覧にある
 * - `exam.packageSpec` は、その仕様が組める問題パッケージの版
 * - `exam` と `sessionStartToken` は同居しない (root の anchor は 1 つ。legacy のように token を黙って無視しない)
 * - `checkpoints` は object の配列。`signature` があれば envelope の形、`sessionStartToken` も envelope の形
 */
function isTypingProofStructure(input: Record<string, unknown>, rules: TypingProofStructureRules): boolean {
  if (!hasKeys(input, V1_TOP_REQUIRED, V1_TOP_OPTIONAL)) return false;
  if (!(PROOF_MODES_V1 as readonly unknown[]).includes(input.mode)) return false;
  if (typeof input.language !== 'string' || typeof input.content !== 'string') return false;
  if (typeof input.typingProofHash !== 'string') return false;
  if (input.filename !== undefined && typeof input.filename !== 'string') return false;
  if (input.metadata !== undefined && !isPlainObjectV1(input.metadata)) return false;

  try {
    validateFinalHashInputV1(input.typingProofData);
  } catch {
    return false;
  }

  const proof = input.proof;
  if (!isPlainObjectV1(proof) || !hasKeys(proof, V1_PROOF_KEYS)) return false;
  if (typeof proof.finalHash !== 'string' || !isFiniteNumber(proof.totalEvents)) return false;
  if (!isFiniteNumber(proof.startTime) || !isFiniteNumber(proof.endTime)) return false;
  if (!EVENT_ARRAY_CHECKS[rules.spec](proof.events).valid) return false;
  if (!eventTypesAllowed(proof.events as unknown[], rules.eventTypes)) return false;

  const fingerprint = input.fingerprint;
  if (!isPlainObjectV1(fingerprint) || typeof fingerprint.hash !== 'string') return false;
  if (!isPlainObjectV1(fingerprint.components)) return false;

  const checkpoints = input.checkpoints;
  if (checkpoints !== undefined) {
    if (!Array.isArray(checkpoints)) return false;
    for (const cp of checkpoints) {
      if (!isPlainObjectV1(cp)) return false;
      if (cp.signature !== undefined && !isEnvelopeShape(cp.signature)) return false;
    }
  }

  const token = input.sessionStartToken;
  if (token !== undefined && !isEnvelopeShape(token)) return false;

  const exam = input.exam;
  if (exam !== undefined) {
    if (token !== undefined) return false;
    if (!isPlainObjectV1(exam) || !hasKeys(exam, V1_EXAM_KEYS)) return false;
    if (exam.packageSpec !== rules.examPackageSpec) return false;
    for (const key of ['examId', 'problemId', 'packageHash', 'problemContentHash', 'startToken']) {
      if (typeof exam[key] !== 'string') return false;
    }
    if (exam.variant !== null && typeof exam.variant !== 'string') return false;
  }
  return true;
}

/**
 * 入力を識別する。返す `support` は結果にそのまま載る。
 *
 * - object でない → `malformed`
 * - `kind` か `specVersion` のキーを持つ → 新形式の識別子として扱う (`version` と同居していても legacy へ落とさない)。
 *   registry にある (`typing-proof@1` と `typing-proof@2`) なら、構造が合えば `supported`、合わなければ `malformed`
 * - `version` が無い・`MAJOR.MINOR.PATCH` でない → `malformed`
 * - `version` が registry にある (いまは `1.2.0` だけ) → 構造が合えば `supported`、合わなければ `malformed`
 * - それ以外の正しい形の版 → `unsupported`
 */
export function identifyProofSpec(input: unknown): SpecSupport {
  if (!isPlainObject(input)) {
    return { status: 'malformed', code: 'not-an-object' };
  }
  if (Object.hasOwn(input, 'kind') || Object.hasOwn(input, 'specVersion')) {
    return identifyKind(input);
  }
  if (!Object.hasOwn(input, 'version')) {
    return { status: 'malformed', code: 'version-missing' };
  }
  const parsed = parseVersionStrict(input.version);
  if (!parsed) {
    return { status: 'malformed', code: 'version-malformed' };
  }
  // 結果に載せるのは parse できた数字から組み直した値だけ (入力の文字列そのものは載せない)
  const declared: SpecDeclaredIdentifier = { version: `${parsed.major}.${parsed.minor}.${parsed.patch}` };
  const spec = LEGACY_PROOF_SPECS.get(declared.version as string);
  if (!spec) {
    return { status: 'unsupported', declared, code: 'version-not-registered' };
  }
  if (!STRUCTURE_CHECKS[spec](input)) {
    return { status: 'malformed', declared, code: 'structure-invalid' };
  }
  return { status: 'supported', spec, declared };
}

/**
 * 入力の `proof.events` が、入力の名乗る仕様のイベントの配列として読める形か。表示・統計が events を使ってよいかを決めるための
 * 検査で、入力が `supported` かどうかには依らない (未対応・構造不正の入力も、読める events は表示する)。
 * 新形式の登録済みの仕様を名乗らない入力は、legacy と同じ検査をする。
 */
export function verifyDeclaredEventArrayStructure(input: unknown): EventArrayStructureResult {
  const source = isPlainObject(input) ? input : {};
  const spec = registeredKindSpec(declaredKindOf(source)) ?? 'legacy-typing-proof@1.2.0';
  return EVENT_ARRAY_CHECKS[spec](isPlainObject(source.proof) ? source.proof.events : undefined);
}
