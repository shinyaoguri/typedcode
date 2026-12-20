/**
 * `exam-package@1` の署名 core と packageHash (#913、system-spec §4.11)。
 *
 * core は legacy の `examPackageSigningCore` の項目から `formatVersion` を除き、`kind`・`specVersion` を足したもの。
 * `packageHash = H("typedcode:exam-package@1:core", core)`、署名の対象は `UTF-8(C(core))`。KDF は Argon2id、
 * 暗号は AES-256-GCM に固定で、ファイルが方式を選ぶことはない。params は値域 (`EXAM_KDF_PARAM_RANGES_V1`) で縛る。
 *
 * 封印・復号は `exam/examPackageV1.ts` の `buildExamPackageV1` / `decryptExamPackageV1` (#916)、author の書き手は #947。
 * `exam-package@2` (`typingProofV2/examPackage.ts`。#1172) は、版によらない検査 (`requireExamPackageCore`) を共有する。
 */

import {
  EXAM_CIPHER_ALGORITHM_V1,
  EXAM_CIPHER_IV_HEX_V1,
  EXAM_KDF_ALGORITHM_V1,
  EXAM_KDF_PARAM_RANGES_V1,
  EXAM_KDF_SALT_HEX_V1,
  EXAM_PACKAGE_CORE_KEYS_V1,
  EXAM_PACKAGE_KIND,
  LANGUAGE_PATTERN_V1,
  MAX_IDENTIFIER_LENGTH_V1,
  MAX_TIMESTAMP_LENGTH_V1,
  SIGNATURE_ALGORITHM_V1,
  SPEC_V1_TAGS,
  SPEC_VERSION_V1,
} from './constants.js';
import { SpecV1Error } from './errors.js';
import { taggedHashV1 } from './formulas.js';
import {
  requireBoundedString,
  requireExactKeys,
  requirePattern,
  requirePlainObject,
  requireTimestamp,
} from './inputChecks.js';
import { signCanonicalV1, verifyCanonicalSignatureV1 } from './signatures.js';

export interface ExamKdfParamsV1 {
  memKiB: number;
  iterations: number;
  parallelism: number;
}

export interface ExamPackageCoreV1 {
  kind: typeof EXAM_PACKAGE_KIND;
  specVersion: typeof SPEC_VERSION_V1;
  examId: string;
  problemId: string;
  variant: string | null;
  kdf: { algorithm: typeof EXAM_KDF_ALGORITHM_V1; salt: string; params: ExamKdfParamsV1 };
  cipher: { algorithm: typeof EXAM_CIPHER_ALGORITHM_V1; iv: string; ciphertext: string };
  releaseTime: string;
  deadline: string;
  allowed: { languages: string[] };
  keyId: string;
  algorithm: typeof SIGNATURE_ALGORITHM_V1;
}

/** 標準の base64 (パディング付き、空でない) */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Argon2id の params を検査する (キー集合の完全一致と、各値が値域に入る整数であること) */
export function validateExamKdfParamsV1(raw: unknown): ExamKdfParamsV1 {
  const params = requirePlainObject(raw, 'kdf.params');
  requireExactKeys(params, Object.keys(EXAM_KDF_PARAM_RANGES_V1), 'kdf.params');
  for (const [key, range] of Object.entries(EXAM_KDF_PARAM_RANGES_V1)) {
    const value = params[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < range.min || value > range.max) {
      throw new SpecV1Error('field-invalid', `kdf.params.${key}`);
    }
  }
  return params as unknown as ExamKdfParamsV1;
}

/**
 * 署名 core を検査する: kind・specVersion の順に照合し、キー集合の完全一致と、exam-package@1 と @2 で共通の項目の形を見る
 * (仕様の版によらない手順。版が足した項目は、呼び出し側が続けて検査する)
 */
export function requireExamPackageCore(
  raw: unknown,
  specVersion: number,
  keys: readonly string[]
): Record<string, unknown> {
  const core = requirePlainObject(raw, 'core');
  if (core.kind !== EXAM_PACKAGE_KIND) throw new SpecV1Error('kind-mismatch', 'core.kind');
  if (core.specVersion !== specVersion) throw new SpecV1Error('spec-version-mismatch', 'core.specVersion');
  requireExactKeys(core, keys, 'core');
  requireBoundedString(core.examId, MAX_IDENTIFIER_LENGTH_V1, 'core.examId');
  requireBoundedString(core.problemId, MAX_IDENTIFIER_LENGTH_V1, 'core.problemId');
  if (core.variant !== null) requireBoundedString(core.variant, MAX_IDENTIFIER_LENGTH_V1, 'core.variant');

  const kdf = requirePlainObject(core.kdf, 'core.kdf');
  requireExactKeys(kdf, ['algorithm', 'salt', 'params'], 'core.kdf');
  if (kdf.algorithm !== EXAM_KDF_ALGORITHM_V1) throw new SpecV1Error('field-invalid', 'core.kdf.algorithm');
  requirePattern(kdf.salt, EXAM_KDF_SALT_HEX_V1, 'core.kdf.salt');
  validateExamKdfParamsV1(kdf.params);

  const cipher = requirePlainObject(core.cipher, 'core.cipher');
  requireExactKeys(cipher, ['algorithm', 'iv', 'ciphertext'], 'core.cipher');
  if (cipher.algorithm !== EXAM_CIPHER_ALGORITHM_V1) throw new SpecV1Error('field-invalid', 'core.cipher.algorithm');
  requirePattern(cipher.iv, EXAM_CIPHER_IV_HEX_V1, 'core.cipher.iv');
  if (typeof cipher.ciphertext !== 'string' || cipher.ciphertext.length === 0 || !BASE64.test(cipher.ciphertext)) {
    throw new SpecV1Error('field-invalid', 'core.cipher.ciphertext');
  }

  requireTimestamp(core.releaseTime, MAX_TIMESTAMP_LENGTH_V1, 'core.releaseTime');
  requireTimestamp(core.deadline, MAX_TIMESTAMP_LENGTH_V1, 'core.deadline');

  const allowed = requirePlainObject(core.allowed, 'core.allowed');
  requireExactKeys(allowed, ['languages'], 'core.allowed');
  const languages = allowed.languages;
  if (!Array.isArray(languages)) throw new SpecV1Error('field-invalid', 'core.allowed.languages');
  languages.forEach((language, i) => {
    requirePattern(language, LANGUAGE_PATTERN_V1, `core.allowed.languages[${i}]`);
  });

  requireBoundedString(core.keyId, MAX_IDENTIFIER_LENGTH_V1, 'core.keyId');
  if (core.algorithm !== SIGNATURE_ALGORITHM_V1) throw new SpecV1Error('field-invalid', 'core.algorithm');
  return core;
}

/** exam-package@1 の署名 core を検査する */
export function validateExamPackageCoreV1(raw: unknown): ExamPackageCoreV1 {
  return requireExamPackageCore(raw, SPEC_VERSION_V1, EXAM_PACKAGE_CORE_KEYS_V1) as unknown as ExamPackageCoreV1;
}

/** `packageHash = H("typedcode:exam-package@1:core", core)` */
export function computeExamPackageHashV1(core: ExamPackageCoreV1): string {
  return taggedHashV1(SPEC_V1_TAGS.examPackageCore, validateExamPackageCoreV1(core));
}

/** 出題者鍵で core に署名する (`UTF-8(C(core))` に対する ECDSA-P256) */
export async function signExamPackageCoreV1(core: ExamPackageCoreV1, privateKey: CryptoKey): Promise<string> {
  return signCanonicalV1(validateExamPackageCoreV1(core), privateKey);
}

/** core の署名を公開鍵で検証する。core が仕様に合わなければ `SpecV1Error` で reject する */
export async function verifyExamPackageCoreSignatureV1(
  core: ExamPackageCoreV1,
  signatureHex: string,
  publicKey: CryptoKey
): Promise<boolean> {
  return verifyCanonicalSignatureV1(validateExamPackageCoreV1(core), signatureHex, publicKey);
}
