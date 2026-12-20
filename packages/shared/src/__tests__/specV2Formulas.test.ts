/**
 * 新仕様 typing-proof@2 の識別子と式 (root・event・最終 hash。#1140、system-spec §4.12)。
 *
 * 期待値は `specV2Samples.ts` の独立した計算 (node:crypto) か、手で書き下した正準文字列の SHA-256。
 */

import { describe, expect, it } from 'vitest';
import { LEGACY_1_2_0_EVENT_TYPES, TYPING_PROOF_V2_EVENT_TYPES } from '../specs/eventTypes.js';
import {
  computeEventHashV1,
  computeFinalHashV1,
  computeRootV1,
  type FinalHashInputV1,
  type RootInputV1,
} from '../specs/typingProofV1/formulas.js';
import { SPEC_V1_TAGS } from '../specs/typingProofV1/constants.js';
import {
  EXAM_PACKAGE_SPEC_V2,
  SEB_ATTESTATION_SPEC_V1,
  SESSION_TOKEN_SPEC_V2,
  SIGNED_CHECKPOINT_SPEC_V2,
  SPEC_V2_TAGS,
  TYPING_PROOF_SPEC_V2,
  TYPING_PROOF_V2_COMPANION_SPECS,
  computeEventHashV2,
  computeFinalHashV2,
  computeRootV2,
  type RootInputV2,
} from '../specs/typingProofV2/index.js';
import {
  EXAM_ROOT,
  HEX_A,
  HEX_B,
  NONE_ROOT,
  REPLACE_ALL_EVENT,
  SERVER_NONCE,
  SESSION_ROOT,
  TYPE_EVENT,
  expectedHash,
  plainEvent,
  rejectionOf,
  sampleProof,
  sha256Hex,
  withField,
  withoutKey,
} from './specV2Samples.js';

const ROOT_TAG = 'typedcode:typing-proof@2:root';
const EVENT_TAG = 'typedcode:typing-proof@2:event';
const FINAL_TAG = 'typedcode:typing-proof@2:final';
const FINAL_INPUT = sampleProof().typingProofData;

// ============================================================================
// 識別子
// ============================================================================

describe('typing-proof@2 identifiers', () => {
  it('names the specs typing-proof@2, exam-package@2, session-token@2, signed-checkpoint@2 and seb-attestation@1', () => {
    expect([
      TYPING_PROOF_SPEC_V2,
      EXAM_PACKAGE_SPEC_V2,
      SESSION_TOKEN_SPEC_V2,
      SIGNED_CHECKPOINT_SPEC_V2,
      SEB_ATTESTATION_SPEC_V1,
    ]).toEqual(['typing-proof@2', 'exam-package@2', 'session-token@2', 'signed-checkpoint@2', 'seb-attestation@1']);
  });

  it('lets typing-proof@2 combine with exactly the @2 companions and seb-attestation@1', () => {
    expect([...TYPING_PROOF_V2_COMPANION_SPECS].sort()).toEqual([
      'exam-package@2',
      'seb-attestation@1',
      'session-token@2',
      'signed-checkpoint@2',
    ]);
  });

  it('separates the domains with six tags that name @2', () => {
    expect(SPEC_V2_TAGS).toEqual({
      root: ROOT_TAG,
      event: EVENT_TAG,
      final: FINAL_TAG,
      checkpointLink: 'typedcode:signed-checkpoint@2:link',
      checkpointEnvelope: 'typedcode:signed-checkpoint@2:envelope',
      examPackageCore: 'typedcode:exam-package@2:core',
    });
  });

  it('shares no tag with typing-proof@1', () => {
    const v1Tags: readonly string[] = Object.values(SPEC_V1_TAGS);
    expect(Object.values(SPEC_V2_TAGS).filter((tag) => v1Tags.includes(tag))).toEqual([]);
  });

  it('allows the legacy event types, languageSet and the six added event types', () => {
    expect([...TYPING_PROOF_V2_EVENT_TYPES]).toEqual([
      ...LEGACY_1_2_0_EVENT_TYPES,
      'languageSet',
      'searchPerformed',
      'replacePerformed',
      'sebAttestation',
      'sebAbsent',
      'screenshotFailed',
      'checkpointReceived',
    ]);
  });
});

// ============================================================================
// root
// ============================================================================

describe('computeRootV2', () => {
  it('hashes the hand-written canonical form of the tagged root input', () => {
    const canonical =
      `["typedcode:typing-proof@2:root",{"anchor":{"serverNonce":"${SERVER_NONCE}","type":"session"},` +
      `"fingerprintHash":"${SESSION_ROOT.fingerprintHash}","mode":"class","nonce":"${SESSION_ROOT.nonce}"}]`;
    expect(computeRootV2(SESSION_ROOT)).toBe(sha256Hex(canonical));
  });

  it.each([
    ['without an anchor', NONE_ROOT],
    ['anchored by a session token', SESSION_ROOT],
    ['bound to exam-package@2', EXAM_ROOT],
  ] as [string, RootInputV2][])('matches the independently computed root %s', (_name, input) => {
    expect(computeRootV2(input)).toBe(expectedHash(ROOT_TAG, input));
  });

  it.each([
    ['mode', NONE_ROOT, 'class'],
    ['fingerprintHash', NONE_ROOT, HEX_A],
    ['nonce', NONE_ROOT, HEX_A],
    ['anchor.serverNonce', SESSION_ROOT, HEX_A],
    ['anchor.packageHash', EXAM_ROOT, HEX_A],
    ['anchor.startToken', EXAM_ROOT, 'K7M2Q9XS'],
    ['anchor.problemId', EXAM_ROOT, 'p2'],
    ['anchor.problemContentHash', EXAM_ROOT, HEX_A],
  ] as [string, RootInputV2, string][])('changes the root when %s changes', (path, input, replacement) => {
    expect(computeRootV2(withField(input, path, replacement))).not.toBe(computeRootV2(input));
  });

  it.each([
    ['casual mode with an exam anchor', { ...EXAM_ROOT, mode: 'casual' }, 'mode-anchor-mismatch', 'mode'],
    ['an unknown mode', { ...NONE_ROOT, mode: 'practice' }, 'mode-invalid', 'mode'],
    ['an unknown top-level key', { ...NONE_ROOT, specVersion: 2 }, 'key-set-mismatch', 'root'],
    ['an extra anchor key', withField(EXAM_ROOT, 'anchor.seb', null), 'key-set-mismatch', 'anchor'],
    ['an uppercase nonce', { ...NONE_ROOT, nonce: HEX_A.toUpperCase() }, 'field-invalid', 'nonce'],
  ])('rejects %s', (_name, input, code, path) => {
    expect(rejectionOf(() => computeRootV2(input as RootInputV2))).toEqual({ code, path });
  });
});

// ============================================================================
// event
// ============================================================================

describe('computeEventHashV2', () => {
  it('hashes the hand-written canonical form of the ten fields of a typed character', () => {
    const canonical =
      '["typedcode:typing-proof@2:event",{"data":"i","edit":{"group":0,"kind":"type","replacementSource":null},' +
      `"inputType":"insertText","previousHash":"${HEX_A}",` +
      '"range":{"endColumn":1,"endLineNumber":1,"startColumn":1,"startLineNumber":1},' +
      '"rangeLength":0,"rangeOffset":0,"sequence":2,"timestamp":12.5,"type":"contentChange"}]';
    expect(computeEventHashV2(TYPE_EVENT)).toBe(sha256Hex(canonical));
  });

  it('matches the independently computed hash of a replace-all edit', () => {
    expect(computeEventHashV2(REPLACE_ALL_EVENT)).toBe(expectedHash(EVENT_TAG, REPLACE_ALL_EVENT));
  });

  it('hashes edit as null for an event that is not a content change', () => {
    const event = plainEvent('focusChange', { focused: true });
    expect(computeEventHashV2(event)).toBe(expectedHash(EVENT_TAG, { ...event, edit: null }));
  });

  it('hashes a missing edit the same as null for an event that is not a content change', () => {
    const event = plainEvent('focusChange', { focused: true });
    expect(computeEventHashV2(withoutKey(event, 'edit'))).toBe(computeEventHashV2(event));
  });

  it('ignores fields outside the hashed ones (hash, description)', () => {
    expect(computeEventHashV2({ ...TYPE_EVENT, hash: HEX_B, description: 'x' })).toBe(computeEventHashV2(TYPE_EVENT));
  });

  it.each([
    ['sequence', 3],
    ['timestamp', 12.500000000000002],
    ['inputType', 'insertTab'],
    ['data', 'j'],
    ['rangeOffset', 1],
    ['rangeLength', 2],
    ['range.endColumn', 2],
    ['edit.kind', 'replace'],
    ['edit.group', 4],
    ['edit.replacementSource', 'typed'],
    ['previousHash', HEX_B],
  ])('changes the event hash when %s changes', (path, replacement) => {
    expect(computeEventHashV2(withField(REPLACE_ALL_EVENT, path, replacement))).not.toBe(
      computeEventHashV2(REPLACE_ALL_EVENT)
    );
  });

  it('changes the event hash when the type changes', () => {
    const event = plainEvent('focusChange', { focused: true });
    expect(computeEventHashV2({ ...event, type: 'visibilityChange' })).not.toBe(computeEventHashV2(event));
  });

  it.each([
    ['a negative sequence', withField(TYPE_EVENT, 'sequence', -1), 'field-invalid', 'sequence'],
    ['a null previousHash', withField(TYPE_EVENT, 'previousHash', null), 'field-invalid', 'previousHash'],
    ['a non-object event', 'event', 'not-an-object', 'event'],
  ])('rejects %s', (_name, event, code, path) => {
    expect(rejectionOf(() => computeEventHashV2(event as never))).toEqual({ code, path });
  });
});

describe('typing-proof@2 events carry no PoSW', () => {
  it.each([
    [
      'the PoSW of typing-proof@1',
      { iterations: 1000, nonce: 'a'.repeat(32), intermediateHash: HEX_A, computeTimeMs: 1 },
    ],
    ['an empty object', {}],
    ['null', null],
    ['undefined', undefined],
    ['zero', 0],
  ])('rejects an event whose posw is %s', (_name, posw) => {
    expect(rejectionOf(() => computeEventHashV2({ ...TYPE_EVENT, posw }))).toEqual({
      code: 'key-set-mismatch',
      path: 'posw',
    });
  });

  it('rejects a posw on an event that is not a content change', () => {
    const event = { ...plainEvent('focusChange', { focused: true }), posw: null };
    expect(rejectionOf(() => computeEventHashV2(event))).toEqual({ code: 'key-set-mismatch', path: 'posw' });
  });

  it('cannot be hashed by the typing-proof@1 formula', () => {
    expect(rejectionOf(() => computeEventHashV1(TYPE_EVENT))).toEqual({ code: 'not-an-object', path: 'posw' });
  });
});

// ============================================================================
// 最終 hash
// ============================================================================

describe('computeFinalHashV2', () => {
  it('matches the independently computed final hash', () => {
    expect(computeFinalHashV2(FINAL_INPUT)).toBe(expectedHash(FINAL_TAG, FINAL_INPUT));
  });

  it.each([
    ['initialEventChainHash', HEX_A],
    ['finalEventChainHash', HEX_A],
    ['finalContentHash', HEX_A],
    ['fingerprintHash', HEX_A],
    ['nonce', HEX_A],
    ['metadata.totalEvents', 4],
    ['metadata.bulkInsertEvents', 1],
    ['metadata.averageTypingSpeed', 0.3],
  ])('changes the final hash when %s changes', (path, replacement) => {
    expect(computeFinalHashV2(withField(FINAL_INPUT, path, replacement))).not.toBe(computeFinalHashV2(FINAL_INPUT));
  });

  it('rejects an extra key', () => {
    const input = { ...FINAL_INPUT, mode: 'casual' } as FinalHashInputV1;
    expect(rejectionOf(() => computeFinalHashV2(input))).toEqual({ code: 'key-set-mismatch', path: 'final' });
  });
});

// ============================================================================
// 版の束縛
// ============================================================================

describe('typing-proof@1 and @2 never agree on the same input', () => {
  it.each([
    ['without an anchor', NONE_ROOT],
    ['anchored by a session token', SESSION_ROOT],
  ] as [string, RootInputV1 & RootInputV2][])('gives a different root %s', (_name, input) => {
    expect(computeRootV2(input)).not.toBe(computeRootV1(input));
  });

  it('gives a different final hash', () => {
    expect(computeFinalHashV2(FINAL_INPUT)).not.toBe(computeFinalHashV1(FINAL_INPUT));
  });
});
