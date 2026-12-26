/**
 * TabManager が全タブの proof に、確定の通知を受けて IndexedDB へ append する受け手を配線する (#877)。
 *
 * タブの TypingProof を作る・復元する経路はすべて `watchProofChanges` を通り、そこで受け手が張られる。
 * そのため作成時に proof へ直接記録する #0 humanAttestation と languageSet も、テンプレートのタブの記録も、
 * IndexedDB・sessionStorage (V1 / V2) から復元したタブへの記録も、デバウンス保存 (`saveToIndexedDB`) を待たずに
 * events に入る。
 *
 * 本物の TabManager / SessionStorageService (fake-indexeddb) を使い、境界の Monaco / Turnstile / PoSW Worker
 * だけスタブする。デバウンス保存は走らせない (`saveToStorage` は no-op)。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { computeHash } from '@typedcode/shared';
import type { FingerprintComponents, HumanAttestationEventData } from '@typedcode/shared';
import { setStorageNamespace } from '../../../core/storageKeys.js';
import { initSessionStorageService, type SessionStorageService } from '../../../services/SessionStorageService.js';

vi.mock('monaco-editor', () => ({
  editor: {
    createModel: (content: string) => ({ getValue: () => content, dispose: () => {} }),
    setModelLanguage: () => {},
  },
}));

vi.mock('../../../services/TurnstileService.js', () => ({
  isTurnstileConfigured: () => false,
  performTurnstileVerification: vi.fn(),
}));

vi.mock('../TabVerificationUI.js', () => ({
  performVerificationWithUI: vi.fn(),
}));

vi.mock('../../../i18n/index.js', () => ({
  t: (key: string) => key,
}));

const { TabManager } = await import('../TabManager.js');

const components: FingerprintComponents = {
  userAgent: 'Mozilla/5.0 (TabManager appendOnCommit Test)',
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

const sharedAttestation: HumanAttestationEventData = {
  verified: true,
  score: 1,
  action: 'create_tab',
  timestamp: '2026-01-01T00:00:00.000Z',
  hostname: 'localhost',
  signature: 'mock-signature',
  success: true,
};

/** PoSW Web Worker のスタブ (PoSW の値そのものは関心外) */
class MockPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  addEventListener(): void {}

  postMessage(message: Record<string, unknown>): void {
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

  terminate(): void {}
}

type Internals = {
  fingerprint: string;
  fingerprintComponents: FingerprintComponents;
};

async function newTabManager() {
  const editor = { setModel: vi.fn(), saveViewState: vi.fn(() => null), restoreViewState: vi.fn() };
  const tabManager = new TabManager(editor as unknown as ConstructorParameters<typeof TabManager>[0]);
  const internals = tabManager as unknown as Internals;
  internals.fingerprint = await computeHash(JSON.stringify(components));
  internals.fingerprintComponents = components;
  return tabManager;
}

/** 作成したタブを、リロード後の sessionStorage の控えとして読ませる (V1 は events 入り、V2 は events なし) */
function stubSessionStorageSnapshot(snapshot: unknown): void {
  const json = JSON.stringify(snapshot);
  vi.stubGlobal('sessionStorage', { removeItem: vi.fn(), getItem: vi.fn(() => json), setItem: vi.fn() });
}

async function storedTypes(service: SessionStorageService, tabId: string): Promise<string[]> {
  return (await service.getEvents(tabId)).map((e) => e.type);
}

describe('TabManager appends the events a tab commits without the debounced save (#877)', () => {
  let service: SessionStorageService | null = null;

  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    setStorageNamespace('');
    vi.stubGlobal('Worker', MockPoswWorker);
    vi.stubGlobal('sessionStorage', { removeItem: vi.fn(), getItem: vi.fn(), setItem: vi.fn() });
    // デバウンス保存 (sessionStorage / IndexedDB) を走らせない。行があれば確定の通知で append されたもの
    vi.spyOn(TabManager.prototype, 'saveToStorage').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    service?.close();
    service = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('stores #0 humanAttestation and languageSet recorded by createTab', async () => {
    service = await initSessionStorageService();
    await service.createSession();
    const tabManager = await newTabManager();

    const tab = await tabManager.createTab('a.c', 'c', '', { sharedAttestation });
    await tabManager.whenEventsAppended(tab!.id);

    expect(await storedTypes(service, tab!.id)).toEqual(['humanAttestation', 'languageSet']);
  });

  it('stores #0 humanAttestation and languageSet recorded by createTabFromTemplate', async () => {
    service = await initSessionStorageService();
    await service.createSession();
    const tabManager = await newTabManager();

    const tab = await tabManager.createTabFromTemplate('main.c', 'c', '', sharedAttestation);
    await tabManager.whenEventsAppended(tab!.id);

    expect(await storedTypes(service, tab!.id)).toEqual(['humanAttestation', 'languageSet']);
  });

  it('stores an event recorded straight to the proof of a tab restored from IndexedDB', async () => {
    service = await initSessionStorageService();
    const session = await service.createSession();
    const original = await newTabManager();
    const created = await original.createTab('a.c', 'c', '', { sharedAttestation });
    await original.whenEventsAppended(created!.id);
    await original.flushToIndexedDB();

    const resumed = await newTabManager();
    expect(await resumed.loadFromIndexedDB(session.sessionId)).toBe(true);
    const restored = resumed.getTab(created!.id)!;
    await restored.typingProof.recordEvent({ type: 'reflectionNote', data: { text: 'after resume' } });
    await resumed.whenEventsAppended(restored.id);

    expect(await storedTypes(service, restored.id)).toEqual(['humanAttestation', 'languageSet', 'reflectionNote']);
  });

  it('stores an event recorded straight to the proof of a tab restored from the sessionStorage V2 snapshot', async () => {
    service = await initSessionStorageService();
    const session = await service.createSession();
    const original = await newTabManager();
    const created = (await original.createTab('a.c', 'c', '', { sharedAttestation }))!;
    await original.whenEventsAppended(created.id);
    const base = { id: created.id, filename: 'a.c', language: 'c', content: '', createdAt: created.createdAt };
    stubSessionStorageSnapshot({
      version: 2,
      activeTabId: created.id,
      tabOrder: [created.id],
      tabSwitches: [],
      sessionId: session.sessionId,
      tabs: { [created.id]: { ...base, proofState: created.typingProof.serializeLightweightState() } },
    });

    const resumed = await newTabManager();
    expect(await resumed.loadFromStorage()).toBe(true);
    const restored = resumed.getTab(created.id)!;
    await restored.typingProof.recordEvent({ type: 'reflectionNote', data: { text: 'after reload' } });
    await resumed.whenEventsAppended(restored.id);

    expect(await storedTypes(service, restored.id)).toEqual(['humanAttestation', 'languageSet', 'reflectionNote']);
  });

  it('stores an event recorded straight to the proof of a tab restored from the sessionStorage V1 snapshot', async () => {
    service = await initSessionStorageService();
    await service.createSession();
    const original = await newTabManager();
    const created = (await original.createTab('a.c', 'c', '', { sharedAttestation }))!;
    await original.whenEventsAppended(created.id);
    const base = { id: created.id, filename: 'a.c', language: 'c', content: '', createdAt: created.createdAt };
    stubSessionStorageSnapshot({
      version: 1,
      activeTabId: created.id,
      tabOrder: [created.id],
      tabs: { [created.id]: { ...base, proofState: created.typingProof.serializeState() } },
    });

    const resumed = await newTabManager();
    expect(await resumed.loadFromStorage()).toBe(true);
    const restored = resumed.getTab(created.id)!;
    await restored.typingProof.recordEvent({ type: 'reflectionNote', data: { text: 'after reload' } });
    await resumed.whenEventsAppended(restored.id);

    expect(await storedTypes(service, restored.id)).toEqual(['humanAttestation', 'languageSet', 'reflectionNote']);
  });
});
