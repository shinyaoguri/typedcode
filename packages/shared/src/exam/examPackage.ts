/**
 * 試験モード (ADR-0006) の暗号コア — 封印問題パッケージ (`*.tcexam`) と
 * 監督コードによるチェーン根束縛。
 *
 * 役割:
 * - `buildExamPackage`: 平文問題を Argon2id KDF + AES-256-GCM で封印し ECDSA-P256 署名する
 *   (出題者ツール / テストの単一真実源)
 * - `verifyExamPackageSignature`: 出題者鍵レジストリで package 署名を検証する
 * - `deriveExamKey` / `decryptExamPackage`: 監督コードから鍵を導出し復号する
 * - `computeExamPackageHash` / `computeProblemContentHash` / `computeExamChainRoot`: 束縛用ハッシュ
 * - `verifyExamBinding`: grader 用の高レベル検証 (署名 → packageHash → root → 内容ハッシュ → 識別子 → time-box)
 *
 * 不変条件: **署名入力と packageHash は同一の canonical core** (`{signature, publicKeyJwk}` を
 * 除いた manifest) を `deterministicStringify` して計算する。これにより任意同梱の publicKeyJwk の
 * 有無や署名値そのものに packageHash が依存しない。
 *
 * このモジュールは browser / Node 両方で動く (DOM 非依存)。Argon2id は純 JS の
 * `@noble/hashes/argon2` を使い、AES-GCM / ECDSA は WebCrypto を使う。
 */

import { argon2id } from '@noble/hashes/argon2.js';
import type {
  ExamPackageManifest,
  ExamPackageSigningCore,
  ExamKdf,
  ExamCipher,
  ExamProofBlock,
  ExamSessionContext,
} from '../types/exam.js';
import type { ExportedProof } from '../types/proof.js';
import { computeHash, deterministicStringify, arrayBufferToHex } from '../utils/hashUtils.js';
import { base64ToBytes, bytesToBase64 } from '../utils/base64.js';
import { EXAM_AUTHORITY_KEYS, findExamAuthorityKey, type ExamAuthorityKey } from '../examAuthorityKeys/index.js';
import {
  checkRegistryKeyValidityAt,
  registryKeyTrustStatus,
  type RegistryKeyTrustStatus,
} from '../checkpointKeys/keyValidity.js';
import {
  EXAM_PACKAGE_FORMAT_VERSION,
  EXAM_PROOF_VERSION,
  EXAM_ROOT_BINDING,
  EXAM_ROOT_BINDING_V2,
} from '../version.js';
import { decodeExamPlaintext, computeBundleProblemHash } from './examBundle.js';
import { matchExamStarter, type ExamStarterCheck } from './examStarter.js';
import { examAllowedLanguages, checkExamLanguage, type ExamLanguageCheck } from './examLanguage.js';

// ============================================================================
// バイト列ユーティリティ (DOM/Node 非依存)
// ============================================================================

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) {
    throw new Error('Invalid hex string length');
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    const byte = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(byte)) throw new Error('Invalid hex string');
    out[i] = byte;
  }
  return out;
}

/** WebCrypto に Uint8Array をそのまま渡すための型合わせ */
function asArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

// ============================================================================
// 監督コードの正準化
// ============================================================================

/** Crockford Base32 で許される文字 (I L O U を除外) */
const CROCKFORD_ALLOWED = /[^0-9A-HJKMNP-TV-Z]/g;

/**
 * 監督コードを正準形 (大文字・区切り除去) に正規化する。スライド表示用の
 * グルーピング (`ABCD-EFGH`) や空白・小文字を吸収する。**KDF / root / proof 保存の
 * いずれにも、必ずこの正準形を使うこと** (経路間で一致しないと復号 or root 検証が失敗する)。
 */
export function canonicalizeStartToken(raw: string): string {
  return raw.toUpperCase().replace(CROCKFORD_ALLOWED, '');
}

// ============================================================================
// manifest パース / バリデーション (untrusted JSON → ExamPackageManifest)
// ============================================================================

/** `parseExamPackageManifestResult` が拒否した理由の種別 */
export type ExamManifestRejectionCode =
  /** 必須フィールドの欠落・型違い (形が揃っていない) */
  | 'malformed'
  /** `formatVersion` が数値でない、または `EXAM_PACKAGE_FORMAT_VERSION` と異なる */
  | 'unsupportedFormatVersion';

export type ExamManifestParseResult =
  | { ok: true; manifest: ExamPackageManifest }
  | {
      ok: false;
      code: ExamManifestRejectionCode;
      /** 利用者に見せてよい英語の理由 (自己申告値は埋め込まない) */
      reason: string;
      /**
       * `unsupportedFormatVersion` のとき、package が名乗る `formatVersion` が自分より新しいか。
       * 「新しいアプリで開いてください」と「壊れている」を表示層が出し分けるための値。
       */
      newer?: boolean;
    };

/**
 * untrusted な JSON (`.tcexam` ファイル) を ExamPackageManifest として構造検証つきでパースし、
 * 拒否するときは**理由つき**で返す (#223)。表示層 (editor の取込 / verify / verify-cli) はこちらを使う。
 *
 * `formatVersion` は署名 core に含まれるので改竄はできないが、正規に署名された未知の
 * `formatVersion` (将来の v2) を旧ロジックで復号・束縛すると意味が変わりうるため、
 * `EXAM_PACKAGE_FORMAT_VERSION` と異なるものはここで拒否する (前方互換ハザードの封じ込め)。
 * 真正性は `verifyExamPackageSignature`、復号可否は `decryptExamPackage` が担う
 * (ここは「形が揃っていて、読める formatVersion か」だけを見る)。
 */
export function parseExamPackageManifestResult(input: unknown): ExamManifestParseResult {
  const malformed = (reason = 'Exam package manifest is malformed'): ExamManifestParseResult => ({
    ok: false,
    code: 'malformed',
    reason,
  });
  if (!input || typeof input !== 'object') return malformed();
  const m = input as Record<string, unknown>;
  const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
  const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

  if (typeof m.formatVersion !== 'number') return malformed('Exam package formatVersion is missing or not a number');
  if (m.formatVersion !== EXAM_PACKAGE_FORMAT_VERSION) {
    return {
      ok: false,
      code: 'unsupportedFormatVersion',
      reason: `Exam package format version is not supported by this build (supported: ${EXAM_PACKAGE_FORMAT_VERSION})`,
      newer: m.formatVersion > EXAM_PACKAGE_FORMAT_VERSION,
    };
  }
  if (!isStr(m.examId) || !isStr(m.problemId)) return malformed();
  if (!(m.variant === null || isStr(m.variant))) return malformed();
  if (!isStr(m.releaseTime) || !isStr(m.deadline)) return malformed();
  if (!isStr(m.keyId) || !isStr(m.algorithm) || !isStr(m.signature)) return malformed();

  const kdf = m.kdf;
  if (!isObj(kdf) || kdf.algorithm !== 'argon2id' || !isStr(kdf.salt) || !isObj(kdf.params)) return malformed();
  const p = kdf.params;
  if (typeof p.memKiB !== 'number' || typeof p.iterations !== 'number' || typeof p.parallelism !== 'number') {
    return malformed();
  }

  const cipher = m.cipher;
  if (!isObj(cipher) || cipher.algorithm !== 'AES-256-GCM' || !isStr(cipher.iv) || !isStr(cipher.ciphertext)) {
    return malformed();
  }

  const allowed = m.allowed;
  if (!isObj(allowed) || !Array.isArray(allowed.languages)) return malformed();
  if (!allowed.languages.every((l) => typeof l === 'string')) return malformed();

  // publicKeyJwk は任意 (long-term verifiability の同梱)。あれば object。
  if (m.publicKeyJwk !== undefined && !isObj(m.publicKeyJwk)) return malformed();

  return { ok: true, manifest: input as ExamPackageManifest };
}

/**
 * `parseExamPackageManifestResult` の互換ラッパー。拒否理由を捨てて null を返す。
 * 呼び出し側が理由を出せるように、新規コードは `parseExamPackageManifestResult` を使うこと。
 */
export function parseExamPackageManifest(input: unknown): ExamPackageManifest | null {
  const result = parseExamPackageManifestResult(input);
  return result.ok ? result.manifest : null;
}

// ============================================================================
// canonical core / ハッシュ
// ============================================================================

/**
 * `{signature, publicKeyJwk}` を除いた manifest の canonical core。
 * 署名入力と packageHash の双方がこの core を `deterministicStringify` して計算する。
 * 新フィールドを manifest に足すときは**ここにも明示的に足す** (root に焼かれる対象を明確にするため)。
 */
export function examPackageSigningCore(manifest: ExamPackageManifest): ExamPackageSigningCore {
  return {
    formatVersion: manifest.formatVersion,
    examId: manifest.examId,
    problemId: manifest.problemId,
    variant: manifest.variant,
    kdf: manifest.kdf,
    cipher: manifest.cipher,
    releaseTime: manifest.releaseTime,
    deadline: manifest.deadline,
    allowed: manifest.allowed,
    keyId: manifest.keyId,
    algorithm: manifest.algorithm,
  };
}

/** packageHash = SHA-256(deterministicStringify(signing core)) */
export async function computeExamPackageHash(manifest: ExamPackageManifest): Promise<string> {
  return computeHash(deterministicStringify(examPackageSigningCore(manifest)));
}

/** 復号後**平文**問題の SHA-256 */
export async function computeProblemContentHash(plaintext: string): Promise<string> {
  return computeHash(plaintext);
}

/**
 * exam モードのチェーン根 (genesis = 監督コード入力 = T0)。editor と verifier 共有の唯一の root ヘルパ。
 *
 * - **v1** (単一問題、ADR-0006): root = SHA-256(fingerprintHash ‖ localNonce ‖ packageHash ‖ startToken)。
 * - **v2** (N問バンドル、ADR-0012 B-2): 末尾に per-problem `problemContentHash` を連結し、
 *   各タブの genesis を「この封印の・この問題」に束縛する。
 *   root = SHA-256(… ‖ startToken ‖ problemContentHash)。
 *
 * `problemContentHash` 省略時は **v1 とバイト一致**する (後方互換)。各値は固定長 hex /
 * Crockford トークンなので連結の境界は曖昧にならない (startToken は大文字 Crockford、
 * problemContentHash は小文字 hex で、同じ連結は同じ (token, hash) からしか生じない)。
 */
export async function computeExamChainRoot(
  fingerprintHash: string,
  localNonce: string,
  packageHash: string,
  startToken: string,
  problemContentHash?: string
): Promise<string> {
  const suffix = problemContentHash ?? '';
  return computeHash(fingerprintHash + localNonce + packageHash + startToken + suffix);
}

// ============================================================================
// KDF / 復号 / 暗号化
// ============================================================================

/**
 * 監督コードから 32 byte の鍵を Argon2id で導出する。
 * salt / params は manifest.kdf。**startToken は正準形を渡すこと**。
 */
export function deriveExamKey(startToken: string, kdf: ExamKdf): Uint8Array {
  const password = new TextEncoder().encode(startToken);
  const salt = hexToBytes(kdf.salt);
  return argon2id(password, salt, {
    t: kdf.params.iterations,
    m: kdf.params.memKiB,
    p: kdf.params.parallelism,
    dkLen: 32,
  });
}

export type ExamDecryptResult = { ok: true; plaintext: string } | { ok: false; reason: string };

/**
 * 監督コードで package を復号する。誤コードは AES-GCM の認証タグで弾かれる
 * (平文に token のコミットメントは置かない = ADR)。**startToken は正準形を渡すこと**。
 */
export async function decryptExamPackage(
  manifest: ExamPackageManifest,
  startToken: string
): Promise<ExamDecryptResult> {
  if (manifest.cipher.algorithm !== 'AES-256-GCM') {
    return { ok: false, reason: `Unsupported cipher: ${manifest.cipher.algorithm}` };
  }
  if (manifest.kdf.algorithm !== 'argon2id') {
    return { ok: false, reason: `Unsupported KDF: ${manifest.kdf.algorithm}` };
  }
  return openExamCiphertext(manifest.kdf, manifest.cipher, startToken);
}

/**
 * Argon2id で導いた鍵で AES-256-GCM の暗号文を開く (legacy の `.tcexam` と 新仕様で共通。#914)。
 * 方式の照合は呼び出し側が済ませる。**startToken は正準形を渡すこと**。
 */
export async function openExamCiphertext(
  kdf: ExamKdf,
  cipher: Pick<ExamCipher, 'iv' | 'ciphertext'>,
  startToken: string
): Promise<ExamDecryptResult> {
  let plaintext: string;
  try {
    const keyBytes = deriveExamKey(startToken, kdf);
    const key = await crypto.subtle.importKey('raw', asArrayBuffer(keyBytes), { name: 'AES-GCM' }, false, ['decrypt']);
    const iv = hexToBytes(cipher.iv);
    const ciphertext = base64ToBytes(cipher.ciphertext);
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: asArrayBuffer(iv) },
      key,
      asArrayBuffer(ciphertext)
    );
    plaintext = new TextDecoder().decode(decrypted);
  } catch {
    // GCM 認証失敗 (誤コード) や hex/base64 不正を一律「復号失敗」に畳む
    return { ok: false, reason: 'Decryption failed (wrong proctor code or corrupted package)' };
  }
  return { ok: true, plaintext };
}

/**
 * 平文を Argon2id で導いた鍵の AES-256-GCM で封印する (IV は毎回ランダム 12 byte。legacy の `.tcexam` と
 * 新仕様で共通。#914)。**startToken は正準形を渡すこと**。
 */
export async function sealExamPlaintext(kdf: ExamKdf, plaintext: string, startToken: string): Promise<ExamCipher> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return sealExamPlaintextWithIv(kdf, arrayBufferToHex(iv), plaintext, startToken);
}

/**
 * IV を指定して封印する。同じ鍵・IV・平文からは同じ暗号文になるので、前に封印したものを作り直せる (#1630)。
 * **同じ鍵と IV で別の平文を封印しないこと** (AES-GCM の秘匿と認証が崩れる)。新しく封印するときは `sealExamPlaintext` を使う。
 */
export async function sealExamPlaintextWithIv(
  kdf: ExamKdf,
  ivHex: string,
  plaintext: string,
  startToken: string
): Promise<ExamCipher> {
  // 1. KDF で鍵導出
  const keyBytes = deriveExamKey(startToken, kdf);
  const key = await crypto.subtle.importKey('raw', asArrayBuffer(keyBytes), { name: 'AES-GCM' }, false, ['encrypt']);

  // 2. AES-256-GCM 暗号化
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: asArrayBuffer(hexToBytes(ivHex)) },
    key,
    asArrayBuffer(new TextEncoder().encode(plaintext))
  );
  return {
    algorithm: 'AES-256-GCM',
    iv: ivHex,
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  };
}

// ============================================================================
// package のビルド (出題者ツール / テスト)
// ============================================================================

export interface ExamPackageSigner {
  keyId: string;
  privateKey: CryptoKey;
  /** 任意で同梱する公開鍵 (long-term verifiability) */
  publicKeyJwk?: JsonWebKey;
}

/** build に渡す入力 = manifest から build が決める {cipher, signature, publicKeyJwk} を除いたもの */
export type ExamPackageBuildInput = Omit<ExamPackageSigningCore, 'cipher'>;

/**
 * 平文問題を封印して署名済み `.tcexam` manifest を作る。
 * editor (復号) / grader (検証) とパリティを保つための単一真実源。
 * **startToken は正準形を渡すこと**。
 */
export async function buildExamPackage(
  input: ExamPackageBuildInput,
  plaintext: string,
  startToken: string,
  signer: ExamPackageSigner
): Promise<ExamPackageManifest> {
  // 1-2. KDF で鍵導出し AES-256-GCM で封印
  const cipher = await sealExamPlaintext(input.kdf, plaintext, startToken);

  // 3. canonical core を組み立て
  const core: ExamPackageSigningCore = {
    formatVersion: input.formatVersion,
    examId: input.examId,
    problemId: input.problemId,
    variant: input.variant,
    kdf: input.kdf,
    cipher,
    releaseTime: input.releaseTime,
    deadline: input.deadline,
    allowed: input.allowed,
    keyId: signer.keyId,
    algorithm: input.algorithm,
  };

  // 4. canonical core を ECDSA-P256 署名
  const signingInput = new TextEncoder().encode(deterministicStringify(core));
  const sigBuffer = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signer.privateKey,
    asArrayBuffer(new Uint8Array(signingInput))
  );

  const manifest: ExamPackageManifest = {
    ...core,
    signature: arrayBufferToHex(sigBuffer),
  };
  if (signer.publicKeyJwk) manifest.publicKeyJwk = signer.publicKeyJwk;
  return manifest;
}

// ============================================================================
// 署名検証
// ============================================================================

export interface ExamPackageSignatureResult {
  valid: boolean;
  reason?: string;
  registryEntry?: ExamAuthorityKey | null;
  /** trust はするが注意を要する場合の警告 (例: 失効前に署名された package を時刻で trust) */
  warning?: string;
  /**
   * 出題者鍵の信頼状態 (#809)。未登録なら `unknown`、`releaseTime` を anchor に有効期間を判定したらその結果。
   * 鍵の判定より前で落ちた (algorithm・同梱鍵の不一致・releaseTime が parse 不能) ときは付かない。
   * 署名の成否とは別の値で、`trusted` でも署名が合わなければ `valid: false`。
   */
  keyStatus?: RegistryKeyTrustStatus;
}

/**
 * 出題者鍵レジストリで package 署名を検証する (ADR-0006)。
 *
 * **信頼アンカーは常に registry**。keyId が registry に解決できない鍵は信頼しない:
 *   - 同梱 `publicKeyJwk` は long-term verifiability 用の控えであって信頼の源ではない。
 *     これを信頼源にすると攻撃者が自分の鍵を同梱して自己署名でき (出題者署名の意味が消える)。
 *     よって registry 未登録の埋め込み鍵は untrusted として弾き、registry にある場合のみ
 *     JWK 一致を必須にする (すり替え検出)。署名は常に registry の公開鍵で検証する。
 *   - 鍵の有効期間 / 失効は package の `releaseTime` (= 出題者が署名・配布した時点の代理) で
 *     判定する。signedCheckpoints のキー有効性判定と同型だが、checkpoint は server 署名時刻
 *     (信頼できる) を anchor にするのに対し exam は releaseTime (出題者の自己申告)。よって鍵漏洩
 *     時に releaseTime を遡らせれば失効/期限切れ判定を回避し得る — 完全な失効には独立した信頼
 *     時刻 (proof の署名 cp の serverTimestamp 等) が要る (将来課題)。ここでは正直に申告された
 *     鍵の期限切れ/失効を弾く defense-in-depth に留める。
 */
export async function verifyExamPackageSignature(
  manifest: ExamPackageManifest,
  registry: readonly ExamAuthorityKey[] = EXAM_AUTHORITY_KEYS
): Promise<ExamPackageSignatureResult> {
  if (manifest.algorithm !== 'ECDSA-P256') {
    return { valid: false, reason: `Unsupported algorithm: ${manifest.algorithm}` };
  }

  // 信頼アンカーは registry。未登録 keyId は (埋め込み鍵があっても) 信頼しない。
  const registryEntry = findExamAuthorityKey(manifest.keyId, registry) ?? null;
  if (!registryEntry) {
    return { valid: false, reason: `Unknown keyId: ${manifest.keyId}`, registryEntry: null, keyStatus: 'unknown' };
  }

  // 同梱 publicKeyJwk があれば registry エントリと一致必須 (埋め込み鍵すり替えの検出)。
  if (manifest.publicKeyJwk) {
    const sameJwk =
      deterministicStringify(manifest.publicKeyJwk) === deterministicStringify(registryEntry.publicKeyJwk);
    if (!sameJwk) {
      return { valid: false, reason: 'Embedded public key does not match registry entry', registryEntry };
    }
  }

  // 鍵の有効期間 / 失効を releaseTime で判定 (期限切れ・失効鍵での署名を弾く)。
  const validity = checkExamKeyValidityAtRelease(registryEntry, manifest.releaseTime);
  if (!validity.ok) {
    return validity.keyStatus
      ? { valid: false, reason: validity.reason, registryEntry, keyStatus: validity.keyStatus }
      : { valid: false, reason: validity.reason, registryEntry };
  }
  const keyStatus = validity.keyStatus;

  let signatureBytes: Uint8Array;
  try {
    signatureBytes = hexToBytes(manifest.signature);
  } catch {
    return { valid: false, reason: 'Malformed signature hex', registryEntry, keyStatus };
  }

  let cryptoKey: CryptoKey;
  try {
    cryptoKey = await crypto.subtle.importKey(
      'jwk',
      registryEntry.publicKeyJwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
  } catch {
    return { valid: false, reason: 'Invalid public key', registryEntry, keyStatus };
  }

  const signingInput = new TextEncoder().encode(deterministicStringify(examPackageSigningCore(manifest)));

  let valid = false;
  try {
    valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      cryptoKey,
      asArrayBuffer(signatureBytes),
      asArrayBuffer(new Uint8Array(signingInput))
    );
  } catch {
    return { valid: false, reason: 'Signature verification error', registryEntry, keyStatus };
  }

  if (!valid) {
    return { valid: false, registryEntry, keyStatus };
  }
  return { valid: true, registryEntry, warning: validity.warning, keyStatus };
}

/**
 * 出題者鍵が package の `releaseTime` 時点で有効かを判定する (ADR-0006)。
 * 判定そのものは checkpoint 署名鍵と共通の `checkRegistryKeyValidityAt` に委ね (#233)、
 * ここは anchor (`releaseTime`) の解決と、出題者鍵向けの文言づけだけを担う。
 *   - validFrom より前 / validUntil より後の release → 期限外で reject
 *   - revokedAt 以降の release → 失効後署名で reject、revokedAt より前 → trust + warning
 *   - status='revoked' で revokedAt 無し → 安全側で reject
 *   - registry の日時が parse 不能 → そのエントリを信頼しない (fail-closed)
 */
export function checkExamKeyValidityAtRelease(
  entry: ExamAuthorityKey,
  releaseTime: string
):
  | { ok: true; warning?: string; keyStatus: RegistryKeyTrustStatus }
  | { ok: false; reason: string; keyStatus?: RegistryKeyTrustStatus } {
  const releaseTs = Date.parse(releaseTime);
  if (!Number.isFinite(releaseTs)) {
    return { ok: false, reason: 'Package releaseTime is not a valid date' };
  }
  const verdict = checkRegistryKeyValidityAt(entry, releaseTs);
  // 鍵の信頼状態を機械可読で残す (#809。加算のみで、判定と reason は変えない)
  const keyStatus = registryKeyTrustStatus(verdict);
  if (!verdict.ok) {
    switch (verdict.code) {
      case 'malformed-date':
        return {
          ok: false,
          reason: `Authority key ${entry.keyId} has an unparsable ${verdict.field} in the registry`,
          keyStatus,
        };
      case 'not-yet-valid':
        return {
          ok: false,
          reason: `Authority key ${entry.keyId} was not yet valid at package release time`,
          keyStatus,
        };
      case 'expired':
        return { ok: false, reason: `Authority key ${entry.keyId} had expired by package release time`, keyStatus };
      case 'revoked-before-anchor':
        return {
          ok: false,
          reason: `Authority key ${entry.keyId} was revoked at or before package release time`,
          keyStatus,
        };
      case 'revoked-without-revoked-at':
        return { ok: false, reason: `Authority key ${entry.keyId} is revoked (status) without revokedAt`, keyStatus };
    }
  }
  if (verdict.revokedAfterAnchor) {
    // 失効前に署名された package は trust するが警告 (registry の運用方針)。
    return { ok: true, warning: `Authority key ${entry.keyId} was revoked after this package was released`, keyStatus };
  }
  return { ok: true, keyStatus };
}

// ============================================================================
// grader 用の高レベル束縛検証 (ADR-0006 §5)
// ============================================================================

export interface ExamTimeBox {
  releaseTime: string;
  deadline: string;
  /** releaseTime < deadline か (window が成立するか) */
  windowCoherent: boolean;
  /** submissionTime が [releaseTime, deadline] 内か。submissionTime 未提供なら null (外部=Moodle 提出時刻で確定) */
  withinWindow: boolean | null;
}

/** 束縛検証で manifest と照合する proof 側の識別子名 */
export type ExamIdentifierName = 'examId' | 'problemId' | 'variant';

/** 束縛検証済みの識別子 (`ExamBindingVerificationResult.verifiedIds`) */
export interface ExamVerifiedIdentifiers {
  examId: string;
  problemId: string;
  variant: string | null;
}

export interface ExamBindingVerificationResult {
  /** 全ステップ合格か */
  valid: boolean;
  /** package 署名が本物の出題者鍵で検証できたか */
  packageSignatureValid: boolean;
  /** 再計算した packageHash が proof.exam.packageHash と一致するか */
  packageHashMatches: boolean;
  /** 監督コードから再計算した root が proof の initialEventChainHash と一致するか */
  rootMatches: boolean;
  /** 復号した平文の SHA-256 が proof.exam.problemContentHash と一致するか */
  problemContentHashMatches: boolean;
  /**
   * proof.exam の識別子 (examId / variant、v1 は problemId も) が検証済み manifest と一致するか (#273)。
   * これらは proof 側の自己申告で暗号的束縛の外にあるため、manifest との照合で初めて検証済みになる。
   */
  identifiersMatch: boolean;
  /** `identifiersMatch` が false のとき、どの識別子が不一致だったか */
  mismatchedIdentifiers?: ExamIdentifierName[];
  /**
   * 束縛が全て合格したときだけ載る、**検証済みの**識別子 (#273)。表示・採点先の振り分けには
   * proof.exam の自己申告値ではなくこちらを使うこと。
   * - examId / variant: manifest (出題者署名済み) の値
   * - problemId: v1 は manifest の値、v2 は manifest.problemId が固定ラベルなので
   *   bundle 検索 (+ per-problem hash) で保護された proof 側の値
   */
  verifiedIds?: ExamVerifiedIdentifiers;
  /**
   * 封印 starter と proof の templateInjection の照合 (#718)。束縛の暗号的検査と識別子照合が
   * 通ったときだけ載る (前段で失敗した proof に「照合済み」と出さないため)。
   * v2 は matched / mismatch (mismatch は valid=false)、v1 (legacy 平文) は not-evaluated (valid に影響しない)。
   */
  starter?: ExamStarterCheck;
  /**
   * proof の自己申告 `language` と package の許可言語 (`allowed.languages`、v2 は該当問題の starter の言語も)
   * の照合 (#727)。starter と同じく、束縛の暗号的検査と識別子照合が通ったときだけ載る。
   * not-allowed は valid=false、not-evaluated (package が許可言語を挙げていない) は valid に影響しない。
   * proof.language は提出時のタブの言語の申告で、全履歴の実行言語を保証するものではない。
   */
  language?: ExamLanguageCheck;
  /** 時間窓 (advisory)。submission 時刻が無い PR1 では withinWindow=null */
  timeBox: ExamTimeBox | null;
  reason?: string;
  /** trust はするが注意を要する警告 (例: 失効前に署名された package を時刻で trust) */
  warning?: string;
  registryEntry?: ExamAuthorityKey | null;
  /**
   * 出題者鍵の信頼状態 (#809。`verifyExamPackageSignature` の `keyStatus`)。package 署名の検証に進まなかった
   * (exam ブロックが無い・examProofVersion が未対応・root の入力が欠けている) ときと、鍵の判定より前で
   * 落ちたときは付かない。
   */
  authorityKeyStatus?: RegistryKeyTrustStatus;
}

export interface VerifyExamBindingOptions {
  /** 出題者鍵レジストリ (テスト/CLI から注入) */
  examAuthorityRegistry?: readonly ExamAuthorityKey[];
  /** Moodle 提出時刻 (epoch ms)。time-box の withinWindow 判定に使う。未提供なら null */
  submissionTimeMs?: number;
}

/**
 * proof と封印 package から「この答案が、この問題に、T0 以降に紐づく」ことを検証する (ADR-0006 §5)。
 * チェーン / PoSW / 署名 cp の検証は verifyProofFile が別途担う (本関数は exam 束縛のみ)。
 *
 * `proof.language` は proof.json の自己申告言語 (`ProofFile.language`)。許可言語の照合 (#727) では
 * 文字列でなければ非許可に倒すので、型も unknown で受ける。
 */
export async function verifyExamBinding(
  proof: Pick<ExportedProof, 'exam' | 'typingProofData' | 'fingerprint'> & { language?: unknown } & {
    proof: Pick<ExportedProof['proof'], 'events'>;
  },
  manifest: ExamPackageManifest,
  options: VerifyExamBindingOptions = {}
): Promise<ExamBindingVerificationResult> {
  const base: ExamBindingVerificationResult = {
    valid: false,
    packageSignatureValid: false,
    packageHashMatches: false,
    rootMatches: false,
    problemContentHashMatches: false,
    identifiersMatch: false,
    timeBox: null,
  };

  const exam = proof.exam;
  if (!exam) {
    return { ...base, reason: 'Proof has no exam block' };
  }
  // exam ブロックのバージョンゲート (#223)。examProofVersion は自己申告で root にも署名にも入らない
  // (inert) が、将来 v2 で意味が変わったブロックを v1 の意味論で黙って検証しないために束縛失敗にする。
  // 欠落は 1 とみなす (examProofVersion を持たない旧 proof との互換)。
  const examProofVersion = exam.examProofVersion === undefined ? 1 : exam.examProofVersion;
  if (examProofVersion !== EXAM_PROOF_VERSION) {
    return {
      ...base,
      reason: `Unsupported proof.exam version (this verifier supports examProofVersion ${EXAM_PROOF_VERSION})`,
    };
  }
  const fingerprintHash = proof.fingerprint?.hash;
  const nonce = proof.typingProofData.initialHashNonce;
  const expectedRoot = proof.typingProofData.initialEventChainHash;
  if (!fingerprintHash || !nonce || !expectedRoot) {
    return { ...base, reason: 'Proof is missing fingerprint hash, nonce, or initial chain hash' };
  }

  // 1. package 署名 → 本物の問題
  const sig = await verifyExamPackageSignature(manifest, options.examAuthorityRegistry);
  const result: ExamBindingVerificationResult = {
    ...base,
    packageSignatureValid: sig.valid,
    warning: sig.warning,
    registryEntry: sig.registryEntry ?? null,
    ...(sig.keyStatus ? { authorityKeyStatus: sig.keyStatus } : {}),
  };
  if (!sig.valid) {
    return { ...result, reason: sig.reason ?? 'Package signature invalid' };
  }

  // 2. packageHash 再計算 = proof.exam.packageHash → この問題に束縛
  const packageHash = await computeExamPackageHash(manifest);
  result.packageHashMatches = packageHash === exam.packageHash;
  if (!result.packageHashMatches) {
    return { ...result, reason: 'Recomputed packageHash does not match proof.exam.packageHash' };
  }

  // root 束縛バージョン: v2 (ADR-0012, N問バンドル) は root と内容ハッシュを per-problem で検証する。
  // 旧 proof は rootBinding 未設定 = v1 とみなし、従来どおり (whole-plaintext) で検証する。
  const isV2 = exam.rootBinding === EXAM_ROOT_BINDING_V2;

  // 3. root 再計算 → initialEventChainHash → T0 以降に開始。
  //    v1: SHA256(fp ‖ nonce ‖ packageHash ‖ startToken)。
  //    v2: 末尾に per-problem problemContentHash を連結し「この封印の・この問題」に束縛 (B-2)。
  const recomputedRoot = await computeExamChainRoot(
    fingerprintHash,
    nonce,
    packageHash,
    exam.startToken,
    isV2 ? exam.problemContentHash : undefined
  );
  result.rootMatches = recomputedRoot === expectedRoot;
  if (!result.rootMatches) {
    return { ...result, reason: 'Recomputed exam chain root does not match proof initialEventChainHash' };
  }

  // 4. startToken で復号 → 内容ハッシュ = proof.exam.problemContentHash → 答案はこの問題のもの。
  //    v2: バンドルを decode し proof.exam.problemId で該当問題を引いて per-problem ハッシュを照合。
  //    v1: 平文全体の SHA-256 (従来挙動)。
  const decrypted = await decryptExamPackage(manifest, exam.startToken);
  if (!decrypted.ok) {
    return { ...result, reason: `Decryption failed: ${decrypted.reason}` };
  }
  let contentHash: string;
  // v2 の該当問題の封印 starter (無ければ '')。v1 は starter を機械的に取り出せないので null (#718)。
  let sealedStarter: string | null = null;
  // v2 の該当問題の starter の言語 (許可言語の照合に足す。#727)。v1 は starter を持たない。
  let starterLanguage: string | undefined;
  if (isV2) {
    const decoded = decodeExamPlaintext(decrypted.plaintext);
    if (decoded.kind !== 'bundle') {
      return { ...result, reason: 'Proof claims v2 root binding but decrypted plaintext is not an exam bundle' };
    }
    const problem = decoded.bundle.problems.find((p) => p.problemId === exam.problemId);
    if (!problem) {
      return { ...result, reason: `Bundle has no problem with id ${exam.problemId}` };
    }
    contentHash = await computeBundleProblemHash(problem);
    sealedStarter = problem.starter?.content ?? '';
    starterLanguage = problem.starter?.language;
  } else {
    // ダウングレード拒否 (#137): バンドル封印された package は per-problem 束縛 (v2) でしか
    // 検証させない。rootBinding を落とした proof が平文全体ハッシュで problemId 束縛を
    // 回避できてしまう (上の「v2 主張 + 非バンドル平文」拒否と対称のガード)。
    // 旧 v1 単一問題 package の平文は legacy (非バンドル) なので後方互換は保たれる。
    const decoded = decodeExamPlaintext(decrypted.plaintext);
    if (decoded.kind === 'bundle') {
      return { ...result, reason: 'Package plaintext is an exam bundle; proof must use v2 per-problem root binding' };
    }
    contentHash = await computeProblemContentHash(decrypted.plaintext);
  }
  result.problemContentHashMatches = contentHash === exam.problemContentHash;
  if (!result.problemContentHashMatches) {
    return { ...result, reason: 'Decrypted problemContentHash does not match proof.exam.problemContentHash' };
  }

  // 5. 識別子の照合 (#273)。examId / variant / problemId は proof 側の自己申告で、packageHash・root・
  //    内容ハッシュのどれにも含まれない。署名済み manifest と食い違う proof は「この試験の答案」と
  //    言えないので束縛失敗にする。暗号的な検査が全て通った後に行う (ダウングレード拒否など、
  //    より本質的な失敗理由を識別子不一致で隠さないため)。
  //    - variant: null と未指定 (undefined) は同一視し、それ以外は厳密一致。
  //    - problemId: v1 のみ manifest と照合。v2 の manifest.problemId はバンドルの固定ラベルで、
  //      実際の problemId は上の bundle 検索 (+ per-problem hash) が保護している。
  const mismatched: ExamIdentifierName[] = [];
  if (exam.examId !== manifest.examId) mismatched.push('examId');
  if (!isV2 && exam.problemId !== manifest.problemId) mismatched.push('problemId');
  if ((exam.variant ?? null) !== (manifest.variant ?? null)) mismatched.push('variant');
  if (mismatched.length > 0) {
    return {
      ...result,
      mismatchedIdentifiers: mismatched,
      reason: `proof.exam does not match the verified package: ${mismatched.join(', ')}`,
    };
  }
  result.identifiersMatch = true;

  // 5b. 封印 starter と templateInjection の照合 (#718)。注入の data.content だけを比べる
  //     (自己申告の templateName / contentHash 等は再生に使われないので見ない)。
  //     v1 は starter を取り出せないので not-evaluated とし、保証を増やさない。
  let starter: ExamStarterCheck;
  if (sealedStarter === null) {
    starter = { status: 'not-evaluated', reason: 'Legacy (v1) exam package has no machine-readable starter' };
  } else {
    // イベント列が無い proof は照合できないので matched にしない (fail-closed)。
    const events = proof.proof?.events;
    starter = Array.isArray(events)
      ? matchExamStarter(events, sealedStarter)
      : { status: 'mismatch', reason: 'Proof has no event list to check against the sealed starter' };
  }
  result.starter = starter;
  const starterMatches = starter.status !== 'mismatch';

  // 5c. 許可言語の照合 (#727)。proof.language (自己申告) が署名済み manifest の許可集合に入るか。
  //     チェーンの整合性とは別の「試験条件の違反」として束縛結果にだけ載せる。
  const language = checkExamLanguage(examAllowedLanguages(manifest.allowed.languages, starterLanguage), proof.language);
  result.language = language;
  const languageAllowed = language.status !== 'not-allowed';

  // 6. time-box (advisory)。実際の submission 時刻は外部 (Moodle)。
  const releaseMs = Date.parse(manifest.releaseTime);
  const deadlineMs = Date.parse(manifest.deadline);
  const windowCoherent = Number.isFinite(releaseMs) && Number.isFinite(deadlineMs) && releaseMs < deadlineMs;
  let withinWindow: boolean | null = null;
  if (options.submissionTimeMs !== undefined && windowCoherent) {
    withinWindow = options.submissionTimeMs >= releaseMs && options.submissionTimeMs <= deadlineMs;
  }
  result.timeBox = {
    releaseTime: manifest.releaseTime,
    deadline: manifest.deadline,
    windowCoherent,
    withinWindow,
  };

  // time-box は advisory (ADR-0013)。valid には合流させない — 遅延提出 (や早期提出) の
  // 扱いは提出窓を管理する Moodle 側の運用判断であって、暗号的束縛の検証失敗ではない。
  result.valid =
    result.packageSignatureValid &&
    result.packageHashMatches &&
    result.identifiersMatch &&
    result.rootMatches &&
    result.problemContentHashMatches &&
    starterMatches &&
    languageAllowed;
  if (!starterMatches) {
    result.reason = starter.reason;
  } else if (!languageAllowed) {
    result.reason = language.reason;
  }
  if (result.valid) {
    result.verifiedIds = {
      examId: manifest.examId,
      // v2: manifest.problemId は固定ラベル。bundle 検索 + per-problem hash で保護された値を使う。
      problemId: isV2 ? exam.problemId : manifest.problemId,
      variant: manifest.variant ?? null,
    };
  }
  return result;
}

// ============================================================================
// proof.exam ブロックの組み立て (editor / テストから使う)
// ============================================================================

/** proof の exam ブロックを既定の version / rootBinding で組み立てる入力 (= 永続化される束縛コンテキスト) */
export type BuildExamProofBlockInput = ExamSessionContext;

/** proof の exam ブロックを既定の version / rootBinding で組み立てる */
export function buildExamProofBlock(input: BuildExamProofBlockInput): ExamProofBlock {
  return {
    examProofVersion: EXAM_PROOF_VERSION,
    examId: input.examId,
    problemId: input.problemId,
    variant: input.variant,
    packageHash: input.packageHash,
    problemContentHash: input.problemContentHash,
    startToken: input.startToken,
    // v2 (N問バンドル, ADR-0012) は context が指定。省略時は単一問題 v1 (ADR-0006)。
    rootBinding: input.rootBinding ?? EXAM_ROOT_BINDING,
  };
}

/** 既定の Argon2id KDF パラメータ (ADR-0006 §1)。64 MiB / 3 iters / 1 lane */
export const DEFAULT_EXAM_KDF_PARAMS = { memKiB: 65536, iterations: 3, parallelism: 1 } as const;

/** package フォーマットバージョン定数の再エクスポート (生成ツール用) */
export { EXAM_PACKAGE_FORMAT_VERSION };
