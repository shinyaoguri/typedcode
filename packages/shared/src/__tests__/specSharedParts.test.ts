/**
 * 版によらない部品 (言語の履歴・root と最終 hash の入力・token と署名 cp と問題パッケージの項目・封筒と署名。
 * system-spec §4.11) の、受け入れる値と断る値の境目。
 *
 * 部品は `specs/typingProofV1/` にあり、使うのは `typing-proof@2` の組なので、`@2` の入口から確かめる。`@2` だけの
 * 項目 (`edit`・`seb`・`input`) は `specV2*.test.ts` が見る。正準化 C は `specV1Canonical.test.ts`。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  CONTENT_EVENT_TYPES_V1,
  SpecV1Error,
  computeContentHashV1,
  deriveLanguageHistoryV1,
  importVerifyKeyV1,
  validateExamKdfParamsV1,
  verifyCanonicalSignatureV1,
  type FinalHashInputV1,
  type SpecV1ErrorCode,
} from '../specs/typingProofV1/index.js';
import type { LanguageHistoryEventV1 } from '../specs/typingProofV1/languageHistory.js';
import { validateExamPackageCoreV2 } from '../specs/typingProofV2/examPackage.js';
import {
  computeFinalHashV2,
  computeRootV2,
  validateSessionTokenPayloadV2,
  validateSignedCheckpointPayloadV2,
  verifySessionTokenV2,
  type RootInputV2,
} from '../specs/typingProofV2/index.js';
import { computeHash } from '../utils/hashUtils.js';
import {
  CHECKPOINT_PAYLOAD,
  EXAM_ROOT,
  HEX_A,
  SESSION_ROOT,
  TOKEN_PAYLOAD,
  sampleProof,
  withField,
  type Json,
} from './specV2Samples.js';

const VECTOR_DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'spec-vectors');

function load<T>(name: string): T {
  return JSON.parse(readFileSync(join(VECTOR_DIR, name), 'utf8')) as T;
}

const tokenVector = load<{ publicKeyJwk: JsonWebKey; envelope: { payload: Json; signature: string } }>(
  'typing-proof-2/session-token.json'
);
const packageVector = load<{ publicKeyJwk: JsonWebKey; cases: { core: Json }[] }>('exam-package-2/exam-package.json');
const FINAL_INPUT = sampleProof().typingProofData as FinalHashInputV1;

function codeOf(fn: () => unknown): SpecV1ErrorCode | 'accepted' {
  try {
    fn();
    return 'accepted';
  } catch (error) {
    if (error instanceof SpecV1Error) return error.code;
    throw error;
  }
}

/** 署名の hex の 1 バイト (先頭) を変える */
function flipFirstByte(hex: string): string {
  const first = Number.parseInt(hex.slice(0, 2), 16) ^ 0x01;
  return first.toString(16).padStart(2, '0') + hex.slice(2);
}

/** `Date.parse` が読む 29 文字の時刻 (後ろの空白も読む。長さの上限 40 を確かめるのに使う) */
const GMT_TIMESTAMP = 'Tue, 01 Dec 2026 00:00:00 GMT';

describe('deriveLanguageHistoryV1', () => {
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

  it.each(CONTENT_EVENT_TYPES_V1)('requires a languageSet before the first %s event', (type) => {
    expect(deriveLanguageHistoryV1([content(0, type), languageSet(1, 'c')])).toEqual({
      ok: false,
      code: 'language-missing-before-content',
      sequence: 0,
    });
  });

  it('reads every languageSet of the history in order', () => {
    const events = [languageSet(0, 'c'), content(1), languageSet(2, 'python')];
    expect(deriveLanguageHistoryV1(events)).toEqual({
      ok: true,
      history: [
        { sequence: 0, language: 'c' },
        { sequence: 2, language: 'python' },
      ],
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
    ['a language given as an array holding a valid one', languageSet(3, ['c'])],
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

describe('the root input', () => {
  const session = SESSION_ROOT;
  const exam = EXAM_ROOT;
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
    ['a 65-character fingerprintHash', { ...session, fingerprintHash: `${HEX_A}a` }, 'field-invalid'],
    [
      'a fingerprintHash with a leading non-hex character',
      { ...session, fingerprintHash: `x${HEX_A}` },
      'field-invalid',
    ],
    ['a hash given as an array holding the hex string', { ...session, nonce: [HEX_A] }, 'field-invalid'],
    ['a problemId given as an array holding a string', withField(exam, 'anchor.problemId', ['p1']), 'field-invalid'],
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
    expect(codeOf(() => computeRootV2(input as RootInputV2))).toBe(code);
  });

  it.each(['casual', 'class', 'assignment'] as const)('accepts %s mode with a session anchor', (mode) => {
    expect(codeOf(() => computeRootV2({ ...session, mode }))).toBe('accepted');
  });

  it('accepts a 64-character startToken', () => {
    expect(codeOf(() => computeRootV2(withField(exam, 'anchor.startToken', 'Z'.repeat(64))))).toBe('accepted');
  });

  it('rejects a 65-character startToken', () => {
    expect(codeOf(() => computeRootV2(withField(exam, 'anchor.startToken', 'Z'.repeat(65))))).toBe('field-invalid');
  });

  it('accepts a 200-character problemId', () => {
    expect(codeOf(() => computeRootV2(withField(exam, 'anchor.problemId', 'p'.repeat(200))))).toBe('accepted');
  });

  it('rejects a 201-character problemId', () => {
    expect(codeOf(() => computeRootV2(withField(exam, 'anchor.problemId', 'p'.repeat(201))))).toBe('field-invalid');
  });
});

describe('computeContentHashV1', () => {
  it('computes the content hash the same way as the legacy computeHash', async () => {
    expect(computeContentHashV1('int main(){}\n')).toBe(await computeHash('int main(){}\n'));
  });

  it('rejects a non-string content', () => {
    expect(codeOf(() => computeContentHashV1(1 as unknown as string))).toBe('field-invalid');
  });
});

describe('the final hash input', () => {
  const input = FINAL_INPUT;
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
    expect(codeOf(() => computeFinalHashV2(value as FinalHashInputV1))).toBe(code);
  });
});

describe('the session token fields', () => {
  const payload = TOKEN_PAYLOAD;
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
    expect(codeOf(() => validateSessionTokenPayloadV2(value))).toBe(code);
  });

  it('accepts null hostname and action', () => {
    expect(codeOf(() => validateSessionTokenPayloadV2({ ...payload, hostname: null, action: null }))).toBe('accepted');
  });

  it('accepts a parsable 40-character issuedAt', () => {
    const issuedAt = `${GMT_TIMESTAMP}${' '.repeat(11)}`;
    expect(codeOf(() => validateSessionTokenPayloadV2({ ...payload, issuedAt }))).toBe('accepted');
  });

  it('accepts a 200-character sessionId', () => {
    expect(codeOf(() => validateSessionTokenPayloadV2({ ...payload, sessionId: 'a'.repeat(200) }))).toBe('accepted');
  });
});

describe('the signed checkpoint fields', () => {
  const payload = CHECKPOINT_PAYLOAD;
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
    expect(codeOf(() => validateSignedCheckpointPayloadV2(value))).toBe(code);
  });
});

describe('the exam package core', () => {
  const core = packageVector.cases[0]!.core;
  const rejections: [string, unknown, SpecV1ErrorCode][] = [
    ['a non-object core', 'core', 'not-an-object'],
    ['a legacy core with formatVersion', { ...core, formatVersion: 1 }, 'key-set-mismatch'],
    ['a kind rewritten to typing-proof', { ...core, kind: 'typing-proof' }, 'kind-mismatch'],
    ['a specVersion rewritten to 1', { ...core, specVersion: 1 }, 'spec-version-mismatch'],
    ['an empty examId', { ...core, examId: '' }, 'field-invalid'],
    ['a 201-character problemId', { ...core, problemId: 'p'.repeat(201) }, 'field-invalid'],
    ['an empty variant', { ...core, variant: '' }, 'field-invalid'],
    ['the scrypt KDF', withField(core, 'kdf.algorithm', 'scrypt'), 'field-invalid'],
    ['an extra KDF key', withField(core, 'kdf.version', 19), 'key-set-mismatch'],
    ['a non-object KDF', { ...core, kdf: 'argon2id' }, 'not-an-object'],
    ['KDF parameters out of range', withField(core, 'kdf.params.memKiB', 128), 'field-invalid'],
    ['a 33-hex salt', withField(core, 'kdf.salt', 'a'.repeat(33)), 'field-invalid'],
    ['a salt with a leading non-hex character', withField(core, 'kdf.salt', `x${'a'.repeat(32)}`), 'field-invalid'],
    ['a 15-byte salt', withField(core, 'kdf.salt', 'a'.repeat(30)), 'field-invalid'],
    ['the AES-128-GCM cipher', withField(core, 'cipher.algorithm', 'AES-128-GCM'), 'field-invalid'],
    ['an extra cipher key', withField(core, 'cipher.tag', 'x'), 'key-set-mismatch'],
    ['a non-object cipher', { ...core, cipher: null }, 'not-an-object'],
    ['a 16-byte IV', withField(core, 'cipher.iv', 'a'.repeat(32)), 'field-invalid'],
    ['an empty ciphertext', withField(core, 'cipher.ciphertext', ''), 'field-invalid'],
    ['a non-base64 ciphertext', withField(core, 'cipher.ciphertext', 'AAA*'), 'field-invalid'],
    ['a numeric ciphertext whose digits look like base64', withField(core, 'cipher.ciphertext', 1234), 'field-invalid'],
    ['base64 with one character before the padding', withField(core, 'cipher.ciphertext', 'AAAAA==='), 'field-invalid'],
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
    expect(codeOf(() => validateExamPackageCoreV2(value))).toBe(code);
  });

  it('accepts an empty language list (no restriction)', () => {
    expect(codeOf(() => validateExamPackageCoreV2(withField(core, 'allowed.languages', [])))).toBe('accepted');
  });

  it.each(['AAAA', 'AAA=', 'AA=='])('accepts the base64 ciphertext %s', (ciphertext) => {
    expect(codeOf(() => validateExamPackageCoreV2(withField(core, 'cipher.ciphertext', ciphertext)))).toBe('accepted');
  });

  it('accepts a non-null variant', () => {
    expect(codeOf(() => validateExamPackageCoreV2({ ...core, variant: 'b' }))).toBe('accepted');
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

describe('a signed envelope', () => {
  let publicKey: CryptoKey;
  beforeAll(async () => {
    publicKey = await importVerifyKeyV1(tokenVector.publicKeyJwk);
  });

  it('verifies the recorded envelope with the public test key', async () => {
    expect(await verifySessionTokenV2(tokenVector.envelope, publicKey)).toEqual({
      valid: true,
      payload: tokenVector.envelope.payload,
    });
  });

  it('fails when one byte of the signature changes', async () => {
    const envelope = { ...tokenVector.envelope, signature: flipFirstByte(tokenVector.envelope.signature) };
    expect(await verifySessionTokenV2(envelope, publicKey)).toEqual({ valid: false, code: 'signature-invalid' });
  });

  it('fails when a payload field changes under the same signature', async () => {
    const envelope = withField(tokenVector.envelope, 'payload.issuedAt', '2026-12-01T00:00:00.001Z');
    expect(await verifySessionTokenV2(envelope, publicKey)).toEqual({ valid: false, code: 'signature-invalid' });
  });

  it('fails with a malformed signature hex', async () => {
    const envelope = { ...tokenVector.envelope, signature: tokenVector.envelope.signature.slice(2) };
    expect(await verifySessionTokenV2(envelope, publicKey)).toEqual({ valid: false, code: 'signature-invalid' });
  });

  it('fails with a non-string signature', async () => {
    const envelope = { ...tokenVector.envelope, signature: 1 };
    expect(await verifySessionTokenV2(envelope, publicKey)).toEqual({ valid: false, code: 'signature-invalid' });
  });

  it('fails with another algorithm', async () => {
    const envelope = { ...tokenVector.envelope, algorithm: 'Ed25519' };
    expect(await verifySessionTokenV2(envelope, publicKey)).toEqual({ valid: false, code: 'algorithm-mismatch' });
  });

  it('fails with an empty keyId', async () => {
    const envelope = { ...tokenVector.envelope, keyId: '' };
    expect(await verifySessionTokenV2(envelope, publicKey)).toEqual({ valid: false, code: 'envelope-malformed' });
  });

  it('fails with a non-object envelope', async () => {
    expect(await verifySessionTokenV2([tokenVector.envelope], publicKey)).toEqual({
      valid: false,
      code: 'envelope-malformed',
    });
  });

  it('fails with the exam authority key', async () => {
    const otherKey = await importVerifyKeyV1(packageVector.publicKeyJwk);
    expect(await verifySessionTokenV2(tokenVector.envelope, otherKey)).toEqual({
      valid: false,
      code: 'signature-invalid',
    });
  });
});

describe('the signature hex', () => {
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
    expect(await verifySessionTokenV2(envelope, publicKey)).toEqual({ valid: false, code: 'signature-invalid' });
  });

  it('does not turn an unexpected error while reading the payload into a verification code', async () => {
    const hostile = { ...payload };
    Object.defineProperty(hostile, 'kind', {
      enumerable: true,
      get() {
        throw new TypeError('boom');
      },
    });
    await expect(verifySessionTokenV2({ ...tokenVector.envelope, payload: hostile }, publicKey)).rejects.toThrow(
      'boom'
    );
  });
});
