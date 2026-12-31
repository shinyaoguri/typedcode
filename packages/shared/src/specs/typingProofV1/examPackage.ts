/**
 * 問題パッケージの署名 core の、仕様の版によらない検査 (#913、system-spec §4.12)。
 *
 * KDF は Argon2id、暗号は AES-256-GCM に固定で、ファイルが方式を選ぶことはない。params は値域 (`EXAM_KDF_PARAM_RANGES_V1`) で
 * 縛る。版・キー集合・packageHash・署名の式は `typingProofV2/examPackage.ts`、封印と復号は `exam/examPackageFile.ts` にある。
 */

import {
  EXAM_CIPHER_ALGORITHM_V1,
  EXAM_CIPHER_IV_HEX_V1,
  EXAM_KDF_ALGORITHM_V1,
  EXAM_KDF_PARAM_RANGES_V1,
  EXAM_KDF_SALT_HEX_V1,
  EXAM_PACKAGE_KIND,
  LANGUAGE_PATTERN_V1,
  MAX_IDENTIFIER_LENGTH_V1,
  MAX_TIMESTAMP_LENGTH_V1,
  SIGNATURE_ALGORITHM_V1,
} from './constants.js';
import { SpecV1Error } from './errors.js';
import {
  requireBoundedString,
  requireExactKeys,
  requirePattern,
  requirePlainObject,
  requireTimestamp,
} from './inputChecks.js';

export interface ExamKdfParamsV1 {
  memKiB: number;
  iterations: number;
  parallelism: number;
}

/** 署名 core のうち、`specVersion` と、版が足す項目を除いたもの */
export interface ExamPackageCoreFields {
  kind: typeof EXAM_PACKAGE_KIND;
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

const NOT_BASE64_CHARACTER = /[^A-Za-z0-9+/]/;

/**
 * 標準の base64 (パディング付き、空でない) か。暗号文の長さに上限は無いので、4 文字の組を正規表現で繰り返さない
 * (`(?:…{4})*` は繰り返しの数だけスタックを使い、長いと例外になる。#1633)
 */
function isBase64(value: string): boolean {
  if (value.length === 0 || value.length % 4 !== 0) return false;
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return !NOT_BASE64_CHARACTER.test(value.slice(0, value.length - padding));
}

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
 * 署名 core を検査する: kind・specVersion の順に照合し、キー集合の完全一致と、版によらない項目の形を見る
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
  if (typeof cipher.ciphertext !== 'string' || !isBase64(cipher.ciphertext)) {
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
