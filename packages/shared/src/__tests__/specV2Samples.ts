/**
 * typing-proof@2 の式と検査のテスト (#1140) で使う入力と、**実装と独立に組んだ**期待値の計算。
 *
 * - 期待値は node:crypto の SHA-256 と、ここの `jcs` (キーを並べた `JSON.stringify`) で計算する。`specs/` の正準化 C・
 *   ドメイン分離 hash・タグの定数は使わない (使うと、実装の誤りが期待値にも入る)
 * - ここの値は固定ベクタではない。固定ベクタは `fixtures/spec-vectors/typing-proof-2/` (作り直さない) にあり、
 *   `specV2Vectors.test.ts` が突き合わせる
 */

import { createHash } from 'node:crypto';
import { SpecV1Error } from '../specs/typingProofV1/errors.js';

export type Json = Record<string, unknown>;

export function sha256Hex(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

/** RFC 8785 のうち、テストの値 (ASCII のキー・有限の数・整形式の文字列) に要る分だけ */
export function jcs(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(jcs).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const obj = value as Json;
    const members = Object.keys(obj).sort();
    return `{${members.map((key) => `${JSON.stringify(key)}:${jcs(obj[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** `H(tag, body)` を仕様の文章から書き下したもの */
export function expectedHash(tag: string, body: unknown): string {
  return sha256Hex(jcs([tag, body]));
}

/** 拒否の理由と場所。受け入れたら `'accepted'` */
export function rejectionOf(fn: () => unknown): { code: string; path: string | undefined } | 'accepted' {
  try {
    fn();
    return 'accepted';
  } catch (error) {
    if (error instanceof SpecV1Error) return { code: error.code, path: error.path };
    throw error;
  }
}

/** 1 か所だけ書き換えた複製 (path は `a.b` の形) */
export function withField<T>(value: T, path: string, replacement: unknown): T {
  const copy = structuredClone(value) as Json;
  const keys = path.split('.');
  let node = copy;
  for (const key of keys.slice(0, -1)) node = node[key] as Json;
  node[keys.at(-1) as string] = replacement;
  return copy as T;
}

/** キーを 1 つ除いた複製 */
export function withoutKey(value: object, key: string): Json {
  const copy = structuredClone(value) as Json;
  delete copy[key];
  return copy;
}

export const HEX_A = 'a'.repeat(64);
export const HEX_B = 'b'.repeat(64);
export const SIGNATURE_HEX = '0123456789abcdef'.repeat(8);

const FINGERPRINT_COMPONENTS = { lang: 'ja-JP', tz: 'Asia/Tokyo' };
const FINGERPRINT_HASH = sha256Hex(jcs(FINGERPRINT_COMPONENTS));
const ROOT_NONCE = sha256Hex('spec v2 sample: root nonce');
export const SERVER_NONCE = sha256Hex('spec v2 sample: server nonce');

// ============================================================================
// root
// ============================================================================

export const NONE_ROOT = {
  mode: 'casual' as const,
  fingerprintHash: FINGERPRINT_HASH,
  nonce: ROOT_NONCE,
  anchor: { type: 'none' as const },
};
export const SESSION_ROOT = {
  ...NONE_ROOT,
  mode: 'class' as const,
  anchor: { type: 'session' as const, serverNonce: SERVER_NONCE },
};
export const EXAM_ROOT = {
  ...NONE_ROOT,
  mode: 'exam' as const,
  anchor: {
    type: 'exam' as const,
    packageSpec: 'exam-package@2' as const,
    packageHash: sha256Hex('spec v2 sample: package'),
    startToken: 'K7M2Q9XR',
    problemId: 'p1',
    problemContentHash: sha256Hex('spec v2 sample: problem'),
  },
};

// ============================================================================
// event
// ============================================================================

const NO_RANGE = { inputType: null, rangeOffset: null, rangeLength: null, range: null };

/** 1 文字の打鍵 */
export const TYPE_EVENT = {
  sequence: 2,
  timestamp: 12.5,
  type: 'contentChange',
  inputType: 'insertText',
  data: 'i',
  rangeOffset: 0,
  rangeLength: 0,
  range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 },
  edit: { kind: 'type', group: 0, replacementSource: null },
  previousHash: HEX_A,
};

/** 「すべて置換」による編集の 1 つ */
export const REPLACE_ALL_EVENT = {
  ...TYPE_EVENT,
  inputType: 'replaceContent',
  data: 'xy',
  rangeLength: 1,
  edit: { kind: 'replaceAll', group: 3, replacementSource: 'pasted' },
};

/** コードの編集ではないイベント */
export function plainEvent(type: string, data: unknown): Json {
  return { sequence: 2, timestamp: 12.5, type, data, ...NO_RANGE, edit: null, previousHash: HEX_A };
}

// ============================================================================
// payload
// ============================================================================

export const TOKEN_PAYLOAD = {
  kind: 'session-token',
  specVersion: 2,
  proofSpec: 'typing-proof@2',
  sessionId: 'spec-v2-session',
  serverNonce: SERVER_NONCE,
  fingerprintHash: FINGERPRINT_HASH,
  issuedAt: '2026-12-01T00:00:00.000Z',
  turnstileVerified: true,
  hostname: 'typedcode.dev',
  action: 'create_tab',
} as const;

export const CHECKPOINT_PAYLOAD = {
  kind: 'signed-checkpoint',
  specVersion: 2,
  proofSpec: 'typing-proof@2',
  sessionId: 'spec-v2-session',
  tabId: 'spec-v2-tab',
  checkpointIndex: 0,
  eventIndex: 2,
  initialEventChainHash: sha256Hex('spec v2 sample: root'),
  chainHash: sha256Hex('spec v2 sample: chain'),
  contentHash: sha256Hex('spec v2 sample: content'),
  previousSignedCheckpointHash: null,
  totalEventsSincePrevious: 3,
  clientTimestamp: '2026-12-01T00:00:00.900Z',
  serverTimestamp: '2026-12-01T00:00:01.000Z',
  firstSeenAt: '2026-12-01T00:00:01.000Z',
} as const;

/** `@2` の payload を、`@1` の payload に直したもの (識別子と `poswIterations` だけが違う) */
export function asV1Payload(payload: object): Json {
  return { ...payload, specVersion: 1, proofSpec: 'typing-proof@1', poswIterations: 1000 };
}

export const SEB_PAYLOAD = {
  kind: 'seb-attestation',
  specVersion: 1,
  proofSpec: 'typing-proof@2',
  sessionId: 'spec-v2-session',
  chainHash: HEX_A,
  url: 'https://typedcode.dev/seb/exam?sebNonce=abc.def',
  nonce: 'abc.def',
  configKeyHash: sha256Hex('spec v2 sample: config key'),
  browserExamKeyHash: null,
  serverTimestamp: '2026-12-01T00:00:01.000Z',
  environment: 'production',
} as const;

export function envelopeOf(payload: unknown): Json {
  return { payload, signature: SIGNATURE_HEX, keyId: 'spec-v2-key', algorithm: 'ECDSA-P256' };
}

// ============================================================================
// proof
// ============================================================================

/** 小さな `typing-proof@2` の proof (言語の記録・検索・打鍵)。hash はすべて上の独立した計算で求める */
export function sampleProof() {
  const root = expectedHash('typedcode:typing-proof@2:root', NONE_ROOT);
  const bodies = [
    { ...plainEvent('languageSet', { language: 'c' }) },
    { ...plainEvent('searchPerformed', EVENT_DATA.searchPerformed) },
    { ...TYPE_EVENT },
  ];
  let previousHash = root;
  const events = bodies.map((body, sequence) => {
    const fields = { ...body, sequence, timestamp: sequence * 10.5, previousHash };
    previousHash = expectedHash('typedcode:typing-proof@2:event', fields);
    return { ...fields, hash: previousHash };
  });
  const content = 'i';
  const typingProofData = {
    initialEventChainHash: root,
    finalEventChainHash: previousHash,
    finalContentHash: sha256Hex(content),
    fingerprintHash: FINGERPRINT_HASH,
    nonce: ROOT_NONCE,
    metadata: {
      totalEvents: events.length,
      pasteEvents: 0,
      internalPasteEvents: 0,
      dropEvents: 0,
      insertEvents: 1,
      deleteEvents: 0,
      bulkInsertEvents: 0,
      totalTypingTime: 21,
      averageTypingSpeed: 0.1 + 0.2,
    },
  };
  return {
    kind: 'typing-proof',
    specVersion: 2,
    mode: NONE_ROOT.mode,
    language: 'c',
    fingerprint: { hash: FINGERPRINT_HASH, components: FINGERPRINT_COMPONENTS },
    typingProofHash: expectedHash('typedcode:typing-proof@2:final', typingProofData),
    typingProofData,
    proof: { totalEvents: events.length, finalHash: previousHash, startTime: 0, endTime: 21, events },
    content,
  };
}

/** `data` の形を仕様が決めているイベントの、正しい `data` */
export const EVENT_DATA: Readonly<Record<string, Json>> = {
  searchPerformed: {
    query: { text: 'count', length: 5 },
    querySource: 'typed',
    regex: false,
    matchCase: true,
    wholeWord: false,
  },
  replacePerformed: {
    query: { text: 'a', length: 1 },
    querySource: 'internal',
    regex: true,
    matchCase: false,
    wholeWord: true,
    replacement: { text: 'xy', length: 2 },
    replacementSource: 'pasted',
    preserveCase: false,
    group: 3,
    matchCount: 2,
  },
  sebAttestation: envelopeOf(SEB_PAYLOAD),
  sebAbsent: {},
  screenshotFailed: { captureType: 'periodic', reason: 'frame-unavailable' },
  checkpointReceived: { checkpointIndex: 0, envelopeHash: HEX_B },
  environmentProbe: {
    webdriver: false,
    automationGlobals: [],
    editorAssist: null,
    trigger: 'resume',
    status: 'ok',
  },
};
