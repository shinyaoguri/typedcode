/**
 * `exam-package@2` の署名 core と packageHash (#1172、ADR-0069 決定 7、ADR-1017、system-spec §4.12)。
 *
 * core は `exam-package@1` の項目に SEB の指定 `seb` と入力条件 `input` を足し、`specVersion` を 2 にしたもの。
 * `packageHash = H("typedcode:exam-package@2:core", core)`、署名の対象は `UTF-8(C(core))`。どちらも暗号化しない側に置くので、
 * 監督コードを入れる前に読める。書き換えは出題者の署名が防ぐので、使う前に署名を検証すること。
 * 共通の項目の検査と署名の式は `@1` のもの (`typingProofV1/examPackage.ts`) を使う。
 *
 * 形は固定ベクタ `__tests__/fixtures/spec-vectors/exam-package-2/` (作り直さない) で凍結した (#1402)。変えるなら新しい specVersion を割り当てる。
 */

import { SHA256_HEX_V1 } from '../typingProofV1/constants.js';
import { SpecV1Error } from '../typingProofV1/errors.js';
import { requireExamPackageCore, type ExamPackageCoreV1 } from '../typingProofV1/examPackage.js';
import { taggedHashV1 } from '../typingProofV1/formulas.js';
import { requireExactKeys, requirePattern, requirePlainObject } from '../typingProofV1/inputChecks.js';
import { signCanonicalV1, verifyCanonicalSignatureV1 } from '../typingProofV1/signatures.js';
import {
  EXAM_PACKAGE_ASSIST_KEYS_V2,
  EXAM_PACKAGE_CORE_KEYS_V2,
  EXAM_PACKAGE_EXTERNAL_TEXT_V2,
  EXAM_PACKAGE_INPUT_KEYS_V2,
  EXAM_PACKAGE_SEB_KEYS_V2,
  MAX_SEB_CONFIG_KEYS_V2,
  SPEC_V2_TAGS,
  SPEC_VERSION_V2,
} from './constants.js';

/** SEB の指定。受験に使ってよい SEB の設定を、Config Key (64 桁の小文字 hex) で列挙する */
export interface ExamPackageSebV2 {
  configKeys: string[];
}

/** 入力の補助の指定。`true` は今と同じ、`false` は切る (弱めることだけができる。今より強い補助の値は無い) */
export type ExamPackageAssistV2 = Record<(typeof EXAM_PACKAGE_ASSIST_KEYS_V2)[number], boolean>;

/** 入力条件 (ADR-1017)。どちらも null の組は作れない (何も指定しないなら `input` を null にする) */
export interface ExamPackageInputV2 {
  /** 外部からの貼り付けとドロップ。null は指定なし */
  externalText: (typeof EXAM_PACKAGE_EXTERNAL_TEXT_V2)[number] | null;
  /** 入力の補助。null は指定なし */
  assist: ExamPackageAssistV2 | null;
}

export type ExamPackageCoreV2 = Omit<ExamPackageCoreV1, 'specVersion'> & {
  specVersion: typeof SPEC_VERSION_V2;
  /** null なら SEB を求めない */
  seb: ExamPackageSebV2 | null;
  /** null なら入力条件を指定しない */
  input: ExamPackageInputV2 | null;
};

/** `seb` を検査する: null か、1〜8 個の重複しない Config Key */
function requireSeb(raw: unknown): void {
  if (raw === null) return;
  const seb = requirePlainObject(raw, 'core.seb');
  requireExactKeys(seb, EXAM_PACKAGE_SEB_KEYS_V2, 'core.seb');
  const configKeys = seb.configKeys;
  if (!Array.isArray(configKeys) || configKeys.length === 0 || configKeys.length > MAX_SEB_CONFIG_KEYS_V2) {
    throw new SpecV1Error('field-invalid', 'core.seb.configKeys');
  }
  for (const [i, configKey] of configKeys.entries()) {
    requirePattern(configKey, SHA256_HEX_V1, `core.seb.configKeys[${i}]`);
    // 同じ値を 2 回書いても意味は変わらないので、書き手の誤りとして落とす
    if (configKeys.indexOf(configKey) !== i) throw new SpecV1Error('field-invalid', `core.seb.configKeys[${i}]`);
  }
}

/** `input` を検査する: null か、貼り付けと補助の少なくとも片方を指定した組 */
function requireInput(raw: unknown): void {
  if (raw === null) return;
  const input = requirePlainObject(raw, 'core.input');
  requireExactKeys(input, EXAM_PACKAGE_INPUT_KEYS_V2, 'core.input');
  const { externalText, assist } = input;
  // 「何も指定しない」の書き方を `input: null` の 1 つにする
  if (externalText === null && assist === null) throw new SpecV1Error('field-invalid', 'core.input');
  if (externalText !== null && !(EXAM_PACKAGE_EXTERNAL_TEXT_V2 as readonly unknown[]).includes(externalText)) {
    throw new SpecV1Error('field-invalid', 'core.input.externalText');
  }
  if (assist === null) return;
  const flags = requirePlainObject(assist, 'core.input.assist');
  requireExactKeys(flags, EXAM_PACKAGE_ASSIST_KEYS_V2, 'core.input.assist');
  for (const key of EXAM_PACKAGE_ASSIST_KEYS_V2) {
    if (typeof flags[key] !== 'boolean') throw new SpecV1Error('field-invalid', `core.input.assist.${key}`);
  }
}

/** exam-package@2 の署名 core を検査する */
export function validateExamPackageCoreV2(raw: unknown): ExamPackageCoreV2 {
  const core = requireExamPackageCore(raw, SPEC_VERSION_V2, EXAM_PACKAGE_CORE_KEYS_V2);
  requireSeb(core.seb);
  requireInput(core.input);
  return core as unknown as ExamPackageCoreV2;
}

/** `packageHash = H("typedcode:exam-package@2:core", core)` */
export function computeExamPackageHashV2(core: ExamPackageCoreV2): string {
  return taggedHashV1(SPEC_V2_TAGS.examPackageCore, validateExamPackageCoreV2(core));
}

/** 出題者鍵で core に署名する (`UTF-8(C(core))` に対する ECDSA-P256) */
export async function signExamPackageCoreV2(core: ExamPackageCoreV2, privateKey: CryptoKey): Promise<string> {
  return signCanonicalV1(validateExamPackageCoreV2(core), privateKey);
}

/** core の署名を公開鍵で検証する。core が仕様に合わなければ `SpecV1Error` で reject する */
export async function verifyExamPackageCoreSignatureV2(
  core: ExamPackageCoreV2,
  signatureHex: string,
  publicKey: CryptoKey
): Promise<boolean> {
  return verifyCanonicalSignatureV1(validateExamPackageCoreV2(core), signatureHex, publicKey);
}
