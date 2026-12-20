/**
 * 仕様別の入口の中断 (#1060 受け入れ条件 1〜3・5)。
 *
 * - 中断は検証の結果ではない: どの検査の途中で中断しても `signal.reason` で reject し、「失敗」の結果にしない
 * - 中断した後は `onProgress` を呼ばない
 * - PoSW の再計算は同期なので、イベントループの別の task (Web Worker に届く message など) から呼んだ `abort()` が、最後の
 *   イベントより前に効くことを full と fast の両方で見る
 * - `signal` を渡さなければ譲らず、渡しても中断しなければ結果は同じ
 *
 * 凍結 proof は読むだけで作り直さない。登録済みの仕様 (legacy 1.2.0・typing-proof@1・typing-proof@2) をすべて通す。
 */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  TypingProof,
  computeHash,
  verifyProofBySpec,
  type FingerprintComponents,
  type ProofFile,
  type SpecVerificationContext,
  type StoredEvent,
} from '../index.js';
import { verifyLegacyTypingProof } from '../specs/legacyTypingProof.js';
import { computeEventHashV1 } from '../specs/typingProofV1/index.js';
import { verifyTypingProofV1 } from '../specs/typingProofV1Verifier.js';
import { verifyTypingProofV2 } from '../specs/typingProofV2Verifier.js';
import type { ExportedProofV1, ExportedProofV2 } from '../types.js';
import { AbortGate } from '../utils/abortGate.js';
import { deterministicStringify, iterateSha256HexSync } from '../utils/hashUtils.js';
import { pickHashedEventFields } from '../verification.js';
import {
  FULL_VERIFY_TIMEOUT_MS,
  frozenContext,
  loadFrozenFixture,
  loadFrozenProof,
} from './fixtures/frozenProofFixtures.js';
import { createV1TestKeys, insertAt, recordV1Proof, v1Context } from './fixtures/typingProofV1Fixtures.js';
import { V2Recorder } from './fixtures/typingProofV2Fixtures.js';

type Spec = 'legacy-typing-proof@1.2.0' | 'typing-proof@1' | 'typing-proof@2';
type Mode = 'full' | 'fast';

const SPECS: Spec[] = ['legacy-typing-proof@1.2.0', 'typing-proof@1', 'typing-proof@2'];
const MATRIX: Array<[Spec, Mode]> = SPECS.flatMap(
  (spec): Array<[Spec, Mode]> => [
    [spec, 'full'],
    [spec, 'fast'],
  ]
);

const REASON = new Error('cancelled by the caller');

/** 新形式の凍結 proof の置き場 (session の proof と、その署名の鍵) */
const FROZEN_DIRS = { 'typing-proof@1': 'typing-proof-1', 'typing-proof@2': 'typing-proof-2' } as const;

/** token と署名 cp 3 個を持つ凍結 proof (どの検査も走る)。typing-proof@2 は受領の記録も持つ */
function frozenProof(spec: Spec): ProofFile {
  return spec === 'legacy-typing-proof@1.2.0'
    ? loadFrozenProof('casual-anchored')
    : loadFrozenFixture<ProofFile>(`${FROZEN_DIRS[spec]}/session.proof.json`);
}

function contextFor(spec: Spec, overrides: Partial<SpecVerificationContext> = {}): SpecVerificationContext {
  const context = frozenContext(overrides);
  if (spec === 'legacy-typing-proof@1.2.0') return context;
  const checkpointKeys = [
    loadFrozenFixture<SpecVerificationContext['trust']['checkpointKeys'][number]>(
      `${FROZEN_DIRS[spec]}/checkpoint-key.json`
    ),
  ];
  return { ...context, trust: { ...context.trust, checkpointKeys } };
}

/**
 * 本物の PoSW を計算する Worker の代わり。setup.ts の MockWorker は legacy の要求に偽の PoSW を返すので、それで記録した
 * proof は full の最初のイベントで落ちる。
 */
class RealPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;

  postMessage({ requestId, iterations, previousHash, eventDataString }: Record<string, unknown>): void {
    const nonce = 'ab'.repeat(16);
    const seed = `${previousHash as string}${eventDataString as string}${nonce}`;
    const intermediateHash = iterateSha256HexSync(seed, iterations as number);
    const data = { type: 'posw-result', requestId, iterations, nonce, intermediateHash, computeTimeMs: 1 };
    queueMicrotask(() => this.onmessage?.({ data } as MessageEvent));
  }

  terminate(): void {}
}

/** reject の値。解決したら、その結果 (reason と一致しない) を返す */
const rejectionOf = (verification: Promise<unknown>): Promise<unknown> =>
  verification.then(
    (result) => ({ resolvedWith: result }),
    (error: unknown) => error
  );

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(MATRIX)('verifyProofBySpec aborted midway on a %s proof in %s mode', (spec, mode) => {
  it(
    'rejects with the signal reason itself',
    async () => {
      const controller = new AbortController();
      const onProgress = (current: number) => {
        if (current === 3) controller.abort(REASON);
      };
      const context = contextFor(spec, { mode, signal: controller.signal, onProgress });
      await expect(verifyProofBySpec(frozenProof(spec), context)).rejects.toBe(REASON);
    },
    FULL_VERIFY_TIMEOUT_MS
  );

  it(
    'reports no progress after the abort',
    async () => {
      const controller = new AbortController();
      const progress: number[] = [];
      const onProgress = (current: number) => {
        progress.push(current);
        if (current === 3) controller.abort(REASON);
      };
      await rejectionOf(
        verifyProofBySpec(frozenProof(spec), contextFor(spec, { mode, signal: controller.signal, onProgress }))
      );
      expect(progress).toEqual([1, 2, 3]);
    },
    FULL_VERIFY_TIMEOUT_MS
  );

  it(
    'reports no progress after an abort that arrives between two events',
    async () => {
      const controller = new AbortController();
      const progress: number[] = [];
      const onProgress = (current: number) => {
        progress.push(current);
        // 3 件目の後の確認は通り、4 件目の進捗を知らせる前に中断される
        if (current === 3) queueMicrotask(() => controller.abort(REASON));
      };
      const rejection = await rejectionOf(
        verifyProofBySpec(frozenProof(spec), contextFor(spec, { mode, signal: controller.signal, onProgress }))
      );
      expect({ rejection, progress }).toEqual({ rejection: REASON, progress: [1, 2, 3] });
    },
    FULL_VERIFY_TIMEOUT_MS
  );

  it(
    'returns the same result as without a signal when nobody aborts',
    async () => {
      const withSignal = await verifyProofBySpec(
        frozenProof(spec),
        contextFor(spec, { mode, signal: new AbortController().signal })
      );
      expect(withSignal).toStrictEqual(await verifyProofBySpec(frozenProof(spec), contextFor(spec, { mode })));
    },
    FULL_VERIFY_TIMEOUT_MS
  );

  it(
    'does not yield to the event loop when no signal is given',
    async () => {
      const immediates = vi.spyOn(globalThis, 'setImmediate');
      const channels = vi.spyOn(globalThis, 'MessageChannel');
      const result = await verifyProofBySpec(frozenProof(spec), contextFor(spec, { mode }));
      expect({
        integrity: result.integrity,
        yields: immediates.mock.calls.length + channels.mock.calls.length,
      }).toEqual({
        // typing-proof@2 は PoSW を持たないので、fast でも省く検査が無い
        integrity: mode === 'full' || spec === 'typing-proof@2' ? 'proven' : 'partial',
        yields: 0,
      });
    },
    FULL_VERIFY_TIMEOUT_MS
  );
});

describe.each(SPECS)('verifyProofBySpec with an abort before any check on a %s proof', (spec) => {
  it('rejects without reading the proof when the signal is already aborted', async () => {
    const read = vi.fn();
    const proof = new Proxy(frozenProof(spec), {
      get: (target, key, receiver) => {
        read(key);
        return Reflect.get(target, key, receiver);
      },
      has: (target, key) => {
        read(key);
        return Reflect.has(target, key);
      },
      getOwnPropertyDescriptor: (target, key) => {
        read(key);
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    const rejection = await rejectionOf(
      verifyProofBySpec(proof, contextFor(spec, { signal: AbortSignal.abort(REASON) }))
    );
    expect({ rejection, reads: read.mock.calls.length }).toEqual({ rejection: REASON, reads: 0 });
  });

  it('does not start the verifier when aborted while the trust snapshot is computed', async () => {
    const controller = new AbortController();
    const read = vi.fn();
    const proof = new Proxy(frozenProof(spec), {
      get: (target, key, receiver) => {
        read(key);
        return Reflect.get(target, key, receiver);
      },
    });
    const verification = rejectionOf(verifyProofBySpec(proof, contextFor(spec, { signal: controller.signal })));
    // ここまでに済んでいるのは識別 (同期) だけ
    const readsByIdentification = read.mock.calls.length;
    controller.abort(REASON);
    expect({ rejection: await verification, reads: read.mock.calls.length }).toEqual({
      rejection: REASON,
      reads: readsByIdentification,
    });
  });
});

describe('verifyProofBySpec abort on an input no verifier reads', () => {
  it('rejects instead of returning an unsupported result when aborted in the meantime', async () => {
    const controller = new AbortController();
    const verification = rejectionOf(
      verifyProofBySpec({ version: '2.0.0' }, frozenContext({ signal: controller.signal }))
    );
    controller.abort(REASON);
    expect(await verification).toBe(REASON);
  });
});

describe('verifyProofBySpec yielding where setImmediate does not exist (browsers)', () => {
  const nodeSetImmediate = globalThis.setImmediate;

  afterEach(() => {
    globalThis.setImmediate = nodeSetImmediate;
  });

  it.each([
    ['completes', false],
    ['is aborted', true],
  ])(
    'closes the message channel it yielded through when the verification %s',
    async (_, aborts) => {
      globalThis.setImmediate = undefined as unknown as typeof setImmediate;
      const channels = vi.spyOn(globalThis, 'MessageChannel');
      let close = vi.fn();
      const controller = new AbortController();
      const onProgress = (current: number, total: number) => {
        if (current !== total) return;
        // ここまでに譲っているので、channel は開いている
        close = vi.spyOn((channels.mock.results[0]!.value as MessageChannel).port1, 'close') as typeof close;
        if (aborts) controller.abort(REASON);
      };
      await rejectionOf(
        verifyProofBySpec(
          frozenProof('typing-proof@1'),
          contextFor('typing-proof@1', { signal: controller.signal, onProgress })
        )
      );
      expect({ opened: channels.mock.calls.length, closed: close.mock.calls.length }).toEqual({ opened: 1, closed: 1 });
    },
    FULL_VERIFY_TIMEOUT_MS
  );
});

/** 中断を見た回数を数えるだけの gate */
function countingGate(): { gate: AbortGate; step: ReturnType<typeof vi.fn> } {
  const step = vi.fn();
  class CountingGate extends AbortGate {
    override async step(): Promise<void> {
      step();
    }
  }
  return { gate: new CountingGate(new AbortController().signal), step };
}

describe.each(SPECS)('every abort check inside the %s verifier', (spec) => {
  /** 中断を見る箇所の `k` 回目で中断する signal。`k` が無ければ数えるだけ */
  function abortAtCheck(k?: number): { signal: AbortSignal; checks: () => number } {
    const controller = new AbortController();
    let checks = 0;
    const signal = controller.signal;
    signal.throwIfAborted = () => {
      checks++;
      if (checks === k) controller.abort(REASON);
      AbortSignal.prototype.throwIfAborted.call(signal);
    };
    return { signal, checks: () => checks };
  }

  it(
    'rejects with the reason, never with a failed result, whichever check sees the abort first',
    async () => {
      const proof = frozenProof(spec);
      const counting = abortAtCheck();
      await verifyProofBySpec(proof, contextFor(spec, { mode: 'fast', signal: counting.signal }));
      const total = counting.checks();

      const notRejected: number[] = [];
      for (let k = 1; k <= total; k++) {
        const { signal } = abortAtCheck(k);
        const rejection = await rejectionOf(verifyProofBySpec(proof, contextFor(spec, { mode: 'fast', signal })));
        if (rejection !== REASON) notRejected.push(k);
      }
      expect({ notRejected, coversEveryPass: total > proof.proof.events.length * 3 }).toEqual({
        notRejected: [],
        coversEveryPass: true,
      });
    },
    FULL_VERIFY_TIMEOUT_MS
  );
});

describe.each(['legacy-typing-proof@1.2.0', 'typing-proof@1'] as const)(
  'the abort checks of the %s verifier',
  (spec) => {
    it('look once per event in each of three passes and once per checkpoint in each of two', async () => {
      const proof = frozenProof(spec);
      const { gate, step } = countingGate();
      const context = contextFor(spec, { mode: 'fast' });
      if (spec === 'typing-proof@1') await verifyTypingProofV1(proof as unknown as ExportedProofV1, context, gate);
      else await verifyLegacyTypingProof(proof, context, gate);
      // イベントごと: メタデータの再カウント・チェーン・内容の再生。cp ごと: 未署名 cp の照合値・署名 cp (どの cp も署名付き)
      expect(step).toHaveBeenCalledTimes(proof.proof.events.length * 3 + proof.checkpoints!.length * 2);
    });
  }
);

describe('the abort checks of the records in a typing-proof@2 proof', () => {
  it('look once more per event, and once per receipt and SEB attestation, than the checks shared with the other specs', async () => {
    const proof = loadFrozenFixture<ExportedProofV2>('typing-proof-2/session.proof.json');
    const { gate, step } = countingGate();
    await verifyTypingProofV2(proof, contextFor('typing-proof@2', { mode: 'fast' }), gate);
    const { events } = proof.proof;
    const records = events.filter(({ type }) => type === 'checkpointReceived' || type === 'sebAttestation').length;
    expect({ records: records > 0, steps: step.mock.calls.length }).toEqual({
      records: true,
      steps: events.length * 4 + proof.checkpoints!.length * 2 + records,
    });
  });
});

/**
 * 記録した proof の後ろに、チェーンの続きとして正しい打鍵イベントを `count` 件足す (PoSW の値は偽物なので、チェーンを
 * 通るのは fast だけ)。fast の検査は軽く、数百件ごとにしか譲らないので、その途中で止まることを見るのに使う。
 */
async function extendChain<T extends { proof: { events: StoredEvent[] } }>(
  proof: T,
  hashOf: (event: StoredEvent) => string | Promise<string>,
  count: number
): Promise<T> {
  const events = [...proof.proof.events];
  for (let i = 0; i < count; i++) {
    const last = events.at(-1)!;
    const event: StoredEvent = { ...last, sequence: last.sequence + 1, previousHash: last.hash };
    events.push({ ...event, hash: await hashOf(event) });
  }
  return { ...proof, proof: { ...proof.proof, events } };
}

describe('verifyProofBySpec aborted from another task of the event loop', () => {
  const RECORDED = 24;
  const text = 'x'.repeat(RECORDED);
  const proofs = new Map<string, unknown>();
  let contexts: Record<Spec, SpecVerificationContext>;

  beforeAll(async () => {
    const components = { userAgent: 'abort-test' } as unknown as FingerprintComponents;
    const recorder = new TypingProof();
    const worker = new RealPoswWorker() as unknown as Worker;
    await recorder.initialize(await computeHash(JSON.stringify(components)), components, worker);
    for (let i = 0; i < RECORDED; i++) await recorder.recordEvent(insertAt(i, 'x'));
    const legacy = { ...(await recorder.exportProof(text)), content: text, language: 'c' };
    const legacyHash = (event: StoredEvent) =>
      computeHash(event.previousHash + deterministicStringify({ ...pickHashedEventFields(event), posw: event.posw }));

    const v1 = await recordV1Proof(
      'casual',
      { type: 'none' },
      async (tp) => {
        await tp.recordLanguageSet('c');
        for (let i = 0; i < RECORDED; i++) await tp.recordEvent(insertAt(i, 'x'));
      },
      text
    );
    const v1Hash = (event: StoredEvent) => computeEventHashV1({ ...event });

    proofs.set('legacy-typing-proof@1.2.0 full', legacy);
    proofs.set('legacy-typing-proof@1.2.0 fast', await extendChain(legacy, legacyHash, 1500));
    proofs.set('typing-proof@1 full', v1);
    proofs.set('typing-proof@1 fast', await extendChain(v1 as never, v1Hash, 1500));

    // PoSW が無いので full も fast も軽く、どちらも長いチェーンで見る
    const v2 = new V2Recorder();
    v2.language('c');
    v2.type('x'.repeat(1500));
    proofs.set('typing-proof@2 full', v2.exportProof());
    proofs.set('typing-proof@2 fast', v2.exportProof());
    const newSpecContext = v1Context(await createV1TestKeys());
    contexts = {
      'legacy-typing-proof@1.2.0': frozenContext(),
      'typing-proof@1': newSpecContext,
      'typing-proof@2': newSpecContext,
    };
  }, FULL_VERIFY_TIMEOUT_MS);

  /** 検証し、最初の進捗で別の task を積む。その task が `abort()` を呼ぶかは `aborts` */
  async function verifyWithMessage(spec: Spec, mode: Mode, aborts: boolean) {
    const controller = new AbortController();
    // Web Worker が中断の message を受け取るのと同じ形: 検証の最中に届き、検証が譲るまで処理されない
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      if (aborts) controller.abort(REASON);
    };
    let progress = 0;
    let total = 0;
    const onProgress = (current: number, count: number) => {
      if (current === 1) port2.postMessage('abort');
      progress = current;
      total = count;
    };
    const outcome = await rejectionOf(
      verifyProofBySpec(proofs.get(`${spec} ${mode}`), {
        ...contexts[spec],
        mode,
        signal: controller.signal,
        onProgress,
      })
    );
    port1.close();
    return { outcome, started: progress > 0, reachedTheLastEvent: progress === total };
  }

  it.each(MATRIX)(
    'stops a %s proof in %s mode before the last event',
    async (spec, mode) => {
      expect(await verifyWithMessage(spec, mode, true)).toEqual({
        outcome: REASON,
        started: true,
        reachedTheLastEvent: false,
      });
    },
    FULL_VERIFY_TIMEOUT_MS
  );

  it.each(MATRIX)(
    'reaches the last event of the same %s proof in %s mode when the task does not abort (control)',
    async (spec, mode) => {
      const { started, reachedTheLastEvent } = await verifyWithMessage(spec, mode, false);
      expect({ started, reachedTheLastEvent }).toEqual({ started: true, reachedTheLastEvent: true });
    },
    FULL_VERIFY_TIMEOUT_MS
  );
});
