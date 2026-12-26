/**
 * TypingProof の typing-proof@2 モードの書き手のうち、fingerprint・anchor・言語の記録・イベントの data・
 * legacy の状態との取り違え (system-spec §4.12)。式との一致・`edit`・チェックポイント・保存は `typingProofV2Writer.test.ts`。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { buildExamPackageV2, examPackageCoreOfV2, type ExamPackageFileV2 } from '../exam/examPackageV2.js';
import { EXAM_BUNDLE_SCHEMA, computeBundleProblemHash } from '../exam/examBundle.js';
import { computeFingerprintHashV1, type ProofModeV1 } from '../specs/typingProofV1/index.js';
import { TypingProof } from '../typingProof/TypingProof.js';
import type { ExportedProofV2, FingerprintComponents, TypingProofV2AnchorSource } from '../types.js';
import {
  type RootAnchorV2,
  type SessionTokenPayloadV2,
  computeEventHashV2,
  computeExamPackageHashV2,
  computeRootV2,
  createSessionTokenV2,
} from '../specs/typingProofV2/index.js';

const FP = 'f'.repeat(64);
const COMPONENTS = { lang: 'ja-JP' } as unknown as FingerprintComponents;
/** typing-proof@2 の書き手が components から導く fingerprintHash */
const FP_TAGGED = computeFingerprintHashV1(COMPONENTS);
const SERVER_NONCE = 'c'.repeat(64);
const START_TOKEN = 'ABCD2345';
const UNKNOWN_EDIT = { kind: 'unknown', group: 0, replacementSource: null } as const;

let signer: { keyId: string; privateKey: CryptoKey };
let sessionAnchor: Extract<TypingProofV2AnchorSource, { type: 'session' }>;
let examAnchor: Extract<TypingProofV2AnchorSource, { type: 'exam' }>;
let examFile: ExamPackageFileV2;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  signer = { keyId: 'test-key-1', privateKey: pair.privateKey };

  const tokenPayload: SessionTokenPayloadV2 = {
    kind: 'session-token',
    specVersion: 2,
    proofSpec: 'typing-proof@2',
    sessionId: 'session-1',
    serverNonce: SERVER_NONCE,
    fingerprintHash: FP_TAGGED,
    issuedAt: '2026-12-01T00:00:00.000Z',
    turnstileVerified: true,
    hostname: null,
    action: null,
  };
  sessionAnchor = {
    type: 'session',
    serverNonce: SERVER_NONCE,
    sessionStartToken: await createSessionTokenV2(tokenPayload, signer),
  };

  const problem = { problemId: 'p1', statement: '# Problem 1' };
  examFile = await buildExamPackageV2(
    {
      examId: 'exam-1',
      problemId: 'bundle',
      variant: null,
      kdf: { salt: '00112233445566778899aabbccddeeff', params: { memKiB: 256, iterations: 1, parallelism: 1 } },
      releaseTime: '2026-12-01T00:00:00.000Z',
      deadline: '2026-12-01T02:00:00.000Z',
      allowed: { languages: ['c'] },
      seb: null,
      input: null,
    },
    { schema: EXAM_BUNDLE_SCHEMA, problems: [problem] },
    START_TOKEN,
    signer
  );
  examAnchor = {
    type: 'exam',
    packageHash: computeExamPackageHashV2(examPackageCoreOfV2(examFile)),
    examId: 'exam-1',
    problemId: 'p1',
    variant: null,
    startToken: START_TOKEN,
    problemContentHash: await computeBundleProblemHash(problem),
  };
});

async function createV2(mode: ProofModeV1, anchor: TypingProofV2AnchorSource): Promise<TypingProof> {
  const tp = new TypingProof();
  await tp.initializeV2({
    mode,
    fingerprintComponents: COMPONENTS,
    anchor,
  });
  return tp;
}

/** 言語を決めて 2 文字打つ (`ab`) */
async function typeSample(tp: TypingProof): Promise<void> {
  await tp.recordLanguageSet('c');
  await tp.recordEvent({ type: 'keyDown', data: null });
  for (const [offset, text] of [
    [0, 'a'],
    [1, 'b'],
  ] as const) {
    await tp.recordEvent({
      type: 'contentChange',
      inputType: 'insertText',
      data: text,
      rangeOffset: offset,
      rangeLength: 0,
      edit: { kind: 'unknown', group: tp.nextEditGroup(), replacementSource: null },
      range: { startLineNumber: 1, startColumn: offset + 1, endLineNumber: 1, endColumn: offset + 1 },
    });
  }
}

/** proof の申告値から root の anchor を組む (検証器が root を再計算するときと同じ材料) */
function rootAnchorFromProof(proof: ExportedProofV2): RootAnchorV2 {
  if (proof.exam) {
    return {
      type: 'exam',
      packageSpec: proof.exam.packageSpec,
      packageHash: proof.exam.packageHash,
      startToken: proof.exam.startToken,
      problemId: proof.exam.problemId,
      problemContentHash: proof.exam.problemContentHash,
    };
  }
  if (proof.sessionStartToken) return { type: 'session', serverNonce: proof.sessionStartToken.payload.serverNonce };
  return { type: 'none' };
}

/** JSON を通した写し (ファイルとして書き出した後の値) */
function asWritten(proof: ExportedProofV2): ExportedProofV2 {
  return JSON.parse(JSON.stringify(proof)) as ExportedProofV2;
}

describe('typing-proof@2 writer: fingerprint', () => {
  it('derives fingerprintHash from the components as SHA-256 of C(components)', async () => {
    const tp = await createV2('casual', { type: 'none' });
    await typeSample(tp);
    const proof = asWritten(await tp.exportProofV2('ab'));
    expect([proof.typingProofData.fingerprintHash, proof.fingerprint.hash]).toEqual([
      computeFingerprintHashV1(proof.fingerprint.components),
      computeFingerprintHashV1(proof.fingerprint.components),
    ]);
  });

  it('hashes the components as written, dropping undefined members like JSON does', async () => {
    const tp = new TypingProof();
    const components = { lang: 'ja-JP', canvas: undefined } as unknown as FingerprintComponents;
    await tp.initializeV2({ mode: 'casual', fingerprintComponents: components, anchor: { type: 'none' } });
    await typeSample(tp);
    const proof = await tp.exportProofV2('ab');
    expect(proof.typingProofData.fingerprintHash).toBe(FP_TAGGED);
  });

  it('refuses to restore a typing-proof@2 state whose saved fingerprintHash is not derived from the saved components', async () => {
    const tp = await createV2('casual', { type: 'none' });
    const state = { ...tp.serializeState(), fingerprint: { hash: FP, components: COMPONENTS } };
    await expect(TypingProof.fromSerializedState(state, FP_TAGGED, COMPONENTS)).rejects.toThrow(
      /computeFingerprintHashV1/
    );
  });

  it('refuses to restore a typing-proof@2 state saved without a fingerprint when the passed hash is not derived from the passed components', async () => {
    const tp = await createV2('casual', { type: 'none' });
    const { fingerprint: _saved, ...withoutFingerprint } = tp.serializeState();
    await expect(TypingProof.fromSerializedState(withoutFingerprint, FP, COMPONENTS)).rejects.toThrow(
      /computeFingerprintHashV1/
    );
  });

  it('restores a typing-proof@2 state with its saved fingerprint, so a changed restore-time fingerprint keeps the root', async () => {
    const tp = await createV2('casual', { type: 'none' });
    await typeSample(tp);
    const changed = { lang: 'en-US' } as unknown as FingerprintComponents;
    const restored = await TypingProof.fromSerializedState(
      JSON.parse(JSON.stringify(tp.serializeState())),
      computeFingerprintHashV1(changed),
      changed
    );
    const proof = await restored.exportProofV2('ab');
    const root = computeRootV2({
      mode: 'casual',
      fingerprintHash: proof.typingProofData.fingerprintHash,
      nonce: proof.typingProofData.nonce,
      anchor: rootAnchorFromProof(proof),
    });
    expect([proof.fingerprint.hash, proof.proof.events[0]?.previousHash]).toEqual([FP_TAGGED, root]);
  });
});

describe('typing-proof@2 writer: anchors in the proof', () => {
  it('carries the session token envelope only for the session anchor', async () => {
    const tp = await createV2('class', sessionAnchor);
    await typeSample(tp);
    const proof = await tp.exportProofV2('ab');
    expect(proof.sessionStartToken).toEqual(sessionAnchor.sessionStartToken);
    expect(proof).not.toHaveProperty('exam');
  });

  it('carries the exam-package@2 block without legacy rootBinding / examProofVersion', async () => {
    const tp = await createV2('exam', examAnchor);
    await typeSample(tp);
    const proof = await tp.exportProofV2('ab');
    expect(proof.exam).toEqual({
      packageSpec: 'exam-package@2',
      examId: 'exam-1',
      problemId: 'p1',
      variant: null,
      packageHash: examAnchor.packageHash,
      problemContentHash: examAnchor.problemContentHash,
      startToken: START_TOKEN,
    });
    expect(proof).not.toHaveProperty('sessionStartToken');
  });

  it('refuses mode exam without an exam anchor', async () => {
    await expect(createV2('exam', { type: 'none' })).rejects.toThrow(/mode-anchor-mismatch/);
  });

  it('refuses a session anchor whose serverNonce differs from the token payload', async () => {
    await expect(createV2('class', { ...sessionAnchor, serverNonce: 'd'.repeat(64) })).rejects.toThrow(/serverNonce/);
  });

  it('refuses to initialize typing-proof@2 on an already initialized instance', async () => {
    const tp = new TypingProof();
    await tp.initialize(FP, COMPONENTS);
    await expect(
      tp.initializeV2({
        mode: 'casual',
        fingerprintComponents: COMPONENTS,
        anchor: { type: 'none' },
      })
    ).rejects.toThrow(/already initialized/);
  });
});

describe('typing-proof@2 writer: languageSet', () => {
  it('rejects a language outside LANGUAGE_PATTERN_V1', async () => {
    const tp = await createV2('casual', { type: 'none' });
    await expect(tp.recordLanguageSet('Python')).rejects.toThrow(/Invalid language/);
  });

  it('rejects a content event recorded before any languageSet', async () => {
    const tp = await createV2('casual', { type: 'none' });
    await expect(
      tp.recordEvent({ type: 'contentChange', inputType: 'insertText', data: 'a', edit: UNKNOWN_EDIT })
    ).rejects.toThrow(/languageSet before/);
    expect(tp.events).toHaveLength(0);
  });

  it('accepts a content event while the first languageSet is still being recorded', async () => {
    const tp = await createV2('casual', { type: 'none' });
    const pendingLanguage = tp.recordLanguageSet('c');
    const content = tp.recordEvent({
      type: 'contentChange',
      inputType: 'insertText',
      data: 'a',
      rangeOffset: 0,
      edit: UNKNOWN_EDIT,
    });
    await pendingLanguage;
    expect((await content).recorded).toBe(true);
  });

  it('allows non-content events before the first languageSet', async () => {
    const tp = await createV2('casual', { type: 'none' });
    const result = await tp.recordEvent({ type: 'focusChange', data: { focused: true } });
    expect(result.recorded).toBe(true);
  });

  it('rejects a languageSet recorded through recordEvent with extra data', async () => {
    const tp = await createV2('casual', { type: 'none' });
    const malformed = { type: 'languageSet', data: { language: 'c', extra: 1 } } as unknown as Parameters<
      TypingProof['recordEvent']
    >[0];
    await expect(tp.recordEvent(malformed)).rejects.toThrow(/languageSet must carry only/);
  });

  it('records languageSet with null inputType and range and data {language}', async () => {
    const tp = await createV2('casual', { type: 'none' });
    await tp.recordLanguageSet('python');
    expect(tp.events[0]).toMatchObject({
      type: 'languageSet',
      inputType: null,
      data: { language: 'python' },
      rangeOffset: null,
      rangeLength: null,
      range: null,
    });
  });

  it('declares the last language of the history at export', async () => {
    const tp = await createV2('casual', { type: 'none' });
    await typeSample(tp);
    await tp.recordLanguageSet('python');
    const proof = await tp.exportProofV2('ab');
    expect(proof.language).toBe('python');
  });

  it('refuses to export a proof without any languageSet', async () => {
    const tp = await createV2('casual', { type: 'none' });
    await tp.recordEvent({ type: 'focusChange', data: { focused: true } });
    await expect(tp.exportProofV2('')).rejects.toThrow(/at least one languageSet/);
  });

  it('refuses recordLanguageSet on a legacy proof', async () => {
    const tp = new TypingProof();
    await tp.initialize(FP, COMPONENTS);
    await expect(tp.recordLanguageSet('c')).rejects.toThrow(/recordLanguageSet is not available for/);
  });

  it('refuses a languageSet event on a legacy proof', async () => {
    const tp = new TypingProof();
    await tp.initialize(FP, COMPONENTS);
    const languageSet = { type: 'languageSet', data: { language: 'c' } } as const;
    await expect(tp.recordEvent(languageSet)).rejects.toThrow(/not part of legacy 1.2.0/);
  });
});

describe('typing-proof@2 writer: reset and persistence', () => {
  it('keeps the legacy serialized state free of spec fields', async () => {
    const tp = new TypingProof();
    await tp.initialize(FP, COMPONENTS);
    const state = tp.serializeState();
    expect(state).not.toHaveProperty('spec');
    expect(state).not.toHaveProperty('typingProofV2');
  });

  it('refuses to restore a typing-proof@2 state into an initialized legacy proof', async () => {
    const recorded = await createV2('casual', { type: 'none' });
    const legacy = new TypingProof();
    await legacy.initialize(FP, COMPONENTS);
    expect(() => legacy.restoreState(recorded.serializeState())).toThrow(/Cannot restore a typing-proof@2 state/);
  });

  it('refuses a legacy state that carries a typing-proof@2 context', () => {
    const tp = new TypingProof();
    const state = {
      events: [],
      currentHash: null,
      startTime: 0,
      typingProofV2: { mode: 'casual', anchor: { type: 'none' } },
    };
    expect(() => tp.restoreState(state as never)).toThrow(/legacy state must not carry/);
  });
});

describe('typing-proof@2 writer: event data with unset fields (#935)', () => {
  it('records an event whose data has undefined fields, hashing the data as it is written (without them)', async () => {
    const tp = await createV2('casual', { type: 'none' });
    await tp.recordLanguageSet('c');
    // editor の記録元は未設定の項目を `undefined` で持つ (打鍵の flightTime など)
    const result = await tp.recordEvent({ type: 'keyDown', data: { key: 'a', flightTime: undefined } as never });

    expect(result.recorded).toBe(true);
    const proof = JSON.parse(JSON.stringify(await tp.exportProofV2(''))) as ExportedProofV2;
    const keyDown = proof.proof.events.find((event) => event.type === 'keyDown')!;
    expect(keyDown.data).toEqual({ key: 'a' });
    expect(keyDown.hash).toBe(computeEventHashV2({ ...keyDown }));
  });
});
