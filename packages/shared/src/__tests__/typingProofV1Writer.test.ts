/**
 * TypingProof の typing-proof@1 モード (書き手。#914、system-spec §4.11)。
 *
 * 書き出した proof を段階 A の純関数 (`computeRootV1`・`computeEventHashV1`・`verifyPoswV1`・
 * `computeFinalHashV1`) で再計算して一致することを、anchor の種類 (none / session / exam) ごとに縛る。
 * 書き手と式が別々に動いていない (書き手が式を再実装していない) ことの確認で、検証器の全体は後半 (#914 ②)。
 * legacy の出力が変わらないことは既存テストと凍結 proof (frozenProofs / specFrozenProofs) が縛る。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { buildExamPackageV1, examPackageCoreOfV1, type ExamPackageFileV1 } from '../exam/examPackageV1.js';
import { EXAM_BUNDLE_SCHEMA, computeBundleProblemHash } from '../exam/examBundle.js';
import { handleWorkerRequest } from '../poswWorker.js';
import {
  canonicalizeV1,
  computeCheckpointLinkHashV1,
  computeContentHashV1,
  computeEventHashV1,
  computeExamPackageHashV1,
  computeFinalHashV1,
  computeFingerprintHashV1,
  computeRootV1,
  createSessionTokenV1,
  createSignedCheckpointV1,
  verifyPoswV1,
  type ProofModeV1,
  type RootAnchorV1,
  type SessionTokenPayloadV1,
  type SignedCheckpointPayloadV1,
} from '../specs/typingProofV1/index.js';
import { TypingProof } from '../typingProof/TypingProof.js';
import type { ExportedProofV1, FingerprintComponents, TypingProofV1AnchorSource } from '../types.js';

const FP = 'f'.repeat(64);
const COMPONENTS = { lang: 'ja-JP' } as unknown as FingerprintComponents;
/** typing-proof@1 の書き手が components から導く fingerprintHash */
const FP_V1 = computeFingerprintHashV1(COMPONENTS);
const SERVER_NONCE = 'c'.repeat(64);
const START_TOKEN = 'ABCD2345';

/** `handleWorkerRequest` をそのまま呼ぶ Worker (本物の Worker と同じ手順を同じプロセスで動かす) */
class InProcessPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage(message: Parameters<typeof handleWorkerRequest>[0]): void {
    void handleWorkerRequest(message).then((data) => this.onmessage?.({ data } as MessageEvent));
  }
  terminate(): void {}
}

let signer: { keyId: string; privateKey: CryptoKey };
let sessionAnchor: Extract<TypingProofV1AnchorSource, { type: 'session' }>;
let examAnchor: Extract<TypingProofV1AnchorSource, { type: 'exam' }>;
let examFile: ExamPackageFileV1;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  signer = { keyId: 'test-key-1', privateKey: pair.privateKey };

  const tokenPayload: SessionTokenPayloadV1 = {
    kind: 'session-token',
    specVersion: 1,
    proofSpec: 'typing-proof@1',
    sessionId: 'session-1',
    serverNonce: SERVER_NONCE,
    fingerprintHash: FP_V1,
    issuedAt: '2026-12-01T00:00:00.000Z',
    turnstileVerified: true,
    hostname: null,
    action: null,
    poswIterations: 1000,
  };
  sessionAnchor = {
    type: 'session',
    serverNonce: SERVER_NONCE,
    sessionStartToken: await createSessionTokenV1(tokenPayload, signer),
  };

  const problem = { problemId: 'p1', statement: '# Problem 1' };
  examFile = await buildExamPackageV1(
    {
      examId: 'exam-1',
      problemId: 'bundle',
      variant: null,
      kdf: { salt: '00112233445566778899aabbccddeeff', params: { memKiB: 256, iterations: 1, parallelism: 1 } },
      releaseTime: '2026-12-01T00:00:00.000Z',
      deadline: '2026-12-01T02:00:00.000Z',
      allowed: { languages: ['c'] },
    },
    { schema: EXAM_BUNDLE_SCHEMA, problems: [problem] },
    START_TOKEN,
    signer
  );
  examAnchor = {
    type: 'exam',
    packageHash: computeExamPackageHashV1(examPackageCoreOfV1(examFile)),
    examId: 'exam-1',
    problemId: 'p1',
    variant: null,
    startToken: START_TOKEN,
    problemContentHash: await computeBundleProblemHash(problem),
  };
});

async function createV1(
  mode: ProofModeV1,
  anchor: TypingProofV1AnchorSource,
  worker: Worker = new InProcessPoswWorker() as unknown as Worker
): Promise<TypingProof> {
  const tp = new TypingProof();
  await tp.initializeV1({
    mode,
    fingerprintComponents: COMPONENTS,
    anchor,
    externalWorker: worker,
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
      range: { startLineNumber: 1, startColumn: offset + 1, endLineNumber: 1, endColumn: offset + 1 },
    });
  }
}

/** proof の申告値から root の anchor を組む (検証器が root を再計算するときと同じ材料) */
function rootAnchorFromProof(proof: ExportedProofV1): RootAnchorV1 {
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
function asWritten(proof: ExportedProofV1): ExportedProofV1 {
  return JSON.parse(JSON.stringify(proof)) as ExportedProofV1;
}

const ANCHOR_CASES = [
  { name: 'casual (no anchor)', mode: 'casual' as const, anchor: () => ({ type: 'none' }) as const },
  { name: 'class (session anchor)', mode: 'class' as const, anchor: () => sessionAnchor },
  { name: 'exam (exam-package@1 anchor)', mode: 'exam' as const, anchor: () => examAnchor },
];

describe.each(ANCHOR_CASES)('typing-proof@1 writer: $name', ({ mode, anchor }) => {
  let proof: ExportedProofV1;

  beforeAll(async () => {
    const tp = await createV1(mode, anchor());
    await typeSample(tp);
    proof = asWritten(await tp.exportProofV1('ab'));
  });

  it('roots event #0 at computeRootV1 of the declared mode, fingerprint, nonce and anchor', () => {
    const root = computeRootV1({
      mode: proof.mode,
      fingerprintHash: proof.typingProofData.fingerprintHash,
      nonce: proof.typingProofData.nonce,
      anchor: rootAnchorFromProof(proof),
    });
    expect(proof.proof.events[0]?.previousHash).toBe(root);
    expect(proof.typingProofData.initialEventChainHash).toBe(root);
  });

  it('links every event to the previous hash and hashes it with computeEventHashV1', () => {
    let previous = proof.typingProofData.initialEventChainHash;
    for (const event of proof.proof.events) {
      expect(event.previousHash).toBe(previous);
      expect(event.hash).toBe(computeEventHashV1({ ...event }));
      previous = event.hash;
    }
    expect(proof.proof.finalHash).toBe(previous);
    expect(proof.typingProofData.finalEventChainHash).toBe(previous);
  });

  it('records a 1,000-iteration PoSW that verifyPoswV1 recomputes for every event', () => {
    for (const event of proof.proof.events) {
      expect(event.posw.iterations).toBe(1000);
      expect(verifyPoswV1({ ...event })).toBe(true);
    }
  });

  it('sets typingProofHash to computeFinalHashV1 of typingProofData and binds the content', () => {
    expect(proof.typingProofHash).toBe(computeFinalHashV1(proof.typingProofData));
    expect(proof.typingProofData.finalContentHash).toBe(computeContentHashV1(proof.content));
  });

  it('declares the spec, mode and last language at the top level without legacy-only fields', () => {
    expect(proof).toMatchObject({ kind: 'typing-proof', specVersion: 1, mode, language: 'c', content: 'ab' });
    for (const key of ['version', 'rootAnchored', 'filename']) expect(proof).not.toHaveProperty(key);
    expect(proof.proof).not.toHaveProperty('signature');
  });
});

describe('typing-proof@1 writer: fingerprint', () => {
  it('derives fingerprintHash from the components as SHA-256 of C(components)', async () => {
    const tp = await createV1('casual', { type: 'none' });
    await typeSample(tp);
    const proof = asWritten(await tp.exportProofV1('ab'));
    expect([proof.typingProofData.fingerprintHash, proof.fingerprint.hash]).toEqual([
      computeFingerprintHashV1(proof.fingerprint.components),
      computeFingerprintHashV1(proof.fingerprint.components),
    ]);
  });

  it('hashes the components as written, dropping undefined members like JSON does', async () => {
    const tp = new TypingProof();
    const components = { lang: 'ja-JP', canvas: undefined } as unknown as FingerprintComponents;
    await tp.initializeV1({ mode: 'casual', fingerprintComponents: components, anchor: { type: 'none' } });
    await typeSample(tp);
    const proof = await tp.exportProofV1('ab');
    expect(proof.typingProofData.fingerprintHash).toBe(FP_V1);
  });

  it('refuses to restore a typing-proof@1 state whose saved fingerprintHash is not derived from the saved components', async () => {
    const tp = await createV1('casual', { type: 'none' });
    const state = { ...tp.serializeState(), fingerprint: { hash: FP, components: COMPONENTS } };
    await expect(
      TypingProof.fromSerializedState(state, FP_V1, COMPONENTS, new InProcessPoswWorker() as unknown as Worker)
    ).rejects.toThrow(/computeFingerprintHashV1/);
  });

  it('refuses to restore a typing-proof@1 state saved without a fingerprint when the passed hash is not derived from the passed components', async () => {
    const tp = await createV1('casual', { type: 'none' });
    const { fingerprint: _saved, ...withoutFingerprint } = tp.serializeState();
    await expect(
      TypingProof.fromSerializedState(
        withoutFingerprint,
        FP,
        COMPONENTS,
        new InProcessPoswWorker() as unknown as Worker
      )
    ).rejects.toThrow(/computeFingerprintHashV1/);
  });

  it('restores a typing-proof@1 state with its saved fingerprint, so a changed restore-time fingerprint keeps the root', async () => {
    const tp = await createV1('casual', { type: 'none' });
    await typeSample(tp);
    const changed = { lang: 'en-US' } as unknown as FingerprintComponents;
    const restored = await TypingProof.fromSerializedState(
      JSON.parse(JSON.stringify(tp.serializeState())),
      computeFingerprintHashV1(changed),
      changed,
      new InProcessPoswWorker() as unknown as Worker
    );
    const proof = await restored.exportProofV1('ab');
    const root = computeRootV1({
      mode: 'casual',
      fingerprintHash: proof.typingProofData.fingerprintHash,
      nonce: proof.typingProofData.nonce,
      anchor: rootAnchorFromProof(proof),
    });
    expect([proof.fingerprint.hash, proof.proof.events[0]?.previousHash]).toEqual([FP_V1, root]);
  });
});

describe('typing-proof@1 writer: anchors in the proof', () => {
  it('carries the session token envelope only for the session anchor', async () => {
    const tp = await createV1('class', sessionAnchor);
    await typeSample(tp);
    const proof = await tp.exportProofV1('ab');
    expect(proof.sessionStartToken).toEqual(sessionAnchor.sessionStartToken);
    expect(proof).not.toHaveProperty('exam');
  });

  it('carries the exam-package@1 block without legacy rootBinding / examProofVersion', async () => {
    const tp = await createV1('exam', examAnchor);
    await typeSample(tp);
    const proof = await tp.exportProofV1('ab');
    expect(proof.exam).toEqual({
      packageSpec: 'exam-package@1',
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
    await expect(createV1('exam', { type: 'none' })).rejects.toThrow(/mode-anchor-mismatch/);
  });

  it('refuses a session anchor whose serverNonce differs from the token payload', async () => {
    await expect(createV1('class', { ...sessionAnchor, serverNonce: 'd'.repeat(64) })).rejects.toThrow(/serverNonce/);
  });

  it('refuses to initialize typing-proof@1 on an already initialized instance', async () => {
    const tp = new TypingProof();
    await tp.initialize(FP, COMPONENTS);
    await expect(
      tp.initializeV1({
        mode: 'casual',
        fingerprintComponents: COMPONENTS,
        anchor: { type: 'none' },
      })
    ).rejects.toThrow(/already initialized/);
  });
});

describe('typing-proof@1 writer: languageSet', () => {
  it('rejects a language outside LANGUAGE_PATTERN_V1', async () => {
    const tp = await createV1('casual', { type: 'none' });
    await expect(tp.recordLanguageSet('Python')).rejects.toThrow(/Invalid language/);
  });

  it('rejects a content event recorded before any languageSet', async () => {
    const tp = await createV1('casual', { type: 'none' });
    await expect(tp.recordEvent({ type: 'contentChange', inputType: 'insertText', data: 'a' })).rejects.toThrow(
      /languageSet before/
    );
    expect(tp.events).toHaveLength(0);
  });

  it('accepts a content event while the first languageSet is still being recorded', async () => {
    const tp = await createV1('casual', { type: 'none' });
    const pendingLanguage = tp.recordLanguageSet('c');
    const content = tp.recordEvent({ type: 'contentChange', inputType: 'insertText', data: 'a', rangeOffset: 0 });
    await pendingLanguage;
    expect((await content).recorded).toBe(true);
  });

  it('allows non-content events before the first languageSet', async () => {
    const tp = await createV1('casual', { type: 'none' });
    const result = await tp.recordEvent({ type: 'focusChange', data: { focused: true } });
    expect(result.recorded).toBe(true);
  });

  it('rejects a languageSet recorded through recordEvent with extra data', async () => {
    const tp = await createV1('casual', { type: 'none' });
    const malformed = { type: 'languageSet', data: { language: 'c', extra: 1 } } as unknown as Parameters<
      TypingProof['recordEvent']
    >[0];
    await expect(tp.recordEvent(malformed)).rejects.toThrow(/languageSet must carry only/);
  });

  it('records languageSet with null inputType and range and data {language}', async () => {
    const tp = await createV1('casual', { type: 'none' });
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
    const tp = await createV1('casual', { type: 'none' });
    await typeSample(tp);
    await tp.recordLanguageSet('python');
    const proof = await tp.exportProofV1('ab');
    expect(proof.language).toBe('python');
  });

  it('refuses to export a proof without any languageSet', async () => {
    const tp = await createV1('casual', { type: 'none' });
    await tp.recordEvent({ type: 'focusChange', data: { focused: true } });
    await expect(tp.exportProofV1('')).rejects.toThrow(/at least one languageSet/);
  });

  it('refuses recordLanguageSet on a legacy proof', async () => {
    const tp = new TypingProof();
    await tp.initialize(FP, COMPONENTS);
    await expect(tp.recordLanguageSet('c')).rejects.toThrow(/only available for typing-proof@1/);
  });

  it('refuses a languageSet event on a legacy proof', async () => {
    const tp = new TypingProof();
    await tp.initialize(FP, COMPONENTS);
    const languageSet = { type: 'languageSet', data: { language: 'c' } } as const;
    await expect(tp.recordEvent(languageSet)).rejects.toThrow(/not part of legacy 1.2.0/);
  });
});

describe('typing-proof@1 writer: spec separation', () => {
  it('refuses the legacy exportProof on a typing-proof@1 proof', async () => {
    const tp = await createV1('casual', { type: 'none' });
    await expect(tp.exportProof('')).rejects.toThrow(/only available for legacy/);
  });

  it('refuses exportProofV1 on a legacy proof', async () => {
    const tp = new TypingProof();
    await tp.initialize(FP, COMPONENTS);
    await expect(tp.exportProofV1('')).rejects.toThrow(/only available for typing-proof@1/);
  });

  it('reports the spec iteration count from getPoSWIterations', async () => {
    const tp = await createV1('casual', { type: 'none' });
    expect(tp.getPoSWIterations()).toBe(1000);
  });

  it('records valid PoSW through the main-thread fallback when the worker ignores the seed kind', async () => {
    // setup.ts の MockWorker は種別を解さず偽の hash を返す
    const tp = new TypingProof();
    await tp.initializeV1({
      mode: 'casual',
      fingerprintComponents: COMPONENTS,
      anchor: { type: 'none' },
    });
    await tp.recordLanguageSet('c');
    expect(verifyPoswV1({ ...tp.events[0]! })).toBe(true);
  });
});

describe('typing-proof@1 writer: checkpoints', () => {
  it('hashes the unsigned checkpoint content as SHA-256 of C(data ?? null)', async () => {
    const tp = await createV1('casual', { type: 'none' });
    await typeSample(tp);
    await tp.recordEvent({ type: 'keyUp', data: null });
    const proof = await tp.exportProofV1('ab');
    const last = proof.checkpoints?.at(-1);
    expect(last?.eventIndex).toBe(proof.proof.events.length - 1);
    expect(last?.contentHash).toBe(computeContentHashV1(canonicalizeV1(null)));
  });

  it('attaches a signed-checkpoint@1 envelope and exports it on the checkpoint', async () => {
    const tp = await createV1('class', sessionAnchor);
    await typeSample(tp);
    const lastIndex = tp.events.length - 1;
    const exported = await tp.exportProofV1('ab');
    const checkpoint = exported.checkpoints!.find((cp) => cp.eventIndex === lastIndex)!;
    const payload: SignedCheckpointPayloadV1 = {
      kind: 'signed-checkpoint',
      specVersion: 1,
      proofSpec: 'typing-proof@1',
      sessionId: 'session-1',
      tabId: 'tab-1',
      checkpointIndex: 0,
      eventIndex: lastIndex,
      initialEventChainHash: exported.typingProofData.initialEventChainHash,
      chainHash: checkpoint.hash,
      contentHash: checkpoint.contentHash,
      previousSignedCheckpointHash: null,
      totalEventsSincePrevious: lastIndex + 1,
      poswIterations: 1000,
      clientTimestamp: '2026-12-01T00:01:00.000Z',
      serverTimestamp: '2026-12-01T00:01:00.100Z',
      firstSeenAt: '2026-12-01T00:01:00.100Z',
    };
    const envelope = await createSignedCheckpointV1(payload, signer);
    expect(tp.attachSignedCheckpointV1(lastIndex, envelope)).toBe(true);
    const proof = await tp.exportProofV1('ab');
    const signed = proof.checkpoints!.find((cp) => cp.eventIndex === lastIndex)!.signature!;
    expect(computeCheckpointLinkHashV1(signed.payload)).toBe(computeCheckpointLinkHashV1(payload));
  });

  it('refuses a legacy signed checkpoint on a typing-proof@1 proof', async () => {
    const tp = await createV1('casual', { type: 'none' });
    const legacyEnvelope = { payload: { version: 1 }, signature: '', keyId: 'k', algorithm: 'ECDSA-P256' };
    expect(() => tp.attachSignedCheckpoint(0, legacyEnvelope as never)).toThrow(/only available for legacy/);
  });
});

describe('typing-proof@1 writer: reset and persistence', () => {
  it('reset re-roots the chain with the same mode and anchor and a fresh nonce', async () => {
    const tp = await createV1('exam', examAnchor);
    const nonceBefore = tp.initialHashNonce;
    await tp.reset();
    await typeSample(tp);
    const proof = await tp.exportProofV1('ab');
    expect(proof.typingProofData.nonce).not.toBe(nonceBefore);
    const root = computeRootV1({
      mode: 'exam',
      fingerprintHash: FP_V1,
      nonce: proof.typingProofData.nonce,
      anchor: rootAnchorFromProof(proof),
    });
    expect(proof.proof.events[0]?.previousHash).toBe(root);
  });

  it('serializes the spec, mode and anchor so a restored proof continues the same chain', async () => {
    const tp = await createV1('class', sessionAnchor);
    await typeSample(tp);
    const lastHashBeforeReload = tp.events.at(-1)!.hash;
    // 保存はリロード越しに JSON を通る (serializeState は events の配列をそのまま返す)
    const restored = await TypingProof.fromSerializedState(
      JSON.parse(JSON.stringify(tp.serializeState())),
      FP_V1,
      COMPONENTS,
      new InProcessPoswWorker() as unknown as Worker
    );
    await restored.recordEvent({ type: 'contentChange', inputType: 'insertText', data: 'c', rangeOffset: 2 });
    const proof = await restored.exportProofV1('abc');
    expect(restored.spec).toBe('typing-proof@1');
    expect(proof.sessionStartToken).toEqual(sessionAnchor.sessionStartToken);
    const last = proof.proof.events.at(-1)!;
    expect(last.previousHash).toBe(lastHashBeforeReload);
    expect(last.hash).toBe(computeEventHashV1({ ...last }));
  });

  it('carries the spec in the lightweight state', async () => {
    const tp = await createV1('casual', { type: 'none' });
    expect(tp.serializeLightweightState()).toMatchObject({
      spec: 'typing-proof@1',
      typingProofV1: { mode: 'casual', anchor: { type: 'none' } },
    });
  });

  it('keeps the legacy serialized state free of spec fields', async () => {
    const tp = new TypingProof();
    await tp.initialize(FP, COMPONENTS);
    const state = tp.serializeState();
    expect(state).not.toHaveProperty('spec');
    expect(state).not.toHaveProperty('typingProofV1');
  });

  it('refuses to restore a typing-proof@1 state into an initialized legacy proof', async () => {
    const v1 = await createV1('casual', { type: 'none' });
    const legacy = new TypingProof();
    await legacy.initialize(FP, COMPONENTS);
    expect(() => legacy.restoreState(v1.serializeState())).toThrow(/Cannot restore a typing-proof@1 state/);
  });

  it('refuses a legacy state that carries a typing-proof@1 context', () => {
    const tp = new TypingProof();
    const state = {
      events: [],
      currentHash: null,
      startTime: 0,
      typingProofV1: { mode: 'casual', anchor: { type: 'none' } },
    };
    expect(() => tp.restoreState(state as never)).toThrow(/legacy state must not carry/);
  });

  it('refuses a typing-proof@1 state with an event of another PoSW iteration count', async () => {
    const tp = await createV1('casual', { type: 'none' });
    await tp.recordLanguageSet('c');
    const state = tp.serializeState();
    const events = state.events.map((event) => ({ ...event, posw: { ...event.posw, iterations: 10000 } }));
    expect(() => new TypingProof().restoreState({ ...state, events })).toThrow(/non typing-proof@1 event/);
  });
});

describe('typing-proof@1 writer: event data with unset fields (#935)', () => {
  it('records an event whose data has undefined fields, hashing the data as it is written (without them)', async () => {
    const tp = await createV1('casual', { type: 'none' });
    await tp.recordLanguageSet('c');
    // editor の記録元は未設定の項目を `undefined` で持つ (打鍵の flightTime など)
    const result = await tp.recordEvent({ type: 'keyDown', data: { key: 'a', flightTime: undefined } as never });

    expect(result.recorded).toBe(true);
    const proof = JSON.parse(JSON.stringify(await tp.exportProofV1(''))) as ExportedProofV1;
    const keyDown = proof.proof.events.find((event) => event.type === 'keyDown')!;
    expect(keyDown.data).toEqual({ key: 'a' });
    expect(keyDown.hash).toBe(computeEventHashV1({ ...keyDown }));
    expect(verifyPoswV1({ ...keyDown })).toBe(true);
  });
});
