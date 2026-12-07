/**
 * `exam-package@1` のファイル (`.tcexam` の後継。#914、system-spec §4.11)。
 *
 * ファイル = `{ ...ExamPackageCoreV1, signature }`。core の形・packageHash・署名の式は
 * `specs/typingProofV1/examPackage.ts` (#913) が正本で、ここはファイルの組み立て・読み取り・復号だけを持つ。
 * KDF (Argon2id) と暗号 (AES-256-GCM) は legacy の `.tcexam` と同じ処理 (`sealExamPlaintext` /
 * `openExamCiphertext`) を使い、式を複製しない。
 *
 * 平文は `tcexam-exam/1` の N 問バンドルだけを受ける (legacy の単一問題の生 Markdown は受けない)。
 * 各問題の `problemContentHash` は `computeBundleProblemHash`。
 */

import type { ExamBundle } from '../types/exam.js';
import {
  ECDSA_P256_SIGNATURE_HEX_V1,
  EXAM_KDF_ALGORITHM_V1,
  EXAM_PACKAGE_KIND,
  SPEC_VERSION_V1,
  SIGNATURE_ALGORITHM_V1,
} from '../specs/typingProofV1/constants.js';
import { SpecV1Error, type SpecV1ErrorCode } from '../specs/typingProofV1/errors.js';
import { isPlainObjectV1 } from '../specs/typingProofV1/canonical.js';
import {
  signExamPackageCoreV1,
  validateExamPackageCoreV1,
  verifyExamPackageCoreSignatureV1,
  type ExamKdfParamsV1,
  type ExamPackageCoreV1,
} from '../specs/typingProofV1/examPackage.js';
import { decodeExamPlaintext, encodeExamBundle, parseExamBundle } from './examBundle.js';
import {
  checkExamKeyValidityAtRelease,
  openExamCiphertext,
  sealExamPlaintext,
  type ExamPackageSignatureResult,
} from './examPackage.js';
import { EXAM_AUTHORITY_KEYS, findExamAuthorityKey, type ExamAuthorityKey } from '../examAuthorityKeys/index.js';
import { importVerifyKeyV1 } from '../specs/typingProofV1/signatures.js';

/** exam-package@1 のファイル (署名 core + ECDSA-P256 の署名の hex) */
export type ExamPackageFileV1 = ExamPackageCoreV1 & { signature: string };

/** `buildExamPackageV1` の入力 = core のうち build が決めるもの (kind・specVersion・cipher・keyId・algorithm) を除いた */
export interface ExamPackageBuildInputV1 {
  examId: string;
  problemId: string;
  variant: string | null;
  /** Argon2id の salt (16 byte の小文字 hex) と params */
  kdf: { salt: string; params: ExamKdfParamsV1 };
  releaseTime: string;
  deadline: string;
  allowed: { languages: string[] };
}

export interface ExamPackageSignerV1 {
  keyId: string;
  privateKey: CryptoKey;
}

export type ExamPackageParseResultV1 =
  | { ok: true; file: ExamPackageFileV1 }
  | { ok: false; code: SpecV1ErrorCode | 'signature-malformed'; path?: string };

export type ExamPackageDecryptResultV1 =
  | { ok: true; bundle: ExamBundle; plaintext: string }
  | {
      ok: false;
      /** `decrypt-failed`: 誤った監督コード・壊れた暗号文。`not-a-bundle`: 平文が `tcexam-exam/1` のバンドルでない */
      code: 'decrypt-failed' | 'not-a-bundle';
    };

/** ファイルから署名 core を取り出す (`signature` を除く) */
export function examPackageCoreOfV1(file: ExamPackageFileV1): ExamPackageCoreV1 {
  const { signature: _signature, ...core } = file;
  return core;
}

/**
 * N 問バンドルを封印して署名済みの exam-package@1 のファイルを作る。**startToken は正準形を渡すこと**。
 * バンドルが `tcexam-exam/1` として読めない (問題が空など) なら throw する。
 */
export async function buildExamPackageV1(
  input: ExamPackageBuildInputV1,
  bundle: ExamBundle,
  startToken: string,
  signer: ExamPackageSignerV1
): Promise<ExamPackageFileV1> {
  const plaintext = encodeExamBundle(bundle);
  if (parseExamBundle(JSON.parse(plaintext)) === null) {
    throw new Error('exam-package@1 seals only a valid tcexam-exam/1 bundle');
  }
  const kdf = { algorithm: EXAM_KDF_ALGORITHM_V1, salt: input.kdf.salt, params: input.kdf.params } as const;
  const sealed = await sealExamPlaintext(kdf, plaintext, startToken);
  const core: ExamPackageCoreV1 = {
    kind: EXAM_PACKAGE_KIND,
    specVersion: SPEC_VERSION_V1,
    examId: input.examId,
    problemId: input.problemId,
    variant: input.variant,
    kdf: { algorithm: kdf.algorithm, salt: kdf.salt, params: { ...kdf.params } },
    cipher: { algorithm: sealed.algorithm, iv: sealed.iv, ciphertext: sealed.ciphertext },
    releaseTime: input.releaseTime,
    deadline: input.deadline,
    allowed: { languages: [...input.allowed.languages] },
    keyId: signer.keyId,
    algorithm: SIGNATURE_ALGORITHM_V1,
  };
  // signExamPackageCoreV1 が core を検査する (値域外の params・言語の文字種などは throw)
  const signature = await signExamPackageCoreV1(core, signer.privateKey);
  return { ...core, signature };
}

/**
 * untrusted な JSON を exam-package@1 のファイルとして読む。core は `validateExamPackageCoreV1`
 * (キー集合の完全一致)、`signature` は 64 byte の小文字 hex。署名の検証はしない
 * (`verifyExamPackageFileSignatureV1`。信頼する鍵の解決は検証器の役目)。
 */
export function parseExamPackageV1(input: unknown): ExamPackageParseResultV1 {
  if (!isPlainObjectV1(input)) return { ok: false, code: 'not-an-object' };
  const { signature, ...core } = input;
  try {
    validateExamPackageCoreV1(core);
  } catch (error) {
    if (error instanceof SpecV1Error) {
      return error.path === undefined
        ? { ok: false, code: error.code }
        : { ok: false, code: error.code, path: error.path };
    }
    throw error;
  }
  if (typeof signature !== 'string' || !ECDSA_P256_SIGNATURE_HEX_V1.test(signature)) {
    return { ok: false, code: 'signature-malformed', path: 'signature' };
  }
  return { ok: true, file: input as unknown as ExamPackageFileV1 };
}

/** ファイルの署名を公開鍵で検証する (`UTF-8(C(core))` に対する ECDSA-P256) */
export function verifyExamPackageFileSignatureV1(file: ExamPackageFileV1, publicKey: CryptoKey): Promise<boolean> {
  return verifyExamPackageCoreSignatureV1(examPackageCoreOfV1(file), file.signature, publicKey);
}

/**
 * 出題者鍵 registry でファイルの署名を検証する (editor の試験ゲート用。legacy の `verifyExamPackageSignature` の
 * 新仕様版。#935)。信頼の根は常に registry で、未登録の keyId は信頼しない。鍵の有効期間・失効は `releaseTime`
 * (出題者の自己申告。system-spec §6.4 手順 1) で判定する。検証器 (`verifyProofBySpec`) が proof の束縛で同じ判定をするので、
 * これはゲートで偽のパッケージを開かないための入口の検査。`file` は `parseExamPackageV1` で読んだものを渡すこと
 */
export async function verifyExamPackageFileV1WithRegistry(
  file: ExamPackageFileV1,
  registry: readonly ExamAuthorityKey[] = EXAM_AUTHORITY_KEYS
): Promise<ExamPackageSignatureResult> {
  const registryEntry = findExamAuthorityKey(file.keyId, registry) ?? null;
  if (!registryEntry) {
    return { valid: false, reason: `Unknown keyId: ${file.keyId}`, registryEntry: null, keyStatus: 'unknown' };
  }
  const validity = checkExamKeyValidityAtRelease(registryEntry, file.releaseTime);
  if (!validity.ok) {
    return validity.keyStatus
      ? { valid: false, reason: validity.reason, registryEntry, keyStatus: validity.keyStatus }
      : { valid: false, reason: validity.reason, registryEntry };
  }
  try {
    const publicKey = await importVerifyKeyV1(registryEntry.publicKeyJwk);
    if (!(await verifyExamPackageFileSignatureV1(file, publicKey))) {
      return { valid: false, reason: 'Signature does not match', registryEntry, keyStatus: validity.keyStatus };
    }
  } catch {
    return { valid: false, reason: 'Signature could not be verified', registryEntry, keyStatus: validity.keyStatus };
  }
  return { valid: true, registryEntry, keyStatus: validity.keyStatus };
}

/**
 * 監督コードでファイルを復号し、`tcexam-exam/1` のバンドルを返す。**startToken は正準形を渡すこと**。
 * 誤コード・壊れた暗号文は `decrypt-failed`、平文がバンドルでなければ `not-a-bundle`。
 * core が仕様に合わなければ `SpecV1Error` を throw する (先に `parseExamPackageV1` で読むこと)。
 */
export async function decryptExamPackageV1(
  file: ExamPackageFileV1,
  startToken: string
): Promise<ExamPackageDecryptResultV1> {
  const core = validateExamPackageCoreV1(examPackageCoreOfV1(file));
  const opened = await openExamCiphertext(core.kdf, core.cipher, startToken);
  if (!opened.ok) return { ok: false, code: 'decrypt-failed' };
  const decoded = decodeExamPlaintext(opened.plaintext);
  if (decoded.kind !== 'bundle') return { ok: false, code: 'not-a-bundle' };
  return { ok: true, bundle: decoded.bundle, plaintext: opened.plaintext };
}
