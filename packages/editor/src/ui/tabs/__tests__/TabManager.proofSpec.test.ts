/**
 * タブの記録の仕様 (#935 / 受け入れ条件 a)。
 *
 * - 作成時に決めた仕様は保存に載り、復元 (IndexedDB の行) で同じ仕様のまま続く
 * - 仕様の項目が無い旧い行は legacy として復元する (今の既定・dev の上書きが新仕様でも上げない)
 * - typing-proof@1 のタブは作成直後に言語の決定 (languageSet) を記録する。legacy のタブは記録しない
 * - 復元に渡す fingerprint は復元時の値 (作成時と構成が変わっていれば新仕様は拒否する。既存の潜在問題の現状を固定する)
 * Monaco / Turnstile / IndexedDB は node 環境に無いので境界だけスタブし、TypingProof は本物を使う。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { computeHash } from '@typedcode/shared';
import type { FingerprintComponents, StoredEvent, StoredTabData } from '@typedcode/shared';
import { handleWorkerRequest } from '../../../workers/poswWorker.js';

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

const stored = vi.hoisted(() => ({ events: [] as unknown[] }));
vi.mock('../../../services/SessionStorageService.js', () => ({
  getSessionStorageService: () => ({
    getCurrentSessionId: () => 'session-1',
    isInitialized: () => false,
    getEvents: async () => stored.events,
  }),
}));

vi.mock('../../../services/SignedCheckpointService.js', () => ({
  createSignedCheckpointServiceIfEnabled: () => null,
}));

const spec = vi.hoisted(() => ({ next: 'legacy' as 'legacy' | 'typing-proof@1' }));
vi.mock('../../../config/proofSpec.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../config/proofSpec.js')>()),
  resolveNewTabProofSpec: () => spec.next,
}));

vi.mock('../../../i18n/index.js', () => ({
  t: (key: string) => key,
}));

const { TabManager } = await import('../TabManager.js');

const components = {
  userAgent: 'Mozilla/5.0 (TabManager Test)',
  language: 'en',
  languages: ['en'],
  platform: 'TestOS',
  hardwareConcurrency: 4,
  deviceMemory: 8,
  timezone: 'UTC',
  timezoneOffset: 0,
  canvas: 'mock-canvas',
  fonts: ['Arial'],
  cookieEnabled: true,
  doNotTrack: 'unspecified',
  maxTouchPoints: 0,
} as unknown as FingerprintComponents;

/** 本物の PoSW Worker と同じ計算をその場で返す Worker (V1 の seed 要求も解く) */
class InProcessPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  addEventListener(): void {}
  postMessage(message: Parameters<typeof handleWorkerRequest>[0]): void {
    void handleWorkerRequest(message).then((data) => this.onmessage?.({ data } as MessageEvent));
  }
  terminate(): void {}
}

interface TabManagerInternals {
  fingerprint: string;
  fingerprintComponents: FingerprintComponents;
  buildStoredTabData: (...args: unknown[]) => StoredTabData;
  loadFromStorageV1: (storage: unknown) => Promise<boolean>;
  loadFromStorageV2: (storage: unknown) => Promise<boolean>;
  tabs: Map<string, { typingProof: { spec: string } }>;
  restoreTabFromIndexedDB: (row: StoredTabData) => Promise<{
    typingProof: {
      spec: string;
      serializeState: () => { events: StoredEvent[] };
      recordLanguageSet: (language: string) => Promise<unknown>;
      exportProofV1: (content: string) => Promise<{ fingerprint: { hash: string } }>;
    };
  }>;
}

async function setup() {
  const editor = { setModel: vi.fn() };
  const tabManager = new TabManager(editor as unknown as ConstructorParameters<typeof TabManager>[0]);
  const internals = tabManager as unknown as TabManagerInternals;
  internals.fingerprint = await computeHash(JSON.stringify(components));
  internals.fingerprintComponents = components;
  return { tabManager, internals };
}

function eventTypes(events: StoredEvent[]): string[] {
  return events.map((event) => event.type);
}

/** 作ったタブを、保存の行 + events にして返す (IndexedDB に書かれる形) */
async function storedRowOf(internals: TabManagerInternals, tab: Awaited<ReturnType<typeof createTemplateTab>>) {
  const proofState = tab.typingProof.serializeState();
  const row = internals.buildStoredTabData(tab.id, tab, 'session-1', 'int main() {}', proofState);
  return { row, events: proofState.events };
}

async function createTemplateTab(tabManager: InstanceType<typeof TabManager>) {
  const tab = await tabManager.createTabFromTemplate('a.c', 'c', 'int main() {}', null);
  if (!tab) throw new Error('tab was not created');
  await tab.typingProof.waitForQueueDrain();
  return tab;
}

describe('TabManager tab proof spec (#935)', () => {
  beforeEach(() => {
    vi.stubGlobal('Worker', InProcessPoswWorker);
    vi.spyOn(TabManager.prototype, 'saveToStorage').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    stored.events = [];
    spec.next = 'legacy';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('records no languageSet and writes no spec fields for a legacy tab', async () => {
    const { tabManager, internals } = await setup();
    const tab = await createTemplateTab(tabManager);

    const { row, events } = await storedRowOf(internals, tab);

    expect(tab.typingProof.spec).toBe('legacy');
    expect(eventTypes(events)).not.toContain('languageSet');
    expect('spec' in row).toBe(false);
    expect('typingProofV1' in row).toBe(false);
  });

  it('records languageSet for a typing-proof@1 tab and stores its spec and context', async () => {
    spec.next = 'typing-proof@1';
    const { tabManager, internals } = await setup();
    const tab = await createTemplateTab(tabManager);

    const { row, events } = await storedRowOf(internals, tab);

    expect(tab.typingProof.spec).toBe('typing-proof@1');
    expect(eventTypes(events)).toEqual(['languageSet']);
    expect(row.spec).toBe('typing-proof@1');
    expect(row.typingProofV1?.anchor.type).toBe('none');
  });

  it('keeps recording as typing-proof@1 after a reload, even when the default has since changed', async () => {
    spec.next = 'typing-proof@1';
    const { tabManager, internals } = await setup();
    const { row, events } = await storedRowOf(internals, await createTemplateTab(tabManager));
    stored.events = events;
    spec.next = 'legacy';

    const restored = await internals.restoreTabFromIndexedDB(row);

    expect(restored.typingProof.spec).toBe('typing-proof@1');
    await expect(restored.typingProof.recordLanguageSet('python')).resolves.toBeDefined();
  });

  it('keeps recording as typing-proof@1 when the sessionStorage V2 (lightweight) state is reloaded', async () => {
    spec.next = 'typing-proof@1';
    const { tabManager } = await setup();
    const created = await createTemplateTab(tabManager);
    stored.events = created.typingProof.serializeState().events;
    spec.next = 'legacy';
    const fresh = (await setup()).internals;

    await fresh.loadFromStorageV2({
      tabOrder: [created.id],
      activeTabId: created.id,
      sessionId: 'session-1',
      tabSwitches: [],
      tabs: {
        [created.id]: {
          id: created.id,
          filename: 'a.c',
          language: 'c',
          content: 'int main() {}',
          createdAt: created.createdAt,
          proofState: created.typingProof.serializeLightweightState(),
        },
      },
    });

    expect(fresh.tabs.get(created.id)?.typingProof.spec).toBe('typing-proof@1');
  });

  it('keeps recording as typing-proof@1 when the sessionStorage V1 (full) state is reloaded', async () => {
    spec.next = 'typing-proof@1';
    const { tabManager } = await setup();
    const created = await createTemplateTab(tabManager);
    spec.next = 'legacy';
    const fresh = (await setup()).internals;

    await fresh.loadFromStorageV1({
      tabOrder: [created.id],
      activeTabId: created.id,
      tabs: {
        [created.id]: {
          id: created.id,
          filename: 'a.c',
          language: 'c',
          content: 'int main() {}',
          createdAt: created.createdAt,
          proofState: created.typingProof.serializeState(),
        },
      },
    });

    expect(fresh.tabs.get(created.id)?.typingProof.spec).toBe('typing-proof@1');
  });

  it('restores a row without a spec field as legacy and does not upgrade it', async () => {
    const { tabManager, internals } = await setup();
    const { row, events } = await storedRowOf(internals, await createTemplateTab(tabManager));
    stored.events = events;
    spec.next = 'typing-proof@1';

    const restored = await internals.restoreTabFromIndexedDB(row);

    expect(restored.typingProof.spec).toBe('legacy');
  });

  it('restores with the restore-time fingerprint, not the one the tab was created with (existing behavior, not fixed here)', async () => {
    spec.next = 'typing-proof@1';
    const { tabManager, internals } = await setup();
    const created = await createTemplateTab(tabManager);
    const createdHash = (await created.typingProof.exportProofV1('x')).fingerprint.hash;
    const { row, events } = await storedRowOf(internals, created);
    stored.events = events;
    // 復元に使う fingerprint は復元時の値。構成が変わっていれば、復元後の proof はそちらの hash を名乗る
    // (チェーンの root は作成時の値のままなので、検証器は root 不一致で落とす。#935 では直さない)
    internals.fingerprintComponents = { ...components, timezone: 'Asia/Tokyo' } as FingerprintComponents;

    const restored = await internals.restoreTabFromIndexedDB(row);
    const restoredHash = (await restored.typingProof.exportProofV1('x')).fingerprint.hash;

    expect(restoredHash).not.toBe(createdHash);
  });
});
