/**
 * TypingProof の typing-proof@2 モード (書き手。#1175、system-spec §4.12)。
 *
 * 書き出した proof を段階 A の純関数 (`computeRootV2`・`computeEventHashV2`・`computeFinalHashV2`) で再計算して一致する
 * ことを、anchor の種類 (none / session / exam) ごとに縛る。式そのものの検査は固定ベクタ (`specV2Vectors.test.ts`)。
 * `edit` と最初のチェックポイントは、@2 だけの振る舞いが legacy と typing-proof@1 の記録へ漏れないことも一緒に見る
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleWorkerRequest } from '../poswWorker.js';
import {
  canonicalizeV1,
  computeContentHashV1,
  computeFingerprintHashV1,
  createSessionTokenV1,
  createSignedCheckpointV1,
  type ProofModeV1,
} from '../specs/typingProofV1/index.js';
import {
  computeCheckpointLinkHashV2,
  computeEventHashV2,
  computeFinalHashV2,
  computeRootV2,
  createSessionTokenV2,
  createSignedCheckpointV2,
  type EditV2,
  type RootAnchorV2,
  type SignedCheckpointPayloadV2,
} from '../specs/typingProofV2/index.js';
import { TypingProof } from '../typingProof/TypingProof.js';
import type {
  ExportedProofV2,
  FingerprintComponents,
  RecordEventInput,
  SerializedProofState,
  TypingProofV2AnchorSource,
} from '../types.js';

const FP = 'f'.repeat(64);
const COMPONENTS = { lang: 'ja-JP' } as unknown as FingerprintComponents;
const FP_TAGGED = computeFingerprintHashV1(COMPONENTS);
const SERVER_NONCE = 'c'.repeat(64);
const NONE = { type: 'none' } as const;
const EXAM: TypingProofV2AnchorSource = {
  type: 'exam',
  packageHash: 'a'.repeat(64),
  examId: 'exam-1',
  problemId: 'p1',
  variant: null,
  startToken: 'ABCD2345',
  problemContentHash: 'b'.repeat(64),
};

/** `handleWorkerRequest` をそのまま呼ぶ Worker (PoSW を持つ仕様の記録に使う) */
class InProcessPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage(message: Parameters<typeof handleWorkerRequest>[0]): void {
    void handleWorkerRequest(message).then((data) => this.onmessage?.({ data } as MessageEvent));
  }
  terminate(): void {}
}
const inProcessWorker = (): Worker => new InProcessPoswWorker() as unknown as Worker;

/** 反復せず、形だけ合う結果を返す Worker (PoSW の値を見ない、件数の多いテスト用) */
class InstantPoswWorker extends InProcessPoswWorker {
  override postMessage(message: Parameters<typeof handleWorkerRequest>[0]): void {
    const data = { nonce: '0'.repeat(32), ...message, intermediateHash: '0'.repeat(64), computeTimeMs: 0 };
    queueMicrotask(() => this.onmessage?.({ data } as MessageEvent));
  }
}
const instantWorker = (): Worker => new InstantPoswWorker() as unknown as Worker;

const SESSION_TOKEN_FIELDS = {
  kind: 'session-token',
  sessionId: 'session-1',
  serverNonce: SERVER_NONCE,
  fingerprintHash: FP_TAGGED,
  issuedAt: '2026-12-20T00:00:00.000Z',
  turnstileVerified: true,
  hostname: null,
  action: null,
} as const;

let signer: { keyId: string; privateKey: CryptoKey };
let session: Extract<TypingProofV2AnchorSource, { type: 'session' }>;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  signer = { keyId: 'test-key-1', privateKey: pair.privateKey };
  session = {
    type: 'session',
    serverNonce: SERVER_NONCE,
    sessionStartToken: await createSessionTokenV2(
      { ...SESSION_TOKEN_FIELDS, specVersion: 2, proofSpec: 'typing-proof@2' },
      signer
    ),
  };
});

async function createV2(mode: ProofModeV1 = 'casual', anchor: TypingProofV2AnchorSource = NONE): Promise<TypingProof> {
  const tp = new TypingProof();
  await tp.initializeV2({ mode, fingerprintComponents: COMPONENTS, anchor });
  return tp;
}

async function createV1(externalWorker = inProcessWorker()): Promise<TypingProof> {
  const tp = new TypingProof();
  await tp.initializeV1({
    mode: 'casual',
    fingerprintComponents: COMPONENTS,
    anchor: NONE,
    externalWorker,
  });
  return tp;
}

async function createLegacy(externalWorker = inProcessWorker()): Promise<TypingProof> {
  const tp = new TypingProof();
  await tp.initialize(FP, COMPONENTS, externalWorker);
  return tp;
}

const unknownEdit = (group: number): EditV2 => ({ kind: 'unknown', group, replacementSource: null });

/** `offset` の位置へ 1 文字打つ入力 */
function typeChar(text: string, offset: number, edit?: EditV2): RecordEventInput {
  return {
    type: 'contentChange',
    inputType: 'insertText',
    data: text,
    rangeOffset: offset,
    rangeLength: 0,
    range: { startLineNumber: 1, startColumn: offset + 1, endLineNumber: 1, endColumn: offset + 1 },
    ...(edit ? { edit } : {}),
  };
}

/** 言語を決めて 2 文字打つ (`ab`) */
async function typeSample(tp: TypingProof): Promise<void> {
  await tp.recordLanguageSet('c');
  await tp.recordEvent({ type: 'keyDown', data: null });
  await tp.recordEvent(typeChar('a', 0, unknownEdit(tp.nextEditGroup())));
  await tp.recordEvent(typeChar('b', 1, unknownEdit(tp.nextEditGroup())));
}

/** JSON を通した写し (ファイルや IndexedDB に書いて読み直した値) */
function throughJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** 状態を保存して読み直し、新しいインスタンスに復元する */
function reload(tp: TypingProof): Promise<TypingProof> {
  return TypingProof.fromSerializedState(throughJson(tp.serializeState()), FP_TAGGED, COMPONENTS);
}

/** proof の申告値から root の anchor を組む (検証器が root を再計算するときと同じ材料) */
function rootAnchorFromProof(proof: ExportedProofV2): RootAnchorV2 {
  if (proof.exam) {
    const { packageSpec, packageHash, startToken, problemId, problemContentHash } = proof.exam;
    return { type: 'exam', packageSpec, packageHash, startToken, problemId, problemContentHash };
  }
  if (proof.sessionStartToken) return { type: 'session', serverNonce: proof.sessionStartToken.payload.serverNonce };
  return { type: 'none' };
}

// Worker を作る経路は、渡されなければ `new Worker()` に落ちる。@2 では一度も作らないことを見張る
const workerConstructor = vi.fn();
beforeEach(() => {
  workerConstructor.mockClear();
  vi.stubGlobal(
    'Worker',
    class extends InProcessPoswWorker {
      constructor(...args: unknown[]) {
        super();
        workerConstructor(...args);
      }
    }
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each([
  { name: 'casual (no anchor)', mode: 'casual' as const, anchor: () => NONE },
  { name: 'class (session-token@2 anchor)', mode: 'class' as const, anchor: () => session },
  { name: 'exam (exam-package@2 anchor)', mode: 'exam' as const, anchor: () => EXAM },
])('typing-proof@2 writer: $name', ({ mode, anchor }) => {
  let proof: ExportedProofV2;

  beforeAll(async () => {
    const tp = await createV2(mode, anchor());
    await typeSample(tp);
    proof = throughJson(await tp.exportProofV2('ab'));
  });

  it('roots event #0 at computeRootV2 of the declared mode, fingerprint, nonce and anchor', () => {
    const root = computeRootV2({
      mode: proof.mode,
      fingerprintHash: proof.typingProofData.fingerprintHash,
      nonce: proof.typingProofData.nonce,
      anchor: rootAnchorFromProof(proof),
    });
    expect(proof.proof.events[0]?.previousHash).toBe(root);
    expect(proof.typingProofData.initialEventChainHash).toBe(root);
  });

  it('links every event to the previous hash and hashes it with computeEventHashV2', () => {
    let previous = proof.typingProofData.initialEventChainHash;
    for (const event of proof.proof.events) {
      expect(event.previousHash).toBe(previous);
      expect(event.hash).toBe(computeEventHashV2({ ...event }));
      previous = event.hash;
    }
    expect(proof.proof.finalHash).toBe(previous);
    expect(proof.typingProofData.finalEventChainHash).toBe(previous);
  });

  it('sets typingProofHash to computeFinalHashV2 of typingProofData and binds the content', () => {
    expect(proof.typingProofHash).toBe(computeFinalHashV2(proof.typingProofData));
    expect(proof.typingProofData.finalContentHash).toBe(computeContentHashV1('ab'));
  });

  it('declares typing-proof@2 and the last language at the top level', () => {
    expect(proof).toMatchObject({ kind: 'typing-proof', specVersion: 2, mode, language: 'c', content: 'ab' });
  });
});

describe('typing-proof@2 writer: no PoSW', () => {
  it('writes events without a posw key, in the stored state and in the exported proof', async () => {
    const tp = await createV2();
    await typeSample(tp);
    const proof = await tp.exportProofV2('ab');
    for (const event of [...tp.events, ...proof.proof.events]) expect(Object.keys(event)).not.toContain('posw');
  });

  it('never starts a PoSW worker while initializing, recording, exporting or restoring', async () => {
    const tp = await createV2();
    await typeSample(tp);
    await tp.exportProofV2('ab');
    const restored = await reload(tp);
    await restored.recordEvent(typeChar('c', 2, unknownEdit(restored.nextEditGroup())));
    expect(workerConstructor).not.toHaveBeenCalled();
  });

  it('reports no iteration count', async () => {
    expect((await createV2()).getPoSWIterations()).toBeNull();
  });
});

describe('edit (the cause of a content change)', () => {
  it('rejects a typing-proof@2 contentChange without edit and records nothing', async () => {
    const tp = await createV2();
    await tp.recordLanguageSet('c');
    await expect(tp.recordEvent(typeChar('a', 0))).rejects.toThrow(/edit/);
    expect(tp.events.map((event) => event.type)).toEqual(['languageSet']);
    expect(tp.getPendingEvents()).toEqual([]);
  });

  it('rejects an edit on a typing-proof@2 event that is not a contentChange', async () => {
    const tp = await createV2();
    await expect(tp.recordEvent({ type: 'keyDown', data: null, edit: unknownEdit(0) })).rejects.toThrow(/edit/);
  });

  it('keeps the recorded edit in the stored event and in the exported proof, and null on other events', async () => {
    const tp = await createV2();
    await typeSample(tp);
    const proof = await tp.exportProofV2('ab');
    const expected = [null, null, unknownEdit(0), unknownEdit(1)];
    expect(tp.events.map((event) => event.edit)).toEqual(expected);
    expect(proof.proof.events.map((event) => event.edit)).toEqual(expected);
  });

  it.each([
    { name: 'legacy', create: createLegacy, exported: async (tp: TypingProof) => tp.exportProof('a') },
    { name: 'typing-proof@1', create: createV1, exported: async (tp: TypingProof) => tp.exportProofV1('a') },
  ])(
    'drops edit at the entry of a $name recording, so nothing pending, stored or exported has the key',
    async ({ create, exported }) => {
      const tp = await create();
      if (tp.spec !== 'legacy') await tp.recordLanguageSet('c');
      const pending: SerializedProofState['pendingEvents'] = [];
      tp.setOnPendingEventChange((events) => pending.push(...events));
      await tp.recordEvent(typeChar('a', 0, unknownEdit(0)));
      const proof = await exported(tp);
      expect(tp.events.at(-1)?.data).toBe('a');
      expect(JSON.stringify([pending, tp.serializeState(), proof])).not.toContain('"edit"');
    }
  );
});

describe('nextEditGroup', () => {
  it('returns the next number on every call, starting from 0', async () => {
    const tp = await createV2();
    expect([tp.nextEditGroup(), tp.nextEditGroup(), tp.nextEditGroup()]).toEqual([0, 1, 2]);
  });

  it('continues after the largest group of the restored events', async () => {
    const tp = await createV2();
    await typeSample(tp); // groups 0, 1
    await tp.recordEvent({ type: 'keyDown', data: null });
    expect((await reload(tp)).nextEditGroup()).toBe(2);
  });

  it('continues after the largest group of the events that were still pending when the state was saved', async () => {
    const tp = await createV2();
    await tp.recordLanguageSet('c');
    const recording = tp.recordEvent(typeChar('a', 0, unknownEdit(7)));
    const state = throughJson(tp.serializeState());
    await recording;
    expect(state.events).toHaveLength(1);
    const restored = await TypingProof.fromSerializedState(state, FP_TAGGED, COMPONENTS);
    expect(restored.nextEditGroup()).toBe(8);
  });
});

describe('the automatic checkpoints', () => {
  /** `count` 件のイベントを記録し、チェックポイントが作られたイベントの index を返す */
  async function checkpointedIndexes(tp: TypingProof, count: number): Promise<number[]> {
    const indexes: number[] = [];
    tp.setOnCheckpointCreated((checkpoint) => {
      indexes.push(checkpoint.eventIndex);
    });
    for (let i = 0; i < count; i++) await tp.recordEvent({ type: 'keyDown', data: null });
    return indexes;
  }

  beforeEach(() => {
    // 経過時間の契機は、時計を進めたときだけ効く。時計を止めても記録は microtask で進む
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('come at the first event of a typing-proof@2 recording, and not again for the next 199 events', async () => {
    expect(await checkpointedIndexes(await createV2(), 200)).toEqual([0]);
  });

  it('come 200 events after the last one in a typing-proof@2 recording', async () => {
    expect(await checkpointedIndexes(await createV2(), 201)).toEqual([0, 200]);
  });

  it.each([
    { elapsed: 19_999, expected: [] },
    { elapsed: 20_000, expected: [1] },
  ])(
    'come at $expected in typing-proof@2 when $elapsed ms passed since the last one',
    async ({ elapsed, expected }) => {
      const tp = await createV2();
      await tp.recordEvent({ type: 'keyDown', data: null });
      vi.advanceTimersByTime(elapsed);
      expect(await checkpointedIndexes(tp, 1)).toEqual(expected);
    }
  );

  it('keep the 200 events of typing-proof@2 after a restore, without repeating the first one', async () => {
    const tp = await createV2();
    await tp.recordEvent({ type: 'keyDown', data: null });
    expect(await checkpointedIndexes(await reload(tp), 200)).toEqual([200]);
  });

  it.each([
    { elapsed: 19_999, expected: [] },
    { elapsed: 20_000, expected: [1] },
  ])('come at $expected in a restored typing-proof@2 recording after $elapsed ms', async ({ elapsed, expected }) => {
    const tp = await createV2();
    await tp.recordEvent({ type: 'keyDown', data: null });
    const restored = await reload(tp);
    vi.advanceTimersByTime(elapsed);
    expect(await checkpointedIndexes(restored, 1)).toEqual(expected);
  });

  it.each([
    { name: 'legacy', create: createLegacy, fingerprint: FP },
    { name: 'typing-proof@1', create: createV1, fingerprint: FP_TAGGED },
  ])('stay at every 100 events or 10 seconds in a $name recording, also after a restore', async (spec) => {
    const created = await spec.create(instantWorker());
    expect(await checkpointedIndexes(created, 200)).toEqual([99, 199]);
    const state = throughJson(created.serializeState());
    const restore = () => TypingProof.fromSerializedState(state, spec.fingerprint, COMPONENTS, instantWorker());
    // 復元は、時間の条件を復元した時刻から数え直す。時計を共有するので、自分の番になってから復元する
    for (const open of [async () => created, restore]) {
      const tp = await open();
      expect(await checkpointedIndexes(tp, 100)).toEqual([299]);
      vi.advanceTimersByTime(9_999);
      expect(await checkpointedIndexes(tp, 1)).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(await checkpointedIndexes(tp, 1)).toEqual([301]);
    }
  });
});

describe('typing-proof@2 writer: signed checkpoints', () => {
  it('attaches a signed-checkpoint@2 envelope and exports it on the checkpoint', async () => {
    const tp = await createV2('class', session);
    await typeSample(tp);
    const checkpoint = tp.checkpoints[0]!;
    const payload: SignedCheckpointPayloadV2 = {
      kind: 'signed-checkpoint',
      specVersion: 2,
      proofSpec: 'typing-proof@2',
      sessionId: 'session-1',
      tabId: 'tab-1',
      checkpointIndex: 0,
      eventIndex: 0,
      initialEventChainHash: tp.getInitialEventChainHash()!,
      chainHash: checkpoint.hash,
      contentHash: checkpoint.contentHash,
      previousSignedCheckpointHash: null,
      totalEventsSincePrevious: 1,
      clientTimestamp: '2026-12-20T00:01:00.000Z',
      serverTimestamp: '2026-12-20T00:01:00.100Z',
      firstSeenAt: '2026-12-20T00:01:00.100Z',
    };
    expect(tp.attachSignedCheckpointV2(0, await createSignedCheckpointV2(payload, signer))).toBe(true);
    const proof = await tp.exportProofV2('ab');
    expect(proof.checkpoints?.[0]?.signature?.payload).toEqual(payload);
    // 次の cp の連鎖 hash は、書き出した payload から計算できる
    expect(computeCheckpointLinkHashV2(proof.checkpoints![0]!.signature!.payload)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('hashes the unsigned checkpoint content as SHA-256 of C(data ?? null), like typing-proof@1', async () => {
    const tp = await createV2();
    await tp.recordEvent({ type: 'keyUp', data: null });
    expect(tp.checkpoints[0]?.contentHash).toBe(computeContentHashV1(canonicalizeV1(null)));
  });

  it('refuses a signed-checkpoint@1 envelope', async () => {
    const tp = await createV2('class', session);
    await tp.recordLanguageSet('c');
    const { hash, contentHash } = tp.checkpoints[0]!;
    const envelope = await createSignedCheckpointV1(
      {
        kind: 'signed-checkpoint',
        specVersion: 1,
        proofSpec: 'typing-proof@1',
        sessionId: 'session-1',
        tabId: 'tab-1',
        checkpointIndex: 0,
        eventIndex: 0,
        initialEventChainHash: tp.getInitialEventChainHash()!,
        chainHash: hash,
        contentHash,
        previousSignedCheckpointHash: null,
        totalEventsSincePrevious: 1,
        poswIterations: 1000,
        clientTimestamp: '2026-12-20T00:01:00.000Z',
        serverTimestamp: '2026-12-20T00:01:00.100Z',
        firstSeenAt: '2026-12-20T00:01:00.100Z',
      },
      signer
    );
    expect(() => tp.attachSignedCheckpointV2(0, envelope as never)).toThrow(/identity|spec/);
    expect(() => tp.attachSignedCheckpointV1(0, envelope)).toThrow(/only available for typing-proof@1/);
    expect(tp.checkpoints[0]?.signature).toBeUndefined();
  });
});

describe('typing-proof@2 writer: spec separation', () => {
  it('refuses a session-token@1 anchor', async () => {
    const token = await createSessionTokenV1(
      { ...SESSION_TOKEN_FIELDS, specVersion: 1, proofSpec: 'typing-proof@1', poswIterations: 1000 },
      signer
    );
    const anchor = { type: 'session', serverNonce: SERVER_NONCE, sessionStartToken: token } as never;
    await expect(createV2('class', anchor)).rejects.toThrow(/spec/);
  });

  it('exports only through exportProofV2, and exportProofV2 takes no other recording', async () => {
    const v2 = await createV2();
    const v1 = await createV1();
    await expect(v2.exportProof('')).rejects.toThrow(/only available for legacy/);
    await expect(v2.exportProofV1('')).rejects.toThrow(/only available for typing-proof@1/);
    await expect(v1.exportProofV2('')).rejects.toThrow(/only available for typing-proof@2/);
  });

  it('answers the typing-proof@2 context only on a typing-proof@2 recording', async () => {
    const v2 = await createV2('class', session);
    const v1 = await createV1();
    expect([v2.getTypingProofV2Context()?.anchor, v2.getTypingProofV1Context()]).toEqual([session, null]);
    expect([v1.getTypingProofV2Context(), v1.getTypingProofV1Context()?.mode]).toEqual([null, 'casual']);
  });

  it('rejects an event whose data does not have the shape typing-proof@2 fixes', async () => {
    const tp = await createV2();
    const probe = { webdriver: false, automationGlobals: [], editorAssist: null };
    await expect(tp.recordEvent({ type: 'environmentProbe', data: probe })).rejects.toThrow(/data/);
    const complete = { ...probe, trigger: 'start', status: 'ok' };
    expect((await tp.recordEvent({ type: 'environmentProbe', data: complete })).recorded).toBe(true);
  });

  it('rejects a content event before the first languageSet', async () => {
    const tp = await createV2();
    await expect(tp.recordEvent(typeChar('a', 0, unknownEdit(0)))).rejects.toThrow(
      /typing-proof@2 requires a languageSet/
    );
  });
});

describe('typing-proof@2 writer: persistence and reset', () => {
  it('continues the same typing-proof@2 chain and anchor after a reload', async () => {
    const tp = await createV2('class', session);
    await typeSample(tp);
    const lastHash = tp.events.at(-1)!.hash;
    const restored = await reload(tp);
    await restored.recordEvent(typeChar('c', 2, unknownEdit(restored.nextEditGroup())));
    const proof = await restored.exportProofV2('abc');
    const last = proof.proof.events.at(-1)!;
    expect(restored.spec).toBe('typing-proof@2');
    expect(proof.sessionStartToken).toEqual(session.sessionStartToken);
    expect([last.previousHash, last.hash, last.edit]).toEqual([
      lastHash,
      computeEventHashV2({ ...last }),
      unknownEdit(2),
    ]);
  });

  it('saves its spec and context under their own fields, in both the full and the lightweight state', async () => {
    const tp = await createV2();
    const expected = { spec: 'typing-proof@2', typingProofV2: { mode: 'casual', anchor: NONE } };
    for (const state of [tp.serializeState(), tp.serializeLightweightState()]) {
      expect(state).toMatchObject(expected);
      expect(state).not.toHaveProperty('typingProofV1');
    }
  });

  it.each([
    { name: 'a posw key', patch: { posw: null } },
    { name: 'a contentChange without edit', patch: { edit: undefined } },
    { name: 'an event type outside typing-proof@2', patch: { type: 'notAnEvent' } },
  ])('refuses a saved state with $name', async ({ patch }) => {
    const tp = await createV2();
    await typeSample(tp);
    const state = throughJson(tp.serializeState());
    Object.assign(state.events.at(-1)!, patch);
    expect(() => new TypingProof().restoreState(state)).toThrow(/non typing-proof@2 event/);
  });

  it('refuses a saved state that carries the context of another spec', async () => {
    const state = (await createV2()).serializeState();
    const v1Context = { mode: 'casual', anchor: NONE } as const;
    expect(() => new TypingProof().restoreState({ ...state, typingProofV1: v1Context })).toThrow(/another spec/);
  });

  it('refuses a saved state of an unknown spec', async () => {
    const state = { ...(await createV2()).serializeState(), spec: 'typing-proof@3' } as never;
    expect(() => new TypingProof().restoreState(state)).toThrow(/Unknown proof spec/);
  });

  it('reset re-roots the chain with the same mode and anchor and a fresh nonce', async () => {
    const tp = await createV2('exam', EXAM);
    const nonceBefore = tp.initialHashNonce;
    await tp.reset();
    await typeSample(tp);
    const proof = await tp.exportProofV2('ab');
    const { fingerprintHash, nonce } = proof.typingProofData;
    expect(nonce).not.toBe(nonceBefore);
    expect(proof.proof.events[0]?.previousHash).toBe(
      computeRootV2({ mode: 'exam', fingerprintHash, nonce, anchor: rootAnchorFromProof(proof) })
    );
  });
});
