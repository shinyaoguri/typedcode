/**
 * typing-proof@2 の構造の検査 (`isTypingProofV2Structure`) と、legacy 1.2.0 の構造の検査がイベント型を
 * 仕様ごとの一覧で縛ること (#914、system-spec §5.3)。構造が合わない proof は `malformed`
 * (`structure-invalid`) で、どの検証器も呼ばない。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { identifyProofSpec } from '../index.js';
import type { ExportedProofV2 } from '../types.js';
import { loadFrozenProof } from './fixtures/frozenProofFixtures.js';
import {
  cloneJson,
  createTestKeys,
  examFixture,
  recordProof,
  sessionAnchor,
} from './fixtures/recordedProofFixtures.js';

let casual: ExportedProofV2;
let session: ExportedProofV2;
let exam: ExportedProofV2;

beforeAll(async () => {
  const keys = await createTestKeys();
  casual = await recordProof('casual', { type: 'none' });
  session = await recordProof('class', await sessionAnchor(keys));
  exam = await recordProof('exam', (await examFixture(keys)).anchor);
});

type Mutation = (p: Record<string, unknown>) => void;
const record = (value: unknown): Record<string, unknown> => value as Record<string, unknown>;

function codeOf(base: ExportedProofV2, mutate: Mutation): string | undefined {
  const proof = record(cloneJson(base));
  mutate(proof);
  return identifyProofSpec(proof).code;
}

describe('typing-proof@2 structure', () => {
  it.each([
    ['casual', () => casual],
    ['session', () => session],
    ['exam', () => exam],
  ])('accepts the %s proof the writer exported', (_name, proof) => {
    expect(identifyProofSpec(proof()).status).toBe('supported');
  });

  it.each<[string, Mutation]>([
    ['an unknown top-level key', (p) => (p.rootAnchored = true)],
    ['a legacy version beside the kind', (p) => (p.version = '1.2.0')],
    ['a missing mode', (p) => delete p.mode],
    ['a mode outside the value range', (p) => (p.mode = 'homework')],
    ['a missing language', (p) => delete p.language],
    ['a missing content', (p) => delete p.content],
    ['a non-string filename', (p) => (p.filename = 1)],
    ['an unknown key in typingProofData', (p) => (record(p.typingProofData).deviceId = 'x')],
    ['a missing metadata key in typingProofData', (p) => delete record(record(p.typingProofData).metadata).dropEvents],
    ['a legacy proof.signature', (p) => (record(p.proof).signature = 'x')],
    ['a null event', (p) => (record(p.proof).events as unknown[]).push(null)],
    ['an event type outside typing-proof@2', (p) => (record((record(p.proof).events as unknown[])[1]).type = 'macro')],
    ['a non-array checkpoints', (p) => (p.checkpoints = {})],
    ['a checkpoint signature without a payload', (p) => (record((p.checkpoints as unknown[])[0]).signature = {})],
    ['a fingerprint without components', (p) => delete record(p.fingerprint).components],
    ['a missing fingerprint', (p) => delete p.fingerprint],
    ['a non-string language', (p) => (p.language = 1)],
    ['a non-string content', (p) => (p.content = null)],
    ['a non-string typingProofHash', (p) => (p.typingProofHash = 1)],
    ['a non-object metadata', (p) => (p.metadata = 'meta')],
    ['a non-string proof.finalHash', (p) => (record(p.proof).finalHash = 1)],
    ['a non-number proof.totalEvents', (p) => (record(p.proof).totalEvents = '3')],
    ['a non-finite proof.startTime', (p) => (record(p.proof).startTime = null)],
    ['a non-number proof.endTime', (p) => (record(p.proof).endTime = '0')],
    ['an unknown key in proof', (p) => (record(p.proof).rootAnchored = true)],
    ['a missing key in proof', (p) => delete record(p.proof).startTime],
    ['a non-object fingerprint', (p) => (p.fingerprint = 'fp')],
    ['a fingerprint without a string hash', (p) => (record(p.fingerprint).hash = 1)],
    ['a non-object checkpoint', (p) => (p.checkpoints as unknown[]).push('cp')],
  ])('reports %s as structure-invalid', (_label, mutate) => {
    expect(codeOf(casual, mutate)).toBe('structure-invalid');
  });

  it('reports a token without a payload as structure-invalid', () => {
    expect(codeOf(session, (p) => delete record(p.sessionStartToken).payload)).toBe('structure-invalid');
  });

  it('accepts an exam block whose variant is a string', () => {
    expect(codeOf(exam, (p) => (record(p.exam).variant = 'A'))).toBeUndefined();
  });

  it('accepts a proof without the optional metadata and checkpoints', () => {
    expect(
      codeOf(casual, (p) => {
        delete p.metadata;
        delete p.checkpoints;
      })
    ).toBeUndefined();
  });

  it('reports an exam block beside a session token as structure-invalid', () => {
    expect(codeOf(exam, (p) => (p.sessionStartToken = session.sessionStartToken))).toBe('structure-invalid');
  });

  it.each<[string, Mutation]>([
    ['a legacy rootBinding', (p) => (record(p.exam).rootBinding = 'v2')],
    ['a legacy examProofVersion', (p) => (record(p.exam).examProofVersion = 1)],
    ['another packageSpec', (p) => (record(p.exam).packageSpec = 'exam-package@1')],
    ['a missing variant', (p) => delete record(p.exam).variant],
    ['a non-string variant', (p) => (record(p.exam).variant = 1)],
    ['a non-string examId', (p) => (record(p.exam).examId = 1)],
    ['a non-string startToken', (p) => (record(p.exam).startToken = null)],
  ])('reports an exam block with %s as structure-invalid', (_label, mutate) => {
    expect(codeOf(exam, mutate)).toBe('structure-invalid');
  });
});

describe('legacy 1.2.0 structure keeps its own event types', () => {
  it('reports a legacy proof carrying a languageSet event as structure-invalid', () => {
    const proof = loadFrozenProof('casual-anchored');
    (proof.proof.events[3] as { type: string }).type = 'languageSet';
    expect(identifyProofSpec(proof)).toEqual({
      status: 'malformed',
      declared: { version: '1.2.0' },
      code: 'structure-invalid',
    });
  });
});
