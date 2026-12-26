/**
 * タブの記録の仕様 (#935 / 受け入れ条件 a)。
 *
 * - 作成時に決めた仕様は保存に載り、復元 (IndexedDB の行) で同じ仕様のまま続く
 * - 仕様の項目が無い旧い行は legacy として復元する (今の既定・dev の上書きが新仕様でも上げない)
 * - typing-proof@2 のタブは作成直後に言語の決定 (languageSet) を記録する。legacy のタブは記録しない
 * - 復元は保存に載せた作成時の fingerprint を使う (#944)。復元時にブラウザの構成が変わっていても、復元して追記した
 *   proof が full の検証を通る。作成時の fingerprint を持たない旧い保存は、従来どおり復元時の値で復元する
 * Monaco / Turnstile / IndexedDB は node 環境に無いので境界だけスタブし、TypingProof は本物を使う。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS, computeHash, verifyProofBySpec } from '@typedcode/shared';
import type {
  ExportedProof,
  ExportedProofV2,
  FingerprintComponents,
  SpecVerificationContext,
  StoredEvent,
  StoredTabData,
  TypingProof,
} from '@typedcode/shared';
import { unknownEdit } from '../../../editor/unknownEdit.js';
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

const spec = vi.hoisted(() => ({ next: 'legacy' as 'legacy' | 'typing-proof@2' }));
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

/** 作成と復元のあいだにブラウザの構成 (タイムゾーン) が変わった fingerprint (#944) */
const changedComponents = { ...components, timezone: 'Asia/Tokyo', timezoneOffset: -540 } as FingerprintComponents;

/** verify-cli と同じ入口 (`verifyProofBySpec`) の full。鍵を使わない proof なので信頼は空でよい */
const fullContext: SpecVerificationContext = {
  mode: 'full',
  trust: {
    checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
    checkpointKeys: [],
    examAuthorityKeys: [],
  },
  evaluationTime: '2026-12-07T00:00:00.000Z',
};

/** 本物の PoSW Worker と同じ計算をその場で返す Worker */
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
  tabs: Map<string, { typingProof: TypingProof }>;
  restoreTabFromIndexedDB: (row: StoredTabData) => Promise<{ typingProof: TypingProof }>;
}

/** 起動時に集めた fingerprint を持つ TabManager (fingerprint の hash は editor と同じく components の JSON の hash) */
async function setup(fingerprintComponents: FingerprintComponents = components) {
  const editor = { setModel: vi.fn(), saveViewState: vi.fn(() => null), restoreViewState: vi.fn() };
  const tabManager = new TabManager(editor as unknown as ConstructorParameters<typeof TabManager>[0]);
  const internals = tabManager as unknown as TabManagerInternals;
  internals.fingerprint = await computeHash(JSON.stringify(fingerprintComponents));
  internals.fingerprintComponents = fingerprintComponents;
  return { tabManager, internals };
}

/** 保存の形をリロード越しに通す (sessionStorage は JSON、IndexedDB は structured clone) */
function throughJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

type RestorePath = 'IndexedDB' | 'sessionStorage V2' | 'sessionStorage V1';
const restorePaths: RestorePath[] = ['IndexedDB', 'sessionStorage V2', 'sessionStorage V1'];

/**
 * 作ったタブを、別の TabManager (`fresh`。リロード後) で 3 つの復元経路のどれかから戻す。
 * `dropFingerprint` は #944 より前に保存した状態 (作成時の fingerprint を持たない) を作る
 */
async function restoreThrough(
  path: RestorePath,
  created: Awaited<ReturnType<typeof createTemplateTab>>,
  fresh: TabManagerInternals,
  options: { dropFingerprint?: boolean } = {}
): Promise<TypingProof> {
  const strip = <T extends { fingerprint?: unknown }>(state: T): T => {
    if (!options.dropFingerprint) return state;
    const { fingerprint: _dropped, ...rest } = state;
    return rest as T;
  };
  const full = created.typingProof.serializeState();
  if (path === 'IndexedDB') {
    const row = fresh.buildStoredTabData(created.id, created, 'session-1', '', full);
    stored.events = structuredClone(full.events);
    return (await fresh.restoreTabFromIndexedDB(strip(structuredClone(row)))).typingProof;
  }
  const base = { id: created.id, filename: 'a.c', language: 'c', content: '', createdAt: created.createdAt };
  if (path === 'sessionStorage V2') {
    stored.events = throughJson(full.events);
    const proofState = strip(throughJson(created.typingProof.serializeLightweightState()));
    await fresh.loadFromStorageV2({
      tabOrder: [created.id],
      activeTabId: created.id,
      sessionId: 'session-1',
      tabSwitches: [],
      tabs: { [created.id]: { ...base, proofState } },
    });
  } else {
    await fresh.loadFromStorageV1({
      tabOrder: [created.id],
      activeTabId: created.id,
      tabs: { [created.id]: { ...base, proofState: strip(throughJson(full)) } },
    });
  }
  const restored = fresh.tabs.get(created.id)?.typingProof;
  if (!restored) throw new Error(`tab was not restored through ${path}`);
  return restored;
}

/** 復元したタブに打鍵を 1 つ追記する */
async function typeAfterRestore(proof: TypingProof): Promise<void> {
  await proof.recordEvent({
    type: 'contentChange',
    inputType: 'insertText',
    data: 'a',
    rangeOffset: 0,
    rangeLength: 0,
    ...(proof.spec === 'legacy' ? {} : { edit: unknownEdit(proof.nextEditGroup()) }),
  });
  await proof.waitForQueueDrain();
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
    expect('typingProofV2' in row).toBe(false);
  });

  it('records languageSet for a typing-proof@2 tab and stores its spec and context', async () => {
    spec.next = 'typing-proof@2';
    const { tabManager, internals } = await setup();
    const tab = await createTemplateTab(tabManager);

    const { row, events } = await storedRowOf(internals, tab);

    expect(tab.typingProof.spec).toBe('typing-proof@2');
    expect(eventTypes(events)).toEqual(['languageSet']);
    expect(row.spec).toBe('typing-proof@2');
    expect(row.typingProofV2?.anchor.type).toBe('none');
  });

  it('keeps recording as typing-proof@2 after a reload, even when the default has since changed', async () => {
    spec.next = 'typing-proof@2';
    const { tabManager, internals } = await setup();
    const { row, events } = await storedRowOf(internals, await createTemplateTab(tabManager));
    stored.events = events;
    spec.next = 'legacy';

    const restored = await internals.restoreTabFromIndexedDB(row);

    expect(restored.typingProof.spec).toBe('typing-proof@2');
    await expect(restored.typingProof.recordLanguageSet('python')).resolves.toBeDefined();
  });

  it('keeps recording as typing-proof@2 when the sessionStorage V2 (lightweight) state is reloaded', async () => {
    spec.next = 'typing-proof@2';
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

    expect(fresh.tabs.get(created.id)?.typingProof.spec).toBe('typing-proof@2');
  });

  it('keeps recording as typing-proof@2 when the sessionStorage V1 (full) state is reloaded', async () => {
    spec.next = 'typing-proof@2';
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

    expect(fresh.tabs.get(created.id)?.typingProof.spec).toBe('typing-proof@2');
  });

  it('restores a row without a spec field as legacy and does not upgrade it', async () => {
    const { tabManager, internals } = await setup();
    const { row, events } = await storedRowOf(internals, await createTemplateTab(tabManager));
    stored.events = events;
    spec.next = 'typing-proof@2';

    const restored = await internals.restoreTabFromIndexedDB(row);

    expect(restored.typingProof.spec).toBe('legacy');
  });

  it.each(restorePaths)(
    'a typing-proof@2 tab restored through %s after the fingerprint changed still passes full verification',
    async (path) => {
      spec.next = 'typing-proof@2';
      const { tabManager } = await setup();
      const created = await createTemplateTab(tabManager);
      // リロードのあいだにタイムゾーンが変わった (#944)。root は作成時の fingerprintHash に束縛されている
      const fresh = (await setup(changedComponents)).internals;

      const restored = await restoreThrough(path, created, fresh);
      await typeAfterRestore(restored);
      const result = await verifyProofBySpec(throughJson(await restored.exportProofV2('a')), fullContext);

      expect([result.integrity, result.checks.root.status]).toEqual(['proven', 'pass']);
    }
  );

  it.each(restorePaths)(
    'a legacy tab restored through %s after the fingerprint changed names the creation-time fingerprint',
    async (path) => {
      const { tabManager, internals } = await setup();
      const created = await createTemplateTab(tabManager);
      const fresh = (await setup(changedComponents)).internals;

      const restored = await restoreThrough(path, created, fresh);
      await typeAfterRestore(restored);
      const proof: ExportedProof = throughJson(await restored.exportProof('a'));

      expect([proof.fingerprint.hash, proof.fingerprint.components.timezone]).toEqual([internals.fingerprint, 'UTC']);
    }
  );

  it.each(['legacy', 'typing-proof@2'] as const)(
    'restores a %s state saved without the creation-time fingerprint with the restore-time one, as before #944',
    async (tabSpec) => {
      spec.next = tabSpec;
      const { tabManager } = await setup();
      const created = await createTemplateTab(tabManager);
      const fresh = (await setup(changedComponents)).internals;

      const restored = await restoreThrough('IndexedDB', created, fresh, { dropFingerprint: true });
      const named: ExportedProof | ExportedProofV2 =
        tabSpec === 'legacy' ? await restored.exportProof('') : await restored.exportProofV2('');

      expect([restored.spec, named.fingerprint.components.timezone]).toEqual([tabSpec, 'Asia/Tokyo']);
    }
  );
});
