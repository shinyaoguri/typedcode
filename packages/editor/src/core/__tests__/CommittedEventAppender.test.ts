/**
 * CommittedEventAppender (#877) のテスト。
 *
 * チェーンに載るイベントは、記録の入口によらず、確定したらその場で確定順に IndexedDB へ append される
 * (editor の不変条件 5)。以前は append を始めるのが EventRecorder だけで、proof へ直接記録する経路
 * (#0 humanAttestation・examOpened・languageSet・templateInjection・preExportAttestation・reflectionNote・
 * termsAccepted) は TabManager のデバウンス保存 (100ms) に任せていた。PoSW の処理待ちが続く間はデバウンスが
 * 発火しないので、その間に読み直すと events に飛びが残った (#873 は contentSnapshot がこれで欠けた)。
 *
 * 本物の TypingProof / SessionStorageService (fake-indexeddb) を使い、境界の PoSW Worker だけスタブする。
 * デバウンス保存 (TabManager) はここには無い: 行があるなら、確定の通知で append されたもの。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { TypingProof, computeHash } from '@typedcode/shared';
import type { FingerprintComponents, HumanAttestationEventData, StoredEvent } from '@typedcode/shared';
import { setStorageNamespace } from '../storageKeys.js';
import {
  EventChainConflictError,
  initSessionStorageService,
  type SessionStorageService,
} from '../../services/SessionStorageService.js';
import { CommittedEventAppender } from '../CommittedEventAppender.js';

const components: FingerprintComponents = {
  userAgent: 'Mozilla/5.0 (CommittedEventAppender Test)',
  language: 'en',
  languages: ['en'],
  platform: 'TestOS',
  hardwareConcurrency: 4,
  deviceMemory: 8,
  screen: {
    width: 1440,
    height: 900,
    availWidth: 1440,
    availHeight: 860,
    colorDepth: 24,
    pixelDepth: 24,
    devicePixelRatio: 2,
  },
  timezone: 'UTC',
  timezoneOffset: 0,
  canvas: 'mock-canvas',
  webgl: { vendor: 'Mock', renderer: 'Mock' },
  fonts: ['Arial'],
  cookieEnabled: true,
  doNotTrack: 'unspecified',
  maxTouchPoints: 0,
};

const attestation: HumanAttestationEventData = {
  verified: true,
  score: 1,
  action: 'create_tab',
  timestamp: '2026-01-01T00:00:00.000Z',
  hostname: 'localhost',
  signature: 'mock-signature',
  success: true,
};

/** PoSW Web Worker のスタブ。`hold` の間は返答を溜めて「処理待ち」を作り、release で返す */
class MockPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  addEventListener(): void {}
  hold = false;
  held: Record<string, unknown>[] = [];

  postMessage(message: Record<string, unknown>): void {
    if (this.hold) {
      this.held.push(message);
      return;
    }
    this.reply(message);
  }

  release(): void {
    this.hold = false;
    const held = this.held;
    this.held = [];
    for (const message of held) this.reply(message);
  }

  terminate(): void {}

  private reply(message: Record<string, unknown>): void {
    queueMicrotask(() => {
      this.onmessage?.({
        data: {
          type: 'posw-result',
          requestId: message.requestId,
          iterations: message.iterations,
          nonce: 'mock-nonce',
          intermediateHash: 'mock-intermediate-hash',
          computeTimeMs: 1,
        },
      } as MessageEvent);
    });
  }
}

const TAB_ID = 'tab-1';
const keystroke = { type: 'contentChange', inputType: 'insertText', data: 'a' } as const;

async function legacyProof(worker = new MockPoswWorker()): Promise<TypingProof> {
  const proof = new TypingProof();
  await proof.initialize(await computeHash(JSON.stringify(components)), components, worker as unknown as Worker);
  return proof;
}

async function v1Proof(worker = new MockPoswWorker()): Promise<TypingProof> {
  const proof = new TypingProof();
  await proof.initializeV1({
    mode: 'casual',
    fingerprintComponents: components,
    anchor: { type: 'none' },
    externalWorker: worker as unknown as Worker,
  });
  return proof;
}

async function storedTypes(service: SessionStorageService, tabId = TAB_ID): Promise<string[]> {
  return (await service.getEvents(tabId)).map((e) => e.type);
}

async function storedSequences(service: SessionStorageService, tabId = TAB_ID): Promise<number[]> {
  return (await service.getEvents(tabId)).map((e) => e.sequence);
}

/**
 * proof へ直接記録する 7 経路 (#877 の本文)。それぞれ「記録を確定させる」操作と、その経路の前提
 * (#0 の後に記録するもの) を持つ。前提の記録も確定の通知で append される。
 */
const directPaths: ReadonlyArray<{
  name: string;
  spec: 'legacy' | 'typing-proof@1';
  prepare?: (proof: TypingProof) => Promise<unknown>;
  record: (proof: TypingProof) => Promise<unknown>;
  type: string;
}> = [
  {
    name: 'recordHumanAttestation (#0 at tab creation)',
    spec: 'legacy',
    record: (proof) => proof.recordHumanAttestation(attestation),
    type: 'humanAttestation',
  },
  {
    name: 'recordExamOpened (exam tab creation)',
    spec: 'legacy',
    prepare: (proof) => proof.recordHumanAttestation(attestation),
    record: (proof) =>
      proof.recordExamOpened({
        examId: 'exam-1',
        problemId: 'p1',
        variant: null,
        packageHash: 'a'.repeat(64),
        problemContentHash: 'b'.repeat(64),
        openedAt: '2026-01-01T00:00:00.000Z',
      }),
    type: 'examOpened',
  },
  {
    name: 'recordLanguageSet (typing-proof@1 tab creation and reopen)',
    spec: 'typing-proof@1',
    record: (proof) => proof.recordLanguageSet('c'),
    type: 'languageSet',
  },
  {
    name: 'recordTemplateInjection (template import)',
    spec: 'legacy',
    record: (proof) =>
      proof.recordTemplateInjection({
        templateName: 'tmpl',
        templateHash: 'c'.repeat(64),
        filename: 'main.c',
        content: 'int main(){}',
        contentHash: 'd'.repeat(64),
        contentLength: 12,
        totalFilesInTemplate: 1,
        injectionSource: 'file_import',
      }),
    type: 'templateInjection',
  },
  {
    name: 'recordPreExportAttestation (export)',
    spec: 'legacy',
    record: (proof) => proof.recordPreExportAttestation({ ...attestation, action: 'export_proof' }),
    type: 'preExportAttestation',
  },
  {
    name: 'reflectionNote (export self-review)',
    spec: 'legacy',
    record: (proof) => proof.recordEvent({ type: 'reflectionNote', data: { text: 'note' } }),
    type: 'reflectionNote',
  },
  {
    name: 'termsAccepted (startup)',
    spec: 'legacy',
    record: (proof) =>
      proof.recordEvent({
        type: 'termsAccepted',
        data: { version: '1.0', timestamp: 0, agreedAt: '2026-01-01T00:00:00.000Z' },
      }),
    type: 'termsAccepted',
  },
];

describe('CommittedEventAppender appends every committed event to IndexedDB (#877)', () => {
  let service: SessionStorageService | null = null;

  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    setStorageNamespace('casual');
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    service?.close();
    service = null;
    vi.restoreAllMocks();
  });

  async function setup() {
    service = await initSessionStorageService();
    await service.createSession();
    return { service, appender: new CommittedEventAppender() };
  }

  it.each(directPaths)(
    'stores the event recorded straight to the proof by $name right after it commits',
    async ({ spec, prepare, record, type }) => {
      const s = await setup();
      const proof = spec === 'legacy' ? await legacyProof() : await v1Proof();
      s.appender.watch(TAB_ID, proof);
      await prepare?.(proof);

      await record(proof);
      await s.appender.whenTabSettled(TAB_ID);

      expect((await storedTypes(s.service)).at(-1)).toBe(type);
    }
  );

  it('stores the whole chain in order when events are recorded straight to the proof without the EventRecorder', async () => {
    const s = await setup();
    const proof = await legacyProof();
    s.appender.watch(TAB_ID, proof);

    const recorded = [
      proof.recordHumanAttestation(attestation),
      proof.recordEvent(keystroke),
      proof.recordEvent({ type: 'reflectionNote', data: { text: 'note' } }),
    ];
    await Promise.all(recorded);
    await s.appender.whenTabSettled(TAB_ID);

    expect(await storedSequences(s.service)).toEqual([0, 1, 2]);
  });

  it('stores a direct record while later keystrokes are still waiting for PoSW', async () => {
    const s = await setup();
    const worker = new MockPoswWorker();
    const proof = await legacyProof(worker);
    s.appender.watch(TAB_ID, proof);

    await proof.recordHumanAttestation(attestation);
    // 以後の打鍵の PoSW を止める (処理待ちが積もり続け、デバウンス保存なら発火しない状況)
    worker.hold = true;
    const keystrokes = [proof.recordEvent(keystroke), proof.recordEvent(keystroke)];
    await vi.waitFor(() => expect(worker.held).toHaveLength(1));

    await vi.waitFor(async () => expect(await storedSequences(s.service)).toEqual([0]));
    expect(proof.getPendingEvents().length).toBe(2);

    worker.release();
    // 1 件目の返答の後で 2 件目が送られるので、続けて返す
    await vi.waitFor(() => {
      worker.release();
      expect(proof.getPendingEvents().length).toBe(0);
    });
    await Promise.all(keystrokes);
  });

  it('stores direct records and keystrokes interleaved under a PoSW backlog in chain order with no gap', async () => {
    const s = await setup();
    const worker = new MockPoswWorker();
    const proof = await legacyProof(worker);
    s.appender.watch(TAB_ID, proof);
    const appendOrder: number[] = [];
    const appendEvent = s.service.appendEvent.bind(s.service);
    vi.spyOn(s.service, 'appendEvent').mockImplementation(async (tabId, event) => {
      appendOrder.push(event.sequence);
      await appendEvent(tabId, event);
    });

    worker.hold = true;
    const recorded = [
      proof.recordHumanAttestation(attestation),
      proof.recordEvent(keystroke),
      proof.recordEvent({ type: 'reflectionNote', data: { text: 'note' } }),
      proof.recordEvent(keystroke),
      proof.recordPreExportAttestation({ ...attestation, action: 'export_proof' }),
      proof.recordEvent(keystroke),
    ];
    // 6 件とも処理待ちに積もってから止めを外し、続けて確定させる
    await vi.waitFor(() => expect(worker.held).toHaveLength(1));
    expect(proof.getPendingEvents()).toHaveLength(6);
    worker.release();
    await Promise.all(recorded);
    await s.appender.whenTabSettled(TAB_ID);

    expect(appendOrder).toEqual([0, 1, 2, 3, 4, 5]);
    expect(await storedSequences(s.service)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('writes nothing and does not throw while the session storage is not initialized', async () => {
    const appendEvent = vi.fn();
    const uninitialized = {
      isInitialized: () => false,
      getCurrentSessionId: () => null,
      appendEvent,
    } as unknown as SessionStorageService;
    const appender = new CommittedEventAppender(() => uninitialized);
    const proof = await legacyProof();
    appender.watch(TAB_ID, proof);

    const result = await proof.recordHumanAttestation(attestation);
    await appender.whenTabSettled(TAB_ID);

    expect([result.recorded, appendEvent.mock.calls.length]).toEqual([true, 0]);
  });
});

/** whenTabSettled と失敗の扱いは保存層を差し替えて確かめる (append の完了を手で進めるため) */
function fakeService(appendEvent: (tabId: string, event: StoredEvent) => Promise<void>): SessionStorageService {
  return {
    isInitialized: () => true,
    getCurrentSessionId: () => 'session-1',
    appendEvent,
  } as unknown as SessionStorageService;
}

describe('CommittedEventAppender.whenTabSettled (#342 / #877)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resolves immediately when no append is in flight for the tab', async () => {
    const appender = new CommittedEventAppender(() => fakeService(async () => {}));

    await expect(appender.whenTabSettled(TAB_ID)).resolves.toBeUndefined();
  });

  it('does not resolve until an in-flight append has finished', async () => {
    let finish: () => void = () => {};
    const appender = new CommittedEventAppender(() =>
      fakeService(() => new Promise<void>((resolve) => (finish = resolve)))
    );
    const proof = await legacyProof();
    appender.watch(TAB_ID, proof);
    await proof.recordHumanAttestation(attestation);

    let settled = false;
    const waiting = appender.whenTabSettled(TAB_ID).then(() => (settled = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);

    finish();
    await waiting;
    expect(settled).toBe(true);
  });

  it('also waits for an append that starts while it is waiting', async () => {
    const finishers: Array<() => void> = [];
    const appender = new CommittedEventAppender(() =>
      fakeService(() => new Promise<void>((resolve) => finishers.push(resolve)))
    );
    const proof = await legacyProof();
    appender.watch(TAB_ID, proof);
    await proof.recordHumanAttestation(attestation);

    let settled = false;
    const waiting = appender.whenTabSettled(TAB_ID).then(() => (settled = true));
    await proof.recordEvent(keystroke);
    finishers[0]?.();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);

    finishers[1]?.();
    await waiting;
    expect(settled).toBe(true);
  });

  it("does not wait for another tab's in-flight append", async () => {
    const appender = new CommittedEventAppender(() => fakeService(() => new Promise<void>(() => {})));
    const proof = await legacyProof();
    appender.watch(TAB_ID, proof);
    await proof.recordHumanAttestation(attestation);

    await expect(appender.whenTabSettled('tab-other')).resolves.toBeUndefined();
  });

  it('counts an append rejected with EventChainConflictError as settled instead of rejecting', async () => {
    const appender = new CommittedEventAppender(() =>
      fakeService(async () => {
        throw new EventChainConflictError(TAB_ID, 0, 'stored-hash', 'attempted-hash');
      })
    );
    const proof = await legacyProof();
    appender.watch(TAB_ID, proof);
    await proof.recordHumanAttestation(attestation);

    await expect(appender.whenTabSettled(TAB_ID)).resolves.toBeUndefined();
  });

  it('keeps appending later events after an append fails', async () => {
    const appendEvent = vi
      .fn<(tabId: string, event: StoredEvent) => Promise<void>>()
      .mockRejectedValueOnce(new Error('transient'))
      .mockResolvedValue(undefined);
    const appender = new CommittedEventAppender(() => fakeService(appendEvent));
    const proof = await legacyProof();
    appender.watch(TAB_ID, proof);

    await proof.recordHumanAttestation(attestation);
    await proof.recordEvent(keystroke);
    await appender.whenTabSettled(TAB_ID);

    expect(appendEvent.mock.calls.map(([, event]) => event.sequence)).toEqual([0, 1]);
  });
});
