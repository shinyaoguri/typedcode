/**
 * 言語の履歴の束縛 (#731 の shared 側、#914 受け入れ条件 8〜10)。
 *
 * typing-proof@2 は言語をチェーンの `languageSet` に記録し、検証器が履歴を導いて申告の `language` と
 * 試験の許可言語に照合する。legacy 1.2.0 の `language` は hash の対象外の申告値で、書き換えても結論は
 * 変わらない (system-spec §8.1)。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { verifyProofBySpec } from '../index.js';
import type { ExportedProofV2 } from '../types.js';
import { frozenContext, legacyDetail, loadFrozenProof } from './fixtures/frozenProofFixtures.js';
import {
  cloneJson,
  createTestKeys,
  examFixture,
  insertAt,
  recordProof,
  testContext,
  type ExamFixture,
  type TestKeys,
} from './fixtures/recordedProofFixtures.js';

let keys: TestKeys;
let exam: ExamFixture;
let cOnly: ExportedProofV2;
let switchedThroughHtml: ExportedProofV2;

beforeAll(async () => {
  keys = await createTestKeys();
  // p2 は starter を持たないので、許可は c だけ
  exam = await examFixture(keys, { allowedLanguages: ['c'] });
  cOnly = await recordProof('exam', exam.anchor, async (tp) => {
    await tp.recordLanguageSet('c');
    await tp.recordEvent(insertAt(0, 'a'));
    await tp.recordEvent(insertAt(1, 'b'));
  });
  switchedThroughHtml = await recordProof('exam', exam.anchor, async (tp) => {
    await tp.recordLanguageSet('c');
    await tp.recordEvent(insertAt(0, 'a'));
    await tp.recordLanguageSet('html');
    await tp.recordEvent(insertAt(1, 'b'));
    await tp.recordLanguageSet('c');
  });
});

describe('the declared language is bound to the language history (#731)', () => {
  it('fails a typing-proof@2 proof whose declared language alone is rewritten', async () => {
    const proof = cloneJson(cOnly);
    proof.language = 'python';
    const result = await verifyProofBySpec(proof, testContext(keys, { mode: 'fast' }));
    expect([result.checks.declarations, result.integrity]).toEqual([
      { status: 'fail', code: 'language-mismatch' },
      'failed',
    ]);
  });

  it('keeps a legacy 1.2.0 proof valid when its declared language alone is rewritten', async () => {
    const original = await verifyProofBySpec(loadFrozenProof('casual-anchored'), frozenContext({ mode: 'fast' }));
    const proof = loadFrozenProof('casual-anchored');
    proof.language = 'python';
    const rewritten = await verifyProofBySpec(proof, frozenContext({ mode: 'fast' }));
    expect({
      valid: legacyDetail(rewritten)?.legacyProof.valid,
      integrity: rewritten.integrity,
      declarations: rewritten.checks.declarations,
    }).toEqual({
      valid: legacyDetail(original)?.legacyProof.valid,
      integrity: original.integrity,
      declarations: { status: 'not-applicable' },
    });
  });
});

describe('the allowed languages are checked against the whole language history (#731)', () => {
  it('passes the problem binding when the history stays in c for a c-only exam', async () => {
    const result = await verifyProofBySpec(cOnly, testContext(keys, { mode: 'fast', examPackage: exam.file }));
    expect(result.checks.problemBinding).toEqual({ status: 'pass' });
  });

  it('fails the problem binding when the history switches to html and back to c', async () => {
    const result = await verifyProofBySpec(
      switchedThroughHtml,
      testContext(keys, { mode: 'fast', examPackage: exam.file })
    );
    expect(result.checks.problemBinding).toEqual({ status: 'fail', code: 'exam-language-not-allowed' });
  });

  it('passes the declarations of the proof that switched through html (only the exam rule rejects it)', async () => {
    const result = await verifyProofBySpec(switchedThroughHtml, testContext(keys, { mode: 'fast' }));
    expect(result.checks.declarations).toEqual({ status: 'pass' });
  });
});

describe('the language records are part of the chain (#731)', () => {
  /** languageSet の index (最初の 1 件) */
  const languageSetIndex = (proof: ExportedProofV2, nth = 0): number =>
    proof.proof.events.map((e, i) => (e.type === 'languageSet' ? i : -1)).filter((i) => i >= 0)[nth]!;

  it('fails the chain when a languageSet event is removed', async () => {
    const proof = cloneJson(switchedThroughHtml);
    proof.proof.events.splice(languageSetIndex(proof, 1), 1);
    const result = await verifyProofBySpec(proof, testContext(keys, { mode: 'fast' }));
    expect(result.checks.chain.status).toBe('fail');
  });

  it('fails the chain when a languageSet event is renumbered and relinked after removal', async () => {
    const proof = cloneJson(switchedThroughHtml);
    const removed = languageSetIndex(proof, 1);
    const events = proof.proof.events;
    const previous = events[removed]!.previousHash;
    events.splice(removed, 1);
    events[removed]!.previousHash = previous;
    for (let i = removed; i < events.length; i++) events[i]!.sequence = i;
    const result = await verifyProofBySpec(proof, testContext(keys, { mode: 'fast' }));
    expect(result.checks.chain).toEqual({ status: 'fail', code: 'hash-mismatch' });
  });

  it('fails the chain when the language of a languageSet event is rewritten', async () => {
    const proof = cloneJson(switchedThroughHtml);
    proof.proof.events[languageSetIndex(proof, 1)]!.data = { language: 'c' };
    const result = await verifyProofBySpec(proof, testContext(keys, { mode: 'fast' }));
    expect(result.checks.chain).toEqual({ status: 'fail', code: 'hash-mismatch' });
  });

  it('fails the declarations with language-history-invalid when the first languageSet is malformed', async () => {
    const proof = cloneJson(cOnly);
    proof.proof.events[languageSetIndex(proof)]!.data = { language: 'C++ ' };
    const result = await verifyProofBySpec(proof, testContext(keys, { mode: 'fast' }));
    expect(result.checks.declarations).toEqual({ status: 'fail', code: 'language-history-invalid' });
  });
});
