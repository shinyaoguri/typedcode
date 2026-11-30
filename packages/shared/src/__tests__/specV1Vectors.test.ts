/**
 * 新仕様 typing-proof@1 の式を固定ベクタで縛る (#810 段階 A / #913、system-spec §4.11)。
 *
 * `fixtures/spec-vectors/typing-proof-1/` は一度だけ生成した値で、**作り直さない** (README.md)。
 * このテストが落ちたら、ベクタではなく `specs/typingProofV1/` の式が仕様からずれている。
 *
 * - 正のベクタ: root (3 種)・PoSW (1,000 反復)・event・最終 hash・token・署名 cp・問題パッケージを再計算して一致する
 * - 負のベクタ: kind / specVersion だけの書き換え・iterations 10000・legacy の token・署名の流用・legacy の式が
 *   拒否されるか一致しない (#810 の条件 2 の式の段)
 * - 各式の body の 1 項目を変えると hash が変わる
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { canonicalizeV1 } from '../specs/typingProofV1/canonical.js';
import {
  CONTENT_EVENT_TYPES_V1,
  EXAM_PACKAGE_KIND,
  EXAM_PACKAGE_SPEC_V1,
  POSW_ITERATIONS_V1,
  SESSION_TOKEN_KIND,
  SESSION_TOKEN_SPEC_V1,
  SIGNED_CHECKPOINT_KIND,
  SIGNED_CHECKPOINT_SPEC_V1,
  SPEC_V1_TAGS,
  SPEC_VERSION_V1,
  TYPING_PROOF_KIND,
  TYPING_PROOF_SPEC_V1,
  TYPING_PROOF_V1_COMPANION_SPECS,
} from '../specs/typingProofV1/constants.js';
import { SpecV1Error, type SpecV1ErrorCode } from '../specs/typingProofV1/errors.js';
import {
  validateExamKdfParamsV1,
  validateExamPackageCoreV1,
  computeExamPackageHashV1,
  signExamPackageCoreV1,
  verifyExamPackageCoreSignatureV1,
  type ExamPackageCoreV1,
} from '../specs/typingProofV1/examPackage.js';
import {
  computeContentHashV1,
  computeEventHashV1,
  computeFinalHashV1,
  computePoswIntermediateHashV1,
  computePoswSeedV1,
  computeRootV1,
  pickHashedEventFieldsV1,
  taggedHashV1,
  verifyPoswV1,
  type FinalHashInputV1,
  type RootInputV1,
} from '../specs/typingProofV1/formulas.js';
import { deriveLanguageHistoryV1, type LanguageHistoryEventV1 } from '../specs/typingProofV1/languageHistory.js';
import {
  computeCheckpointLinkHashV1,
  createSessionTokenV1,
  createSignedCheckpointV1,
  validateSessionTokenPayloadV1,
  validateSignedCheckpointPayloadV1,
  verifySessionTokenV1,
  verifySignedCheckpointV1,
  type SessionTokenPayloadV1,
  type SignedCheckpointPayloadV1,
} from '../specs/typingProofV1/payloads.js';
import { importVerifyKeyV1, verifyCanonicalSignatureV1 } from '../specs/typingProofV1/signatures.js';
import { computeHash, iterateSha256HexSync } from '../utils/hashUtils.js';

const VECTOR_DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'spec-vectors', 'typing-proof-1');

function load<T>(name: string): T {
  return JSON.parse(readFileSync(join(VECTOR_DIR, name), 'utf8')) as T;
}

type Json = Record<string, unknown>;
interface EnvelopeJson {
  payload: Json;
  signature: string;
  keyId: string;
  algorithm: string;
}

const rootVector = load<{ tag: string; cases: { name: string; input: RootInputV1; root: string }[] }>('root.json');
const eventVector = load<{
  poswIterations: number;
  root: { input: RootInputV1; root: string };
  events: { event: Json & { posw: Json }; poswSeed: string; hash: string }[];
  languageHistory: unknown;
}>('event.json');
const finalVector = load<{ content: string; input: FinalHashInputV1; finalHash: string }>('final.json');
const tokenVector = load<{ publicKeyJwk: JsonWebKey; signingInput: string; envelope: EnvelopeJson }>(
  'session-token.json'
);
const checkpointVector = load<{
  publicKeyJwk: JsonWebKey;
  checkpoints: { envelope: EnvelopeJson; signingInput: string; linkHash: string }[];
}>('signed-checkpoint.json');
const examVector = load<{
  publicKeyJwk: JsonWebKey;
  core: ExamPackageCoreV1;
  signingInput: string;
  packageHash: string;
  signature: string;
}>('exam-package.json');
const negativeVector = load<{
  sessionTokenPayloads: { name: string; payload: Json; code: SpecV1ErrorCode }[];
  signedCheckpointPayloads: { name: string; payload: Json; code: SpecV1ErrorCode }[];
  envelopeCrossUse: { name: string; verifyAs: 'session-token' | 'signed-checkpoint'; code: SpecV1ErrorCode }[];
  rootTagRewrites: { name: string; tag: string; input: RootInputV1; hash: string }[];
  rootInputs: { name: string; input: Json; code: SpecV1ErrorCode }[];
  events: { name: string; event: Json; code: SpecV1ErrorCode }[];
  legacyFormulas: {
    root: { value: string; newRoot: string };
    typingProofHash: { proofData: unknown; value: string; newFinalHash: string };
  };
}>('negative.json');

function codeOf(fn: () => unknown): SpecV1ErrorCode | 'accepted' {
  try {
    fn();
    return 'accepted';
  } catch (error) {
    if (error instanceof SpecV1Error) return error.code;
    throw error;
  }
}

/** 1 か所だけ書き換えた複製 (path は `a.b` の形) */
function withField<T>(value: T, path: string, replacement: unknown): T {
  const copy = structuredClone(value) as Json;
  const keys = path.split('.');
  let node = copy;
  for (const key of keys.slice(0, -1)) node = node[key] as Json;
  node[keys[keys.length - 1] as string] = replacement;
  return copy as T;
}

/** 署名の hex の 1 バイト (先頭) を変える */
function flipFirstByte(hex: string): string {
  const first = Number.parseInt(hex.slice(0, 2), 16) ^ 0x01;
  return first.toString(16).padStart(2, '0') + hex.slice(2);
}

const HEX_A = 'a'.repeat(64);
/** `Date.parse` が読む 29 文字の時刻 (後ろの空白も読む。長さの上限 40 を確かめるのに使う) */
const GMT_TIMESTAMP = 'Tue, 01 Dec 2026 00:00:00 GMT';

// ============================================================================
// 識別子と組み合わせ
// ============================================================================

describe('typing-proof@1 identifiers', () => {
  it('lets typing-proof@1 combine with exactly exam-package@1, session-token@1 and signed-checkpoint@1', () => {
    expect([...TYPING_PROOF_V1_COMPANION_SPECS].sort()).toEqual([
      'exam-package@1',
      'session-token@1',
      'signed-checkpoint@1',
    ]);
  });

  it('spells each spec identifier as kind@specVersion', () => {
    expect(
      [TYPING_PROOF_KIND, EXAM_PACKAGE_KIND, SESSION_TOKEN_KIND, SIGNED_CHECKPOINT_KIND].map(
        (kind) => `${kind}@${SPEC_VERSION_V1}`
      )
    ).toEqual([TYPING_PROOF_SPEC_V1, EXAM_PACKAGE_SPEC_V1, SESSION_TOKEN_SPEC_V1, SIGNED_CHECKPOINT_SPEC_V1]);
  });

  it('names the four specs typing-proof@1, exam-package@1, session-token@1 and signed-checkpoint@1', () => {
    expect([TYPING_PROOF_SPEC_V1, EXAM_PACKAGE_SPEC_V1, SESSION_TOKEN_SPEC_V1, SIGNED_CHECKPOINT_SPEC_V1]).toEqual([
      'typing-proof@1',
      'exam-package@1',
      'session-token@1',
      'signed-checkpoint@1',
    ]);
  });

  it('fixes the PoSW iteration count of typing-proof@1 at 1000', () => {
    expect(POSW_ITERATIONS_V1).toBe(eventVector.poswIterations);
  });
});

// ============================================================================
// root
// ============================================================================

describe('computeRootV1 against root.json', () => {
  it.each(rootVector.cases)('recomputes the root of "$name"', ({ input, root }) => {
    expect(computeRootV1(input)).toBe(root);
  });

  it('records the root tag of the spec', () => {
    expect(rootVector.tag).toBe(SPEC_V1_TAGS.root);
  });

  it('binds the exam anchor to the packageHash of exam-package.json', () => {
    const exam = rootVector.cases.find((c) => c.input.anchor.type === 'exam')!;
    expect((exam.input.anchor as { packageHash: string }).packageHash).toBe(examVector.packageHash);
  });
});

describe('computeRootV1 changes with every body field', () => {
  const session = rootVector.cases[1]!;
  const exam = rootVector.cases[2]!;
  const fieldChanges: [string, RootInputV1, string, unknown][] = [
    ['mode', rootVector.cases[0]!.input, 'mode', 'class'],
    ['fingerprintHash', session.input, 'fingerprintHash', HEX_A],
    ['nonce', session.input, 'nonce', HEX_A],
    ['anchor.serverNonce', session.input, 'anchor.serverNonce', HEX_A],
    ['anchor.packageHash', exam.input, 'anchor.packageHash', HEX_A],
    ['anchor.startToken', exam.input, 'anchor.startToken', 'K7M2Q9XS'],
    ['anchor.problemId', exam.input, 'anchor.problemId', 'p2'],
    ['anchor.problemContentHash', exam.input, 'anchor.problemContentHash', HEX_A],
  ];

  it.each(fieldChanges)('changes the root when %s changes', (_name, input, path, replacement) => {
    expect(computeRootV1(withField(input, path, replacement))).not.toBe(computeRootV1(input));
  });

  it('changes the root when the anchor type changes from none to session', () => {
    const none = rootVector.cases[0]!.input;
    const anchored = { ...none, anchor: { type: 'session', serverNonce: HEX_A } } as RootInputV1;
    expect(computeRootV1(anchored)).not.toBe(computeRootV1(none));
  });
});

describe('validateRootInputV1 rejections', () => {
  const session = rootVector.cases[1]!.input;
  const exam = rootVector.cases[2]!.input;
  const rejections: [string, unknown, SpecV1ErrorCode][] = [
    ['a non-object input', 'root', 'not-an-object'],
    ['an unknown top-level key', { ...session, version: '1.2.0' }, 'key-set-mismatch'],
    [
      'a missing top-level key',
      { mode: session.mode, fingerprintHash: session.fingerprintHash, anchor: session.anchor },
      'key-set-mismatch',
    ],
    ['an unknown mode', { ...session, mode: 'practice' }, 'mode-invalid'],
    ['an uppercase fingerprintHash', { ...session, fingerprintHash: HEX_A.toUpperCase() }, 'field-invalid'],
    ['a 32-hex nonce', { ...session, nonce: 'a'.repeat(32) }, 'field-invalid'],
    ['an unknown anchor type', { ...session, anchor: { type: 'server' } }, 'anchor-invalid'],
    ['a non-object anchor', { ...session, anchor: null }, 'not-an-object'],
    [
      'an extra key in the none anchor',
      { ...session, anchor: { type: 'none', serverNonce: HEX_A } },
      'key-set-mismatch',
    ],
    ['a session anchor without serverNonce', { ...session, anchor: { type: 'session' } }, 'key-set-mismatch'],
    ['a short serverNonce', withField(session, 'anchor.serverNonce', 'a'.repeat(63)), 'field-invalid'],
    ['an exam anchor with an extra key', withField(exam, 'anchor.rootBinding', 'v2'), 'key-set-mismatch'],
    ['a lowercase startToken', withField(exam, 'anchor.startToken', 'k7m2q9xr'), 'field-invalid'],
    ['a startToken with a separator', withField(exam, 'anchor.startToken', 'K7M2-Q9XR'), 'field-invalid'],
    ['an empty startToken', withField(exam, 'anchor.startToken', ''), 'field-invalid'],
    ['an empty problemId', withField(exam, 'anchor.problemId', ''), 'field-invalid'],
    ['a non-hex packageHash', withField(exam, 'anchor.packageHash', 'g'.repeat(64)), 'field-invalid'],
    ['a non-hex problemContentHash', withField(exam, 'anchor.problemContentHash', null), 'field-invalid'],
    ['casual mode with an exam anchor', { ...exam, mode: 'casual' }, 'mode-anchor-mismatch'],
    ['exam mode without an anchor', { ...session, mode: 'exam', anchor: { type: 'none' } }, 'mode-anchor-mismatch'],
  ];

  it.each(rejections)('rejects %s', (_name, input, code) => {
    expect(codeOf(() => computeRootV1(input as RootInputV1))).toBe(code);
  });

  it.each(['casual', 'class', 'assignment'] as const)('accepts %s mode with a session anchor', (mode) => {
    expect(codeOf(() => computeRootV1({ ...session, mode }))).toBe('accepted');
  });

  it('accepts a 64-character startToken', () => {
    expect(codeOf(() => computeRootV1(withField(exam, 'anchor.startToken', 'Z'.repeat(64))))).toBe('accepted');
  });

  it('rejects a 65-character startToken', () => {
    expect(codeOf(() => computeRootV1(withField(exam, 'anchor.startToken', 'Z'.repeat(65))))).toBe('field-invalid');
  });

  it('accepts a 200-character problemId', () => {
    expect(codeOf(() => computeRootV1(withField(exam, 'anchor.problemId', 'p'.repeat(200))))).toBe('accepted');
  });

  it('rejects a 201-character problemId', () => {
    expect(codeOf(() => computeRootV1(withField(exam, 'anchor.problemId', 'p'.repeat(201))))).toBe('field-invalid');
  });
});

// ============================================================================
// PoSW と event
// ============================================================================

describe('event chain against event.json', () => {
  const events = eventVector.events;

  it('recomputes the session-anchored root the chain starts from', () => {
    expect(computeRootV1(eventVector.root.input)).toBe(eventVector.root.root);
  });

  it('starts the chain at the root', () => {
    expect(events[0]!.event.previousHash).toBe(eventVector.root.root);
  });

  it.each(events.slice(1).map((e, i) => [i + 1, e] as const))(
    'links event %i to the hash of the previous event',
    (i, { event }) => {
      expect(event.previousHash).toBe(events[i - 1]!.hash);
    }
  );

  it.each(events.map((e, i) => [i, e] as const))('recomputes the PoSW seed of event %i', (_i, { event, poswSeed }) => {
    expect(computePoswSeedV1(event, event.posw.nonce as string)).toBe(poswSeed);
  });

  it.each(events.map((e, i) => [i, e] as const))(
    'recomputes the 1000-iteration intermediateHash of event %i',
    (_i, { event }) => {
      expect(computePoswIntermediateHashV1(event, event.posw.nonce as string)).toBe(event.posw.intermediateHash);
    }
  );

  it.each(events.map((e, i) => [i, e] as const))('recomputes the hash of event %i', (_i, { event, hash }) => {
    expect(computeEventHashV1(event)).toBe(hash);
  });

  it('counts the seed as the first of the 1000 SHA-256 calls', () => {
    const { event, poswSeed } = events[0]!;
    const body = { event: pickHashedEventFieldsV1(event), nonce: event.posw.nonce };
    const seedString = canonicalizeV1([SPEC_V1_TAGS.poswSeed, body]);
    expect([iterateSha256HexSync(seedString, 1), iterateSha256HexSync(seedString, 1000)]).toEqual([
      poswSeed,
      event.posw.intermediateHash,
    ]);
  });

  it('verifies the PoSW of every event', () => {
    expect(events.map(({ event }) => verifyPoswV1(event))).toEqual(events.map(() => true));
  });

  it('fails the PoSW when the intermediateHash is replaced', () => {
    const { event } = events[2]!;
    expect(verifyPoswV1(withField(event, 'posw.intermediateHash', HEX_A))).toBe(false);
  });

  it('fails the PoSW when the event body changes after the PoSW was computed', () => {
    const { event } = events[2]!;
    expect(verifyPoswV1(withField(event, 'data', 'j'))).toBe(false);
  });

  it('ignores fields outside E⁻ (hash, description) when hashing an event', () => {
    const { event, hash } = events[2]!;
    expect(computeEventHashV1({ ...event, hash: HEX_A, description: 'x', insertLength: 99 })).toBe(hash);
  });

  it('hashes a missing field the same as null', () => {
    const { event } = events[0]!;
    const { rangeOffset: _omitted, ...withoutRangeOffset } = event;
    expect(computeEventHashV1(withoutRangeOffset)).toBe(computeEventHashV1(event));
  });

  it('hashes a missing data field the same as null data', () => {
    const { event } = events[4]!;
    const { data: _omitted, ...withoutData } = event;
    expect(computeEventHashV1(withoutData)).toBe(computeEventHashV1({ ...event, data: null }));
  });

  it('distinguishes null data from the recorded data', () => {
    const { event } = events[4]!;
    expect(computeEventHashV1({ ...event, data: null })).not.toBe(computeEventHashV1(event));
  });
});

describe('computeEventHashV1 changes with every body field', () => {
  const { event } = eventVector.events[2]!;
  const fieldChanges: [string, unknown][] = [
    ['sequence', 3],
    ['timestamp', 12.500000000000002],
    ['type', 'contentSnapshot'],
    ['inputType', 'insertTab'],
    ['data', 'j'],
    ['rangeOffset', 1],
    ['rangeLength', 1],
    ['range.endColumn', 2],
    ['previousHash', HEX_A],
    ['posw.nonce', 'b'.repeat(32)],
    ['posw.intermediateHash', HEX_A],
    ['posw.computeTimeMs', 2.7500000000000004],
  ];

  it.each(fieldChanges)('changes the event hash when %s changes', (path, replacement) => {
    expect(computeEventHashV1(withField(event, path, replacement))).not.toBe(computeEventHashV1(event));
  });

  it.each(fieldChanges.filter(([path]) => !path.startsWith('posw')))(
    'changes the PoSW seed when %s changes',
    (path, replacement) => {
      const nonce = event.posw.nonce as string;
      expect(computePoswSeedV1(withField(event, path, replacement), nonce)).not.toBe(computePoswSeedV1(event, nonce));
    }
  );

  it('changes the PoSW seed when the PoSW nonce changes', () => {
    const nonce = event.posw.nonce as string;
    expect(computePoswSeedV1(event, 'b'.repeat(32))).not.toBe(computePoswSeedV1(event, nonce));
  });
});

describe('event input rejections', () => {
  const { event } = eventVector.events[2]!;
  const rejections: [string, unknown, SpecV1ErrorCode][] = [
    ['posw.iterations 999', withField(event, 'posw.iterations', 999), 'posw-iterations-mismatch'],
    ['posw.iterations 1001', withField(event, 'posw.iterations', 1001), 'posw-iterations-mismatch'],
    ['a missing posw', { ...event, posw: undefined }, 'not-an-object'],
    ['an extra posw key', withField(event, 'posw.version', 1), 'key-set-mismatch'],
    ['a 64-hex posw nonce', withField(event, 'posw.nonce', HEX_A), 'field-invalid'],
    ['a short intermediateHash', withField(event, 'posw.intermediateHash', 'a'.repeat(63)), 'field-invalid'],
    ['a negative computeTimeMs', withField(event, 'posw.computeTimeMs', -1), 'field-invalid'],
    ['a NaN computeTimeMs', withField(event, 'posw.computeTimeMs', Number.NaN), 'field-invalid'],
    ['a negative sequence', withField(event, 'sequence', -1), 'field-invalid'],
    ['a fractional sequence', withField(event, 'sequence', 1.5), 'field-invalid'],
    ['a string timestamp', withField(event, 'timestamp', '12.5'), 'field-invalid'],
    ['an infinite timestamp', withField(event, 'timestamp', Number.POSITIVE_INFINITY), 'field-invalid'],
    ['an empty type', withField(event, 'type', ''), 'field-invalid'],
    ['a numeric inputType', withField(event, 'inputType', 1), 'field-invalid'],
    ['a negative rangeOffset', withField(event, 'rangeOffset', -1), 'field-invalid'],
    ['a fractional rangeLength', withField(event, 'rangeLength', 0.5), 'field-invalid'],
    ['an array range', withField(event, 'range', [1, 1, 1, 1]), 'not-an-object'],
    ['a null previousHash', withField(event, 'previousHash', null), 'field-invalid'],
    ['a non-canonicalizable data', withField(event, 'data', { a: Number.NaN }), 'non-finite-number'],
  ];

  it.each(rejections)('rejects %s', (_name, input, code) => {
    expect(codeOf(() => computeEventHashV1(input as Json))).toBe(code);
  });

  it('rejects a non-object event', () => {
    expect(codeOf(() => pickHashedEventFieldsV1('event' as unknown as Json))).toBe('not-an-object');
  });

  it('rejects a malformed PoSW nonce when computing the seed', () => {
    expect(codeOf(() => computePoswSeedV1(event, 'A'.repeat(32)))).toBe('field-invalid');
  });

  it('rejects a malformed PoSW nonce when computing the intermediateHash', () => {
    expect(codeOf(() => computePoswIntermediateHashV1(event, 'a'.repeat(31)))).toBe('field-invalid');
  });

  it('rejects posw.iterations 1001 before recomputing the PoSW', () => {
    expect(codeOf(() => verifyPoswV1(withField(event, 'posw.iterations', 1001)))).toBe('posw-iterations-mismatch');
  });
});

// ============================================================================
// 言語の記録
// ============================================================================

describe('deriveLanguageHistoryV1', () => {
  const events = eventVector.events.map((e) => e.event as unknown as LanguageHistoryEventV1);
  const languageSet = (sequence: number, language: unknown, extra: Json = {}): LanguageHistoryEventV1 => ({
    sequence,
    type: 'languageSet',
    inputType: null,
    data: { language },
    rangeOffset: null,
    rangeLength: null,
    range: null,
    ...extra,
  });
  const content = (sequence: number, type = 'contentChange'): LanguageHistoryEventV1 => ({
    sequence,
    type,
    data: 'x',
  });

  it('derives the recorded language history of event.json', () => {
    expect(deriveLanguageHistoryV1(events)).toEqual(eventVector.languageHistory);
  });

  it('derives c then python from event.json', () => {
    expect(deriveLanguageHistoryV1(events)).toEqual({
      ok: true,
      history: [
        { sequence: 1, language: 'c' },
        { sequence: 5, language: 'python' },
      ],
    });
  });

  it.each(CONTENT_EVENT_TYPES_V1)('requires a languageSet before the first %s event', (type) => {
    expect(deriveLanguageHistoryV1([content(0, type), languageSet(1, 'c')])).toEqual({
      ok: false,
      code: 'language-missing-before-content',
      sequence: 0,
    });
  });

  it('allows events without content before the first languageSet', () => {
    expect(
      deriveLanguageHistoryV1([content(0, 'humanAttestation'), content(1, 'cursorPositionChange'), languageSet(2, 'c')])
    ).toEqual({ ok: true, history: [{ sequence: 2, language: 'c' }] });
  });

  it('returns an empty history when there is neither content nor languageSet', () => {
    expect(deriveLanguageHistoryV1([content(0, 'humanAttestation')])).toEqual({ ok: true, history: [] });
  });

  it('accepts a languageSet whose range fields are missing (read as null)', () => {
    const event: LanguageHistoryEventV1 = { sequence: 0, type: 'languageSet', data: { language: 'cpp' } };
    expect(deriveLanguageHistoryV1([event])).toEqual({ ok: true, history: [{ sequence: 0, language: 'cpp' }] });
  });

  it.each(['c', 'c++', 'c#', 'objective-c', `a${'b'.repeat(31)}`])('accepts the language %s', (language) => {
    expect(deriveLanguageHistoryV1([languageSet(0, language)]).ok).toBe(true);
  });

  const malformed: [string, LanguageHistoryEventV1][] = [
    ['an uppercase language', languageSet(3, 'Python')],
    ['a language starting with a digit', languageSet(3, '1c')],
    ['a 33-character language', languageSet(3, `a${'b'.repeat(32)}`)],
    ['an empty language', languageSet(3, '')],
    ['a numeric language', languageSet(3, 1)],
    ['an extra data key', languageSet(3, 'c', { data: { language: 'c', version: '17' } })],
    ['string data', languageSet(3, 'c', { data: 'c' })],
    ['a non-null inputType', languageSet(3, 'c', { inputType: 'insertText' })],
    ['a non-null rangeOffset', languageSet(3, 'c', { rangeOffset: 0 })],
    ['a non-null rangeLength', languageSet(3, 'c', { rangeLength: 0 })],
    ['a non-null range', languageSet(3, 'c', { range: {} })],
  ];

  it.each(malformed)('rejects a languageSet with %s', (_name, event) => {
    expect(deriveLanguageHistoryV1([languageSet(0, 'c'), event])).toEqual({
      ok: false,
      code: 'language-set-malformed',
      sequence: 3,
    });
  });
});

// ============================================================================
// 最終 hash
// ============================================================================

describe('computeFinalHashV1 against final.json', () => {
  it('recomputes the final hash', () => {
    expect(computeFinalHashV1(finalVector.input)).toBe(finalVector.finalHash);
  });

  it('takes finalContentHash as the plain SHA-256 of the content', () => {
    expect(computeContentHashV1(finalVector.content)).toBe(finalVector.input.finalContentHash);
  });

  it('computes the content hash the same way as the legacy computeHash', async () => {
    expect(computeContentHashV1(finalVector.content)).toBe(await computeHash(finalVector.content));
  });

  it('closes over the event chain of event.json', () => {
    const events = eventVector.events;
    expect([finalVector.input.initialEventChainHash, finalVector.input.finalEventChainHash]).toEqual([
      eventVector.root.root,
      events[events.length - 1]!.hash,
    ]);
  });

  it('rejects a non-string content', () => {
    expect(codeOf(() => computeContentHashV1(1 as unknown as string))).toBe('field-invalid');
  });
});

describe('computeFinalHashV1 changes with every body field', () => {
  const input = finalVector.input;
  const fieldChanges: [string, unknown][] = [
    ['initialEventChainHash', HEX_A],
    ['finalEventChainHash', HEX_A],
    ['finalContentHash', HEX_A],
    ['fingerprintHash', HEX_A],
    ['nonce', HEX_A],
    ['metadata.totalEvents', 8],
    ['metadata.pasteEvents', 1],
    ['metadata.internalPasteEvents', 1],
    ['metadata.dropEvents', 1],
    ['metadata.insertEvents', 3],
    ['metadata.deleteEvents', 1],
    ['metadata.bulkInsertEvents', 1],
    ['metadata.totalTypingTime', 2048.5],
    ['metadata.averageTypingSpeed', 0.3],
  ];

  it.each(fieldChanges)('changes the final hash when %s changes', (path, replacement) => {
    expect(computeFinalHashV1(withField(input, path, replacement))).not.toBe(computeFinalHashV1(input));
  });
});

describe('validateFinalHashInputV1 rejections', () => {
  const input = finalVector.input;
  const { bulkInsertEvents: _omitted, ...metadataWithoutBulk } = input.metadata;
  const rejections: [string, unknown, SpecV1ErrorCode][] = [
    ['a non-object input', null, 'not-an-object'],
    ['metadata without bulkInsertEvents', { ...input, metadata: metadataWithoutBulk }, 'key-set-mismatch'],
    ['an extra top-level key (mode)', { ...input, mode: 'class' }, 'key-set-mismatch'],
    ['an extra metadata key', withField(input, 'metadata.isPureTyping', true), 'key-set-mismatch'],
    ['a non-object metadata', { ...input, metadata: [] }, 'not-an-object'],
    ['a short finalContentHash', { ...input, finalContentHash: 'a'.repeat(63) }, 'field-invalid'],
    ['an uppercase nonce', { ...input, nonce: HEX_A.toUpperCase() }, 'field-invalid'],
    ['a negative count', withField(input, 'metadata.pasteEvents', -1), 'field-invalid'],
    ['a fractional count', withField(input, 'metadata.totalEvents', 7.5), 'field-invalid'],
    ['a negative totalTypingTime', withField(input, 'metadata.totalTypingTime', -0.5), 'field-invalid'],
    [
      'an infinite averageTypingSpeed',
      withField(input, 'metadata.averageTypingSpeed', Number.POSITIVE_INFINITY),
      'field-invalid',
    ],
  ];

  it.each(rejections)('rejects %s', (_name, value, code) => {
    expect(codeOf(() => computeFinalHashV1(value as FinalHashInputV1))).toBe(code);
  });
});

// ============================================================================
// session-token@1 と signed-checkpoint@1
// ============================================================================

describe('session-token@1 against session-token.json', () => {
  let publicKey: CryptoKey;
  beforeAll(async () => {
    publicKey = await importVerifyKeyV1(tokenVector.publicKeyJwk);
  });

  it('verifies the recorded envelope with the public test key', async () => {
    expect(await verifySessionTokenV1(tokenVector.envelope, publicKey)).toEqual({
      valid: true,
      payload: tokenVector.envelope.payload,
    });
  });

  it('signs the canonical form of the payload', () => {
    expect(canonicalizeV1(tokenVector.envelope.payload)).toBe(tokenVector.signingInput);
  });

  it('carries kind, specVersion, proofSpec and poswIterations 1000 in the payload', () => {
    const { kind, specVersion, proofSpec, poswIterations } = tokenVector.envelope.payload;
    expect({ kind, specVersion, proofSpec, poswIterations }).toEqual({
      kind: 'session-token',
      specVersion: 1,
      proofSpec: 'typing-proof@1',
      poswIterations: 1000,
    });
  });

  it('fails when one byte of the signature changes', async () => {
    const envelope = { ...tokenVector.envelope, signature: flipFirstByte(tokenVector.envelope.signature) };
    expect(await verifySessionTokenV1(envelope, publicKey)).toEqual({ valid: false, code: 'signature-invalid' });
  });

  it('fails when a payload field changes under the same signature', async () => {
    const envelope = withField(tokenVector.envelope, 'payload.issuedAt', '2026-12-01T00:00:00.001Z');
    expect(await verifySessionTokenV1(envelope, publicKey)).toEqual({ valid: false, code: 'signature-invalid' });
  });

  it('fails with a malformed signature hex', async () => {
    const envelope = { ...tokenVector.envelope, signature: tokenVector.envelope.signature.slice(2) };
    expect(await verifySessionTokenV1(envelope, publicKey)).toEqual({ valid: false, code: 'signature-invalid' });
  });

  it('fails with a non-string signature', async () => {
    const envelope = { ...tokenVector.envelope, signature: 1 };
    expect(await verifySessionTokenV1(envelope, publicKey)).toEqual({ valid: false, code: 'signature-invalid' });
  });

  it('fails with another algorithm', async () => {
    const envelope = { ...tokenVector.envelope, algorithm: 'Ed25519' };
    expect(await verifySessionTokenV1(envelope, publicKey)).toEqual({ valid: false, code: 'algorithm-mismatch' });
  });

  it('fails with an empty keyId', async () => {
    const envelope = { ...tokenVector.envelope, keyId: '' };
    expect(await verifySessionTokenV1(envelope, publicKey)).toEqual({ valid: false, code: 'envelope-malformed' });
  });

  it('fails with a non-object envelope', async () => {
    expect(await verifySessionTokenV1([tokenVector.envelope], publicKey)).toEqual({
      valid: false,
      code: 'envelope-malformed',
    });
  });

  it('fails with the exam authority key', async () => {
    const otherKey = await importVerifyKeyV1(examVector.publicKeyJwk);
    expect(await verifySessionTokenV1(tokenVector.envelope, otherKey)).toEqual({
      valid: false,
      code: 'signature-invalid',
    });
  });
});

describe('validateSessionTokenPayloadV1 field checks', () => {
  const payload = tokenVector.envelope.payload;
  const rejections: [string, unknown, SpecV1ErrorCode][] = [
    ['a non-object payload', 'payload', 'not-an-object'],
    ['a missing key', { ...payload, action: undefined }, 'key-set-mismatch'],
    ['a sessionId with a colon', { ...payload, sessionId: 'a:b' }, 'field-invalid'],
    ['a 201-character sessionId', { ...payload, sessionId: 'a'.repeat(201) }, 'field-invalid'],
    ['a short serverNonce', { ...payload, serverNonce: 'a'.repeat(32) }, 'field-invalid'],
    ['an uppercase fingerprintHash', { ...payload, fingerprintHash: HEX_A.toUpperCase() }, 'field-invalid'],
    ['an unparsable issuedAt', { ...payload, issuedAt: 'yesterday' }, 'field-invalid'],
    [
      'a parsable but 41-character issuedAt',
      { ...payload, issuedAt: `${GMT_TIMESTAMP}${' '.repeat(12)}` },
      'field-invalid',
    ],
    ['a string turnstileVerified', { ...payload, turnstileVerified: 'true' }, 'field-invalid'],
    ['a numeric hostname', { ...payload, hostname: 1 }, 'field-invalid'],
    ['a numeric action', { ...payload, action: 1 }, 'field-invalid'],
    ['a lone surrogate in the hostname', { ...payload, hostname: '\ud800' }, 'lone-surrogate'],
  ];

  it.each(rejections)('rejects %s', (_name, value, code) => {
    expect(codeOf(() => validateSessionTokenPayloadV1(value))).toBe(code);
  });

  it('accepts null hostname and action', () => {
    expect(codeOf(() => validateSessionTokenPayloadV1({ ...payload, hostname: null, action: null }))).toBe('accepted');
  });

  it('accepts a parsable 40-character issuedAt', () => {
    const issuedAt = `${GMT_TIMESTAMP}${' '.repeat(11)}`;
    expect(codeOf(() => validateSessionTokenPayloadV1({ ...payload, issuedAt }))).toBe('accepted');
  });

  it('accepts a 200-character sessionId', () => {
    expect(codeOf(() => validateSessionTokenPayloadV1({ ...payload, sessionId: 'a'.repeat(200) }))).toBe('accepted');
  });
});

describe('signed-checkpoint@1 against signed-checkpoint.json', () => {
  const checkpoints = checkpointVector.checkpoints;
  let publicKey: CryptoKey;
  beforeAll(async () => {
    publicKey = await importVerifyKeyV1(checkpointVector.publicKeyJwk);
  });

  it.each(checkpoints.map((c, i) => [i, c] as const))(
    'verifies checkpoint %i with the public test key',
    async (_i, { envelope }) => {
      expect((await verifySignedCheckpointV1(envelope, publicKey)).valid).toBe(true);
    }
  );

  it.each(checkpoints.map((c, i) => [i, c] as const))(
    'signs the canonical form of checkpoint %i',
    (_i, { envelope, signingInput }) => {
      expect(canonicalizeV1(envelope.payload)).toBe(signingInput);
    }
  );

  it.each(checkpoints.map((c, i) => [i, c] as const))(
    'recomputes the link hash of checkpoint %i',
    (_i, { envelope, linkHash }) => {
      expect(computeCheckpointLinkHashV1(envelope.payload as unknown as SignedCheckpointPayloadV1)).toBe(linkHash);
    }
  );

  it('chains the second checkpoint to the link hash of the first', () => {
    expect(checkpoints[1]!.envelope.payload.previousSignedCheckpointHash).toBe(checkpoints[0]!.linkHash);
  });

  it('starts the checkpoint chain with a null previous hash', () => {
    expect(checkpoints[0]!.envelope.payload.previousSignedCheckpointHash).toBeNull();
  });

  it('binds each checkpoint to an event hash of event.json', () => {
    expect(checkpoints.map((c) => c.envelope.payload.chainHash)).toEqual(
      checkpoints.map((c) => eventVector.events[c.envelope.payload.eventIndex as number]!.hash)
    );
  });

  it('fails when one byte of the signature changes', async () => {
    const { envelope } = checkpoints[0]!;
    const tampered = { ...envelope, signature: flipFirstByte(envelope.signature) };
    expect(await verifySignedCheckpointV1(tampered, publicKey)).toEqual({ valid: false, code: 'signature-invalid' });
  });

  it('changes the link hash when the serverTimestamp changes', () => {
    const payload = checkpoints[0]!.envelope.payload as unknown as SignedCheckpointPayloadV1;
    const changed = { ...payload, serverTimestamp: '2026-12-01T00:00:01.001Z' };
    expect(computeCheckpointLinkHashV1(changed)).not.toBe(computeCheckpointLinkHashV1(payload));
  });

  it('does not hash the payload with the legacy hashSignedCheckpointPayload formula', async () => {
    const { envelope, linkHash } = checkpoints[0]!;
    expect(await computeHash(canonicalizeV1(envelope.payload))).not.toBe(linkHash);
  });
});

describe('validateSignedCheckpointPayloadV1 field checks', () => {
  const payload = checkpointVector.checkpoints[1]!.envelope.payload;
  const rejections: [string, unknown, SpecV1ErrorCode][] = [
    ['a non-object payload', null, 'not-an-object'],
    ['an extra key', { ...payload, version: 1 }, 'key-set-mismatch'],
    ['a tabId with a slash', { ...payload, tabId: 'a/b' }, 'field-invalid'],
    ['a negative checkpointIndex', { ...payload, checkpointIndex: -1 }, 'field-invalid'],
    ['a fractional eventIndex', { ...payload, eventIndex: 6.5 }, 'field-invalid'],
    ['a string totalEventsSincePrevious', { ...payload, totalEventsSincePrevious: '4' }, 'field-invalid'],
    ['an empty contentHash', { ...payload, contentHash: '' }, 'field-invalid'],
    ['a short chainHash', { ...payload, chainHash: 'a'.repeat(63) }, 'field-invalid'],
    ['a non-hex initialEventChainHash', { ...payload, initialEventChainHash: 'z'.repeat(64) }, 'field-invalid'],
    ['an empty previousSignedCheckpointHash', { ...payload, previousSignedCheckpointHash: '' }, 'field-invalid'],
    ['an unparsable clientTimestamp', { ...payload, clientTimestamp: 'now' }, 'field-invalid'],
    ['an empty serverTimestamp', { ...payload, serverTimestamp: '' }, 'field-invalid'],
    ['a numeric firstSeenAt', { ...payload, firstSeenAt: 0 }, 'field-invalid'],
  ];

  it.each(rejections)('rejects %s', (_name, value, code) => {
    expect(codeOf(() => validateSignedCheckpointPayloadV1(value))).toBe(code);
  });
});

// ============================================================================
// exam-package@1
// ============================================================================

describe('exam-package@1 against exam-package.json', () => {
  let publicKey: CryptoKey;
  beforeAll(async () => {
    publicKey = await importVerifyKeyV1(examVector.publicKeyJwk);
  });

  it('recomputes the packageHash', () => {
    expect(computeExamPackageHashV1(examVector.core)).toBe(examVector.packageHash);
  });

  it('signs the canonical form of the core', () => {
    expect(canonicalizeV1(examVector.core)).toBe(examVector.signingInput);
  });

  it('verifies the recorded signature with the public test key', async () => {
    expect(await verifyExamPackageCoreSignatureV1(examVector.core, examVector.signature, publicKey)).toBe(true);
  });

  it('fails when one byte of the signature changes', async () => {
    expect(
      await verifyExamPackageCoreSignatureV1(examVector.core, flipFirstByte(examVector.signature), publicKey)
    ).toBe(false);
  });

  it('fails the signature when a core field changes', async () => {
    const core = withField(examVector.core, 'deadline', '2999-12-31T23:59:59.998Z');
    expect(await verifyExamPackageCoreSignatureV1(core, examVector.signature, publicKey)).toBe(false);
  });

  it('does not use the legacy packageHash formula (SHA-256 of the canonical core)', async () => {
    expect(await computeHash(canonicalizeV1(examVector.core))).not.toBe(examVector.packageHash);
  });
});

describe('computeExamPackageHashV1 changes with every core field', () => {
  const core = examVector.core;
  const fieldChanges: [string, unknown][] = [
    ['examId', 'other-exam'],
    ['problemId', 'p2'],
    ['variant', 'a'],
    ['kdf.salt', 'b'.repeat(32)],
    ['kdf.params.memKiB', 65537],
    ['kdf.params.iterations', 4],
    ['kdf.params.parallelism', 2],
    ['cipher.iv', 'b'.repeat(24)],
    ['cipher.ciphertext', 'AAAA'],
    ['releaseTime', '2026-12-01T00:00:00.001Z'],
    ['deadline', '2999-12-31T23:59:59.998Z'],
    ['allowed.languages', ['c']],
    ['keyId', 'spec-vector-exam-0002'],
  ];

  it.each(fieldChanges)('changes the packageHash when %s changes', (path, replacement) => {
    expect(computeExamPackageHashV1(withField(core, path, replacement))).not.toBe(computeExamPackageHashV1(core));
  });
});

describe('validateExamPackageCoreV1 rejections', () => {
  const core = examVector.core as unknown as Json;
  const rejections: [string, unknown, SpecV1ErrorCode][] = [
    ['a non-object core', 'core', 'not-an-object'],
    ['a legacy core with formatVersion', { ...core, formatVersion: 1 }, 'key-set-mismatch'],
    ['a kind rewritten to typing-proof', { ...core, kind: 'typing-proof' }, 'kind-mismatch'],
    ['a specVersion rewritten to 2', { ...core, specVersion: 2 }, 'spec-version-mismatch'],
    ['an empty examId', { ...core, examId: '' }, 'field-invalid'],
    ['a 201-character problemId', { ...core, problemId: 'p'.repeat(201) }, 'field-invalid'],
    ['an empty variant', { ...core, variant: '' }, 'field-invalid'],
    ['the scrypt KDF', withField(core, 'kdf.algorithm', 'scrypt'), 'field-invalid'],
    ['an extra KDF key', withField(core, 'kdf.version', 19), 'key-set-mismatch'],
    ['a non-object KDF', { ...core, kdf: 'argon2id' }, 'not-an-object'],
    ['a 15-byte salt', withField(core, 'kdf.salt', 'a'.repeat(30)), 'field-invalid'],
    ['the AES-128-GCM cipher', withField(core, 'cipher.algorithm', 'AES-128-GCM'), 'field-invalid'],
    ['an extra cipher key', withField(core, 'cipher.tag', 'x'), 'key-set-mismatch'],
    ['a non-object cipher', { ...core, cipher: null }, 'not-an-object'],
    ['a 16-byte IV', withField(core, 'cipher.iv', 'a'.repeat(32)), 'field-invalid'],
    ['an empty ciphertext', withField(core, 'cipher.ciphertext', ''), 'field-invalid'],
    ['a non-base64 ciphertext', withField(core, 'cipher.ciphertext', 'AAA*'), 'field-invalid'],
    ['an unpadded ciphertext', withField(core, 'cipher.ciphertext', 'AAAAA'), 'field-invalid'],
    ['an unparsable releaseTime', { ...core, releaseTime: 'soon' }, 'field-invalid'],
    ['an unparsable deadline', { ...core, deadline: '' }, 'field-invalid'],
    ['an extra allowed key', withField(core, 'allowed.tools', []), 'key-set-mismatch'],
    ['a non-array languages', withField(core, 'allowed.languages', 'c'), 'field-invalid'],
    ['an uppercase language', withField(core, 'allowed.languages', ['C']), 'field-invalid'],
    ['an empty keyId', { ...core, keyId: '' }, 'field-invalid'],
    ['another signature algorithm', { ...core, algorithm: 'ECDSA-P384' }, 'field-invalid'],
  ];

  it.each(rejections)('rejects %s', (_name, value, code) => {
    expect(codeOf(() => validateExamPackageCoreV1(value))).toBe(code);
  });

  it('accepts an empty language list (no restriction)', () => {
    expect(codeOf(() => validateExamPackageCoreV1(withField(core, 'allowed.languages', [])))).toBe('accepted');
  });

  it('accepts a non-null variant', () => {
    expect(codeOf(() => validateExamPackageCoreV1({ ...core, variant: 'b' }))).toBe('accepted');
  });
});

describe('validateExamKdfParamsV1 ranges', () => {
  it.each([
    ['the default parameters', { memKiB: 65536, iterations: 3, parallelism: 1 }],
    ['the fast test parameters of the frozen fixtures', { memKiB: 256, iterations: 1, parallelism: 1 }],
    ['the upper bounds', { memKiB: 1_048_576, iterations: 16, parallelism: 4 }],
  ])('accepts %s', (_name, params) => {
    expect(codeOf(() => validateExamKdfParamsV1(params))).toBe('accepted');
  });

  it.each([
    ['memKiB below 256', { memKiB: 255, iterations: 1, parallelism: 1 }],
    ['memKiB above 1 GiB', { memKiB: 1_048_577, iterations: 1, parallelism: 1 }],
    ['zero iterations', { memKiB: 256, iterations: 0, parallelism: 1 }],
    ['17 iterations', { memKiB: 256, iterations: 17, parallelism: 1 }],
    ['zero parallelism', { memKiB: 256, iterations: 1, parallelism: 0 }],
    ['parallelism 5', { memKiB: 256, iterations: 1, parallelism: 5 }],
    ['a fractional memKiB', { memKiB: 256.5, iterations: 1, parallelism: 1 }],
    ['a string iterations', { memKiB: 256, iterations: '1', parallelism: 1 }],
  ])('rejects %s', (_name, params) => {
    expect(codeOf(() => validateExamKdfParamsV1(params))).toBe('field-invalid');
  });

  it('rejects an extra parameter', () => {
    expect(codeOf(() => validateExamKdfParamsV1({ memKiB: 256, iterations: 1, parallelism: 1, version: 19 }))).toBe(
      'key-set-mismatch'
    );
  });
});

// ============================================================================
// 負のベクタ (negative.json)
// ============================================================================

describe('negative.json', () => {
  it.each(negativeVector.sessionTokenPayloads)('rejects the session token payload "$name"', ({ payload, code }) => {
    expect(codeOf(() => validateSessionTokenPayloadV1(payload))).toBe(code);
  });

  it.each(negativeVector.signedCheckpointPayloads)(
    'rejects the signed checkpoint payload "$name"',
    ({ payload, code }) => {
      expect(codeOf(() => validateSignedCheckpointPayloadV1(payload))).toBe(code);
    }
  );

  it('rejects the signed token envelope after only its kind is rewritten', async () => {
    const publicKey = await importVerifyKeyV1(tokenVector.publicKeyJwk);
    const envelope = withField(tokenVector.envelope, 'payload.kind', 'signed-checkpoint');
    expect(await verifySessionTokenV1(envelope, publicKey)).toEqual({ valid: false, code: 'kind-mismatch' });
  });

  it('rejects the signed token envelope after only its specVersion is rewritten', async () => {
    const publicKey = await importVerifyKeyV1(tokenVector.publicKeyJwk);
    const envelope = withField(tokenVector.envelope, 'payload.specVersion', 2);
    expect(await verifySessionTokenV1(envelope, publicKey)).toEqual({ valid: false, code: 'spec-version-mismatch' });
  });

  it.each(negativeVector.envelopeCrossUse)('rejects "$name"', async ({ verifyAs, code }) => {
    const publicKey = await importVerifyKeyV1(tokenVector.publicKeyJwk);
    const result =
      verifyAs === 'session-token'
        ? await verifySessionTokenV1(checkpointVector.checkpoints[0]!.envelope, publicKey)
        : await verifySignedCheckpointV1(tokenVector.envelope, publicKey);
    expect(result).toEqual({ valid: false, code });
  });

  it.each(negativeVector.rootTagRewrites)('recomputes the rewritten-tag root "$name"', ({ tag, input, hash }) => {
    expect(taggedHashV1(tag, input)).toBe(hash);
  });

  it.each(negativeVector.rootTagRewrites)(
    'keeps the rewritten-tag root "$name" apart from the typing-proof@1 root',
    ({ input, hash }) => {
      expect(hash).not.toBe(computeRootV1(input));
    }
  );

  it.each(negativeVector.rootInputs)('rejects the root input "$name"', ({ input, code }) => {
    expect(codeOf(() => computeRootV1(input as unknown as RootInputV1))).toBe(code);
  });

  it.each(negativeVector.events)('rejects the event "$name"', ({ event, code }) => {
    expect(codeOf(() => computeEventHashV1(event))).toBe(code);
  });

  it.each(negativeVector.events)('fails the PoSW of the event "$name"', ({ event, code }) => {
    expect(codeOf(() => verifyPoswV1(event))).toBe(code);
  });

  it('recomputes the legacy root (fp ‖ nonce ‖ serverNonce) recorded for the session case', async () => {
    const { fingerprintHash, nonce, anchor } = eventVector.root.input;
    const serverNonce = (anchor as { serverNonce: string }).serverNonce;
    expect(await computeHash(fingerprintHash + nonce + serverNonce)).toBe(negativeVector.legacyFormulas.root.value);
  });

  it('keeps the legacy root apart from the typing-proof@1 root', () => {
    const { value, newRoot } = negativeVector.legacyFormulas.root;
    expect([value === newRoot, newRoot]).toEqual([false, eventVector.root.root]);
  });

  it('recomputes the legacy typingProofHash (JSON.stringify of proofData)', async () => {
    const { proofData, value } = negativeVector.legacyFormulas.typingProofHash;
    expect(await computeHash(JSON.stringify(proofData))).toBe(value);
  });

  it('keeps the legacy typingProofHash apart from the typing-proof@1 final hash', () => {
    const { value, newFinalHash } = negativeVector.legacyFormulas.typingProofHash;
    expect([value === newFinalHash, newFinalHash]).toEqual([false, finalVector.finalHash]);
  });
});

// ============================================================================
// 書き手 (署名の作成) と検査の境界 (変異検査で見つけた穴を塞ぐ)
// ============================================================================

describe('typing-proof@1 signers', () => {
  let keyPair: CryptoKeyPair;
  beforeAll(async () => {
    keyPair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
  });
  const signer = () => ({ keyId: 'test-key', privateKey: keyPair.privateKey });

  it('creates a session token that verifies with the matching public key', async () => {
    const token = await createSessionTokenV1(
      tokenVector.envelope.payload as unknown as SessionTokenPayloadV1,
      signer()
    );
    expect(await verifySessionTokenV1(token, keyPair.publicKey)).toEqual({ valid: true, payload: token.payload });
  });

  it('creates a session token envelope with the keyId and the fixed algorithm', async () => {
    const token = await createSessionTokenV1(
      tokenVector.envelope.payload as unknown as SessionTokenPayloadV1,
      signer()
    );
    expect({ keyId: token.keyId, algorithm: token.algorithm }).toEqual({ keyId: 'test-key', algorithm: 'ECDSA-P256' });
  });

  it('refuses to sign a session token payload that breaks the spec', async () => {
    const payload = { ...tokenVector.envelope.payload, poswIterations: 10000 } as unknown as SessionTokenPayloadV1;
    await expect(createSessionTokenV1(payload, signer())).rejects.toMatchObject({ code: 'posw-iterations-mismatch' });
  });

  it('creates a signed checkpoint that verifies with the matching public key', async () => {
    const payload = checkpointVector.checkpoints[0]!.envelope.payload as unknown as SignedCheckpointPayloadV1;
    const envelope = await createSignedCheckpointV1(payload, signer());
    expect(await verifySignedCheckpointV1(envelope, keyPair.publicKey)).toEqual({ valid: true, payload });
  });

  it('refuses to sign a signed checkpoint payload that breaks the spec', async () => {
    const payload = { ...checkpointVector.checkpoints[0]!.envelope.payload, kind: 'session-token' };
    await expect(
      createSignedCheckpointV1(payload as unknown as SignedCheckpointPayloadV1, signer())
    ).rejects.toMatchObject({ code: 'kind-mismatch' });
  });

  it('signs an exam package core so that the signature verifies', async () => {
    const signature = await signExamPackageCoreV1(examVector.core, keyPair.privateKey);
    expect(await verifyExamPackageCoreSignatureV1(examVector.core, signature, keyPair.publicKey)).toBe(true);
  });

  it('refuses to sign an exam package core that breaks the spec', async () => {
    const core = { ...examVector.core, specVersion: 2 } as unknown as ExamPackageCoreV1;
    await expect(signExamPackageCoreV1(core, keyPair.privateKey)).rejects.toMatchObject({
      code: 'spec-version-mismatch',
    });
  });
});

describe('typing-proof@1 input boundaries', () => {
  const session = rootVector.cases[1]!.input;
  const exam = rootVector.cases[2]!.input;
  const { event } = eventVector.events[2]!;

  it('rejects a 65-character fingerprintHash', () => {
    expect(codeOf(() => computeRootV1({ ...session, fingerprintHash: `${HEX_A}a` }))).toBe('field-invalid');
  });

  it('rejects a fingerprintHash with a leading non-hex character', () => {
    expect(codeOf(() => computeRootV1({ ...session, fingerprintHash: `x${HEX_A}` }))).toBe('field-invalid');
  });

  it('rejects a hash given as an array holding the hex string', () => {
    expect(codeOf(() => computeRootV1({ ...session, nonce: [HEX_A] as unknown as string }))).toBe('field-invalid');
  });

  it('rejects a problemId given as an array holding a string', () => {
    expect(codeOf(() => computeRootV1(withField(exam, 'anchor.problemId', ['p1'])))).toBe('field-invalid');
  });

  it('accepts a computeTimeMs of 0', () => {
    expect(codeOf(() => computeEventHashV1(withField(event, 'posw.computeTimeMs', 0)))).toBe('accepted');
  });

  it('rejects a language given as an array holding a valid language', () => {
    const languageSet = { sequence: 0, type: 'languageSet', data: { language: ['c'] } };
    expect(deriveLanguageHistoryV1([languageSet])).toEqual({ ok: false, code: 'language-set-malformed', sequence: 0 });
  });

  it('rejects a 33-hex KDF salt', () => {
    expect(codeOf(() => validateExamPackageCoreV1(withField(examVector.core, 'kdf.salt', 'a'.repeat(33))))).toBe(
      'field-invalid'
    );
  });

  it('rejects a KDF salt with a leading non-hex character', () => {
    expect(codeOf(() => validateExamPackageCoreV1(withField(examVector.core, 'kdf.salt', `x${'a'.repeat(32)}`)))).toBe(
      'field-invalid'
    );
  });

  it('rejects a core whose KDF parameters are out of range', () => {
    expect(codeOf(() => validateExamPackageCoreV1(withField(examVector.core, 'kdf.params.memKiB', 128)))).toBe(
      'field-invalid'
    );
  });

  it('rejects a numeric ciphertext whose digits look like base64', () => {
    expect(codeOf(() => validateExamPackageCoreV1(withField(examVector.core, 'cipher.ciphertext', 1234)))).toBe(
      'field-invalid'
    );
  });

  it.each(['AAAA', 'AAA=', 'AA=='])('accepts the base64 ciphertext %s', (ciphertext) => {
    expect(codeOf(() => validateExamPackageCoreV1(withField(examVector.core, 'cipher.ciphertext', ciphertext)))).toBe(
      'accepted'
    );
  });

  it('rejects base64 with a single character before the padding', () => {
    expect(codeOf(() => validateExamPackageCoreV1(withField(examVector.core, 'cipher.ciphertext', 'AAAAA===')))).toBe(
      'field-invalid'
    );
  });
});

describe('typing-proof@1 signature checks', () => {
  let publicKey: CryptoKey;
  beforeAll(async () => {
    publicKey = await importVerifyKeyV1(tokenVector.publicKeyJwk);
  });
  const { payload, signature } = tokenVector.envelope;

  it('fails a signature with an odd number of hex digits', async () => {
    expect(await verifyCanonicalSignatureV1(payload, signature.slice(1), publicKey)).toBe(false);
  });

  it('fails a signature with leading non-hex characters', async () => {
    expect(await verifyCanonicalSignatureV1(payload, `zz${signature}`, publicKey)).toBe(false);
  });

  it('fails a signature with trailing hex digits', async () => {
    expect(await verifyCanonicalSignatureV1(payload, `${signature}00`, publicKey)).toBe(false);
  });

  it('fails a signature given as an array holding the hex string', async () => {
    const envelope = { ...tokenVector.envelope, signature: [signature] };
    expect(await verifySessionTokenV1(envelope, publicKey)).toEqual({ valid: false, code: 'signature-invalid' });
  });

  it('does not turn an unexpected error while reading the payload into a verification code', async () => {
    const hostile = { ...payload };
    Object.defineProperty(hostile, 'kind', {
      enumerable: true,
      get() {
        throw new TypeError('boom');
      },
    });
    await expect(verifySessionTokenV1({ ...tokenVector.envelope, payload: hostile }, publicKey)).rejects.toThrow(
      'boom'
    );
  });
});
