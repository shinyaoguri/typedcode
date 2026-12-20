/**
 * `typing-proof@1` の式: ドメイン分離 hash・root・PoSW・event・最終 hash (#810 段階 A / #913)。
 *
 * 式の正本は docs/system-spec.md §4.11。固定ベクタ (`__tests__/fixtures/spec-vectors/typing-proof-1/`) が
 * この実装の出力を縛る。どの関数も入力を検査し、違反は `SpecV1Error` (code 付き) を投げる。
 *
 * legacy 1.2.0 の式 (`HashChainManager`・`verifyChain`・`computeExamChainRoot` など) とは別物で、
 * そちらには触らない (凍結 proof が縛る)。生成側と検証器への組み込みは #914。
 */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { iterateSha256HexSync } from '../../utils/hashUtils.js';
import { canonicalizeV1 } from './canonical.js';
import {
  EXAM_PACKAGE_SPEC_V1,
  MAX_IDENTIFIER_LENGTH_V1,
  POSW_ITERATIONS_V1,
  POSW_NONCE_HEX_V1,
  PROOF_METADATA_KEYS_V1,
  PROOF_MODES_V1,
  SHA256_HEX_V1,
  SPEC_V1_TAGS,
  START_TOKEN_V1,
  type ProofModeV1,
} from './constants.js';
import { SpecV1Error } from './errors.js';
import {
  requireBoundedString,
  requireCount,
  requireExactKeys,
  requireNonNegativeNumber,
  requirePattern,
  requirePlainObject,
} from './inputChecks.js';

// ============================================================================
// H(tag, body)
// ============================================================================

/** `SHA-256(UTF-8(s))` の小文字 hex (同期。`computeHash` と同じ値) */
function sha256Hex(s: string): string {
  return bytesToHex(sha256(utf8ToBytes(s)));
}

/**
 * ドメイン分離 hash `H(tag, body) = SHA-256(UTF-8(C([tag, body])))` (小文字 hex)。
 * 仕様の式は `SPEC_V1_TAGS` のタグで呼ぶ。tag を引数にしているのは、負のベクタ (タグの書き換え) を
 * 同じ手順で計算するため。
 */
export function taggedHashV1(tag: string, body: unknown): string {
  return sha256Hex(canonicalizeV1([tag, body]));
}

/**
 * fingerprint の hash: `SHA-256(UTF-8(C(components)))` (タグを付けない素の hex。#914)。
 * legacy は `JSON.stringify` と `deterministicStringify` の 2 通りを受けるが、typing-proof@1 は正準化 C の 1 通りだけ。
 * `components` は object であること (中身の項目は問わない。C が受けない値は拒否する)。
 */
export function computeFingerprintHashV1(components: unknown): string {
  return sha256Hex(canonicalizeV1(requirePlainObject(components, 'fingerprint.components')));
}

/** 最終内容の hash: 素の `SHA-256(UTF-8(content))` (legacy の `computeHash(content)` と同じ値。タグは付けない) */
export function computeContentHashV1(content: string): string {
  if (typeof content !== 'string') throw new SpecV1Error('field-invalid', 'content');
  return sha256Hex(content);
}

// ============================================================================
// root
// ============================================================================

/** root の anchor。版で違うのは、exam の anchor が名乗る問題パッケージの仕様 (`PackageSpec`) だけ (typing-proof@2 と共有) */
export type RootAnchorOf<PackageSpec extends string> =
  | { type: 'none' }
  | { type: 'session'; serverNonce: string }
  | {
      type: 'exam';
      packageSpec: PackageSpec;
      packageHash: string;
      startToken: string;
      problemId: string;
      problemContentHash: string;
    };

export interface RootInputOf<PackageSpec extends string> {
  mode: ProofModeV1;
  fingerprintHash: string;
  nonce: string;
  anchor: RootAnchorOf<PackageSpec>;
}

export type RootAnchorV1 = RootAnchorOf<typeof EXAM_PACKAGE_SPEC_V1>;
export type RootInputV1 = RootInputOf<typeof EXAM_PACKAGE_SPEC_V1>;

const ROOT_INPUT_KEYS = ['mode', 'fingerprintHash', 'nonce', 'anchor'] as const;
const ANCHOR_KEYS: Readonly<Record<RootAnchorV1['type'], readonly string[]>> = {
  none: ['type'],
  session: ['type', 'serverNonce'],
  exam: ['type', 'packageSpec', 'packageHash', 'startToken', 'problemId', 'problemContentHash'],
};

function validateAnchor<PackageSpec extends string>(raw: unknown, packageSpec: PackageSpec): RootAnchorOf<PackageSpec> {
  const anchor = requirePlainObject(raw, 'anchor');
  const type = anchor.type;
  if (type !== 'none' && type !== 'session' && type !== 'exam') throw new SpecV1Error('anchor-invalid', 'anchor.type');
  requireExactKeys(anchor, ANCHOR_KEYS[type], 'anchor');
  if (type === 'session') {
    requirePattern(anchor.serverNonce, SHA256_HEX_V1, 'anchor.serverNonce');
  } else if (type === 'exam') {
    if (anchor.packageSpec !== packageSpec) throw new SpecV1Error('anchor-invalid', 'anchor.packageSpec');
    requirePattern(anchor.packageHash, SHA256_HEX_V1, 'anchor.packageHash');
    requirePattern(anchor.startToken, START_TOKEN_V1, 'anchor.startToken');
    requireBoundedString(anchor.problemId, MAX_IDENTIFIER_LENGTH_V1, 'anchor.problemId');
    requirePattern(anchor.problemContentHash, SHA256_HEX_V1, 'anchor.problemContentHash');
  }
  return anchor as unknown as RootAnchorOf<PackageSpec>;
}

/**
 * root の入力を検査する。`mode === 'exam'` ⇔ `anchor.type === 'exam'`、キー集合は完全一致、exam の anchor は
 * `packageSpec` の問題パッケージだけを受ける (版ごとの入口は `validateRootInputV1` と typing-proof@2 の `validateRootInputV2`)
 */
export function validateRootInputOf<PackageSpec extends string>(
  raw: unknown,
  packageSpec: PackageSpec
): RootInputOf<PackageSpec> {
  const input = requirePlainObject(raw, 'root');
  requireExactKeys(input, ROOT_INPUT_KEYS, 'root');
  if (!(PROOF_MODES_V1 as readonly unknown[]).includes(input.mode)) throw new SpecV1Error('mode-invalid', 'mode');
  requirePattern(input.fingerprintHash, SHA256_HEX_V1, 'fingerprintHash');
  requirePattern(input.nonce, SHA256_HEX_V1, 'nonce');
  const anchor = validateAnchor(input.anchor, packageSpec);
  if ((input.mode === 'exam') !== (anchor.type === 'exam')) throw new SpecV1Error('mode-anchor-mismatch', 'mode');
  return input as unknown as RootInputOf<PackageSpec>;
}

/** typing-proof@1 の root の入力を検査する (exam の anchor は exam-package@1 だけ) */
export function validateRootInputV1(raw: unknown): RootInputV1 {
  return validateRootInputOf(raw, EXAM_PACKAGE_SPEC_V1);
}

/** `root = H("typedcode:typing-proof@1:root", {mode, fingerprintHash, nonce, anchor})` */
export function computeRootV1(input: RootInputV1): string {
  return taggedHashV1(SPEC_V1_TAGS.root, validateRootInputV1(input));
}

// ============================================================================
// event と PoSW
// ============================================================================

/** E⁻: event のうち hash の対象 (posw 以外)。legacy の `pickHashedEventFields` と同じ項目 */
export interface HashedEventFieldsV1 {
  sequence: number;
  timestamp: number;
  type: string;
  inputType: string | null;
  data: unknown;
  rangeOffset: number | null;
  rangeLength: number | null;
  range: Record<string, unknown> | null;
  previousHash: string;
}

export interface PoswV1 {
  iterations: number;
  nonce: string;
  intermediateHash: string;
  computeTimeMs: number;
}

/** event として受ける形 (hash の対象外の項目 `hash`・`description` などが付いていてもよい。射影で落とす) */
export type EventLikeV1 = { readonly [key: string]: unknown };

const POSW_KEYS = ['iterations', 'nonce', 'intermediateHash', 'computeTimeMs'] as const;

function nullable<T>(value: unknown, check: (v: unknown) => T): T | null {
  return value === undefined || value === null ? null : check(value);
}

/**
 * event を E⁻ に射影して検査する。欠けた項目 (`undefined`) は null にする。
 * `previousHash` は常に 64 桁の hex (event #0 は root を指す)。
 */
export function pickHashedEventFieldsV1(event: EventLikeV1): HashedEventFieldsV1 {
  requirePlainObject(event, 'event');
  const timestamp = event.timestamp;
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) throw new SpecV1Error('field-invalid', 'timestamp');
  const inputType = nullable(event.inputType, (v) => {
    if (typeof v !== 'string') throw new SpecV1Error('field-invalid', 'inputType');
    return v;
  });
  const range = nullable(event.range, (v) => requirePlainObject(v, 'range'));
  return {
    sequence: requireCount(event.sequence, 'sequence'),
    timestamp,
    type: requireBoundedString(event.type, MAX_IDENTIFIER_LENGTH_V1, 'type'),
    inputType,
    data: event.data === undefined ? null : event.data,
    rangeOffset: nullable(event.rangeOffset, (v) => requireCount(v, 'rangeOffset')),
    rangeLength: nullable(event.rangeLength, (v) => requireCount(v, 'rangeLength')),
    range,
    previousHash: requirePattern(event.previousHash, SHA256_HEX_V1, 'previousHash'),
  };
}

/** posw を検査する。`iterations` は仕様の定数 (1,000) と一致しなければ拒否する */
export function validatePoswV1(raw: unknown): PoswV1 {
  const posw = requirePlainObject(raw, 'posw');
  requireExactKeys(posw, POSW_KEYS, 'posw');
  if (posw.iterations !== POSW_ITERATIONS_V1) throw new SpecV1Error('posw-iterations-mismatch', 'posw.iterations');
  return {
    iterations: POSW_ITERATIONS_V1,
    nonce: requirePattern(posw.nonce, POSW_NONCE_HEX_V1, 'posw.nonce'),
    intermediateHash: requirePattern(posw.intermediateHash, SHA256_HEX_V1, 'posw.intermediateHash'),
    computeTimeMs: requireNonNegativeNumber(posw.computeTimeMs, 'posw.computeTimeMs'),
  };
}

/** PoSW の種 `x1 = H("typedcode:typing-proof@1:posw-seed", {event: E⁻, nonce})` */
export function computePoswSeedV1(event: EventLikeV1, nonce: string): string {
  const body = {
    event: pickHashedEventFieldsV1(event),
    nonce: requirePattern(nonce, POSW_NONCE_HEX_V1, 'posw.nonce'),
  };
  return taggedHashV1(SPEC_V1_TAGS.poswSeed, body);
}

/**
 * PoSW の `intermediateHash = x1000`。`x(k+1) = SHA-256(ASCII(hex(xk)))`、SHA-256 の呼び出しは種を含めて計 1,000 回。
 * 反復数は仕様の定数で、引数でもファイルからも受け取らない。
 */
export function computePoswIntermediateHashV1(event: EventLikeV1, nonce: string): string {
  // iterateSha256HexSync(s, n) は SHA-256(UTF-8(s)) を 1 回目に数える = x1 = H(posw-seed, body)
  return iterateSha256HexSync(computePoswSeedInputV1(event, nonce), POSW_ITERATIONS_V1);
}

/**
 * PoSW の種の入力文字列 `C(["typedcode:typing-proof@1:posw-seed", {event: E⁻, nonce}])`。
 * `x1 = SHA-256(UTF-8(これ))`。記録側 (TypingProof) はこれを Worker に渡し、Worker は正準化を持たずに
 * `SHA-256` の反復だけをする (`iterateSha256HexSync(これ, 1000)` = `computePoswIntermediateHashV1`)。
 */
export function computePoswSeedInputV1(event: EventLikeV1, nonce: string): string {
  const body = {
    event: pickHashedEventFieldsV1(event),
    nonce: requirePattern(nonce, POSW_NONCE_HEX_V1, 'posw.nonce'),
  };
  return canonicalizeV1([SPEC_V1_TAGS.poswSeed, body]);
}

/** event の posw が仕様の反復数で、`intermediateHash` が再計算と一致するか */
export function verifyPoswV1(event: EventLikeV1): boolean {
  const posw = validatePoswV1(event.posw);
  return computePoswIntermediateHashV1(event, posw.nonce) === posw.intermediateHash;
}

/**
 * event の hash `h_i = H("typedcode:typing-proof@1:event", {...E⁻, posw: {iterations, nonce, intermediateHash, computeTimeMs}})`。
 * PoSW の再計算はしない (`verifyPoswV1`)。`posw.iterations !== 1000` は拒否する。
 */
export function computeEventHashV1(event: EventLikeV1): string {
  const fields = pickHashedEventFieldsV1(event);
  const posw = validatePoswV1(event.posw);
  return taggedHashV1(SPEC_V1_TAGS.event, { ...fields, posw });
}

// ============================================================================
// 最終 hash
// ============================================================================

export interface ProofMetadataV1 {
  totalEvents: number;
  pasteEvents: number;
  internalPasteEvents: number;
  dropEvents: number;
  insertEvents: number;
  deleteEvents: number;
  bulkInsertEvents: number;
  totalTypingTime: number;
  averageTypingSpeed: number;
}

export interface FinalHashInputV1 {
  initialEventChainHash: string;
  finalEventChainHash: string;
  finalContentHash: string;
  fingerprintHash: string;
  nonce: string;
  metadata: ProofMetadataV1;
}

const FINAL_INPUT_KEYS = [
  'initialEventChainHash',
  'finalEventChainHash',
  'finalContentHash',
  'fingerprintHash',
  'nonce',
  'metadata',
] as const;
const METADATA_COUNT_KEYS = PROOF_METADATA_KEYS_V1.filter(
  (key) => key !== 'totalTypingTime' && key !== 'averageTypingSpeed'
);

/** 最終 hash の入力を検査する。metadata は legacy と同じ 9 項目が全て必須 */
export function validateFinalHashInputV1(raw: unknown): FinalHashInputV1 {
  const input = requirePlainObject(raw, 'final');
  requireExactKeys(input, FINAL_INPUT_KEYS, 'final');
  for (const key of ['initialEventChainHash', 'finalEventChainHash', 'finalContentHash', 'fingerprintHash', 'nonce']) {
    requirePattern(input[key], SHA256_HEX_V1, key);
  }
  const metadata = requirePlainObject(input.metadata, 'metadata');
  requireExactKeys(metadata, PROOF_METADATA_KEYS_V1, 'metadata');
  for (const key of METADATA_COUNT_KEYS) requireCount(metadata[key], `metadata.${key}`);
  requireNonNegativeNumber(metadata.totalTypingTime, 'metadata.totalTypingTime');
  requireNonNegativeNumber(metadata.averageTypingSpeed, 'metadata.averageTypingSpeed');
  return input as unknown as FinalHashInputV1;
}

/**
 * `H("typedcode:typing-proof@1:final", {initialEventChainHash, finalEventChainHash, finalContentHash, fingerprintHash, nonce, metadata})`。
 * mode・anchor・言語はここに入れない (root とチェーンが正本で、検証器が導いて申告値と照合する。#914)。
 */
export function computeFinalHashV1(input: FinalHashInputV1): string {
  return taggedHashV1(SPEC_V1_TAGS.final, validateFinalHashInputV1(input));
}
