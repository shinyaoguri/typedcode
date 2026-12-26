/**
 * 新仕様の式のうち、版によらない部分 (#810 段階 A / #913): ドメイン分離 hash・fingerprint と内容の hash・root とイベントと
 * 最終 hash の入力の検査。タグを付けて hash にする式は、版ごとの側 (`typingProofV2/formulas.ts`) が持つ。
 *
 * 式の正本は docs/system-spec.md §4.11・§4.12。どの関数も入力を検査し、違反は `SpecV1Error` (code 付き) を投げる。
 * legacy 1.2.0 の式 (`HashChainManager`・`verifyChain`・`computeExamChainRoot` など) とは別物で、そちらには触らない。
 */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalizeV1 } from './canonical.js';
import {
  MAX_IDENTIFIER_LENGTH_V1,
  PROOF_METADATA_KEYS_V1,
  PROOF_MODES_V1,
  SHA256_HEX_V1,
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
 * legacy は `JSON.stringify` と `deterministicStringify` の 2 通りを受けるが、新仕様は正準化 C の 1 通りだけ。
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

const ROOT_INPUT_KEYS = ['mode', 'fingerprintHash', 'nonce', 'anchor'] as const;
const ANCHOR_KEYS: Readonly<Record<RootAnchorOf<string>['type'], readonly string[]>> = {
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
 * `packageSpec` の問題パッケージだけを受ける (版ごとの入口は typing-proof@2 の `validateRootInputV2`)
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

// ============================================================================
// event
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

/** event として受ける形 (hash の対象外の項目 `hash`・`description` などが付いていてもよい。射影で落とす) */
export type EventLikeV1 = { readonly [key: string]: unknown };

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
