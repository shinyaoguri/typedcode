/**
 * 保存先によらず、同じ保存内容からは同じタブが戻る (#1187)。
 *
 * 1 つの保存内容 (tabs 行・events・sessionStorage の控え) を、リロード (sessionStorage V2)・閉じて再開 (IndexedDB)・
 * 閉じたタブの開き直しの 3 通りで読み、戻ったタブを保存した内容から決まる期待値と比べる。復元どうしを比べるだけだと、
 * 共通の手順が壊れたときに全部が同じ向きにずれて見えなくなるので、期待値は保存した側から作る。
 * 復元の前に、新しいタブの既定の仕様とブラウザの構成 (fingerprint) を変えておく。
 *
 * TabManager・TypingProof・保存層 (fake-indexeddb) は本物で、Monaco・Turnstile・PoSW Worker・署名サービスの生成だけ
 * スタブする。署名は、サービスへ渡した `recordTrimmed` (true なら以後の cp を送らない) と cp を見る。
 */

import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeHash, typingProofV1 } from '@typedcode/shared';
import type {
  CheckpointData,
  FingerprintComponents,
  HumanAttestationEventData,
  LightweightTabState,
  ProofWriterSpec,
  StoredEvent,
  StoredTabData,
} from '@typedcode/shared';
import { setStorageNamespace, tabsKey } from '../../../core/storageKeys.js';
import { unknownEdit } from '../../../editor/unknownEdit.js';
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

vi.mock('../TabVerificationUI.js', () => ({ performVerificationWithUI: vi.fn() }));

vi.mock('../../../i18n/index.js', () => ({ t: (key: string) => key }));

const spec = vi.hoisted(() => ({ next: 'typing-proof@2' as ProofWriterSpec }));
vi.mock('../../../config/proofSpec.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../config/proofSpec.js')>()),
  resolveNewTabProofSpec: () => spec.next,
}));

interface Signing {
  recordTrimmed: boolean;
  resumedFrom: CheckpointData[];
}
/** タブごとの、最後に付けた署名サービスへ渡したもの */
const signing = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../../../services/SignedCheckpointService.js', () => ({
  createSignedCheckpointServiceIfEnabled: (options: { tabId: string; recordTrimmed: boolean }) => {
    const given: Signing = { recordTrimmed: options.recordTrimmed, resumedFrom: [] };
    signing.set(options.tabId, given);
    return {
      restore: async (checkpoints: CheckpointData[]) => {
        given.resumedFrom = checkpoints;
      },
      handleNewCheckpoint: () => {},
      retryPendingSignatures: () => {},
      dispose: () => {},
    };
  },
}));

const { TabManager } = await import('../TabManager.js');
type Manager = InstanceType<typeof TabManager>;
type Tab = NonNullable<ReturnType<Manager['getTab']>>;

const SPECS: readonly ProofWriterSpec[] = ['legacy', 'typing-proof@2'];
const PATHS = ['sessionStorage', 'IndexedDB', 'closed tab'] as const;
type RestorePath = (typeof PATHS)[number];

const components = { userAgent: 'restore paths test', language: 'en', timezone: 'UTC' } as FingerprintComponents;
const changedComponents = { ...components, timezone: 'Asia/Tokyo' } as FingerprintComponents;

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
    const { requestId, iterations } = message;
    const data = { type: 'posw-result', requestId, iterations, nonce: 'n', intermediateHash: 'h', computeTimeMs: 1 };
    queueMicrotask(() => this.onmessage?.({ data } as MessageEvent));
  }
  terminate(): void {}
}

interface Internals {
  fingerprint: string;
  fingerprintComponents: FingerprintComponents;
  buildStoredTabData: (...args: unknown[]) => StoredTabData;
}

async function newTabManager(fingerprintComponents: FingerprintComponents): Promise<Manager> {
  const editor = { setModel: vi.fn(), saveViewState: vi.fn(() => null), restoreViewState: vi.fn() };
  const tabManager = new TabManager(editor as unknown as ConstructorParameters<typeof TabManager>[0]);
  // initialize() は復元まで行うので、fingerprint だけ直接入れる
  const internals = tabManager as unknown as Internals;
  internals.fingerprint = await computeHash(JSON.stringify(fingerprintComponents));
  internals.fingerprintComponents = fingerprintComponents;
  return tabManager;
}

/** 1 つのタブの保存内容。`row` と `snapshot` は同じ瞬間の tabs 行と sessionStorage の控え */
interface SavedTab {
  row: StoredTabData;
  events: StoredEvent[];
  snapshot: LightweightTabState;
}

const TYPED = 'abcde';

/** `tabSpec` のタブに `TYPED` を 1 文字ずつ打って保存したもの。チェックポイントは先頭と末尾のイベントに置く */
async function saveTypedTab(tabSpec: ProofWriterSpec): Promise<SavedTab> {
  spec.next = tabSpec;
  const tabManager = await newTabManager(components);
  const tab = (await tabManager.createTab('a.c', 'c', '', { sharedAttestation }))!;
  const proof = tab.typingProof;
  for (const [offset, data] of [...TYPED].entries()) {
    const edit = unknownEdit(proof.nextEditGroup());
    await proof.recordEvent({
      type: 'contentChange',
      inputType: 'insertText',
      data,
      rangeOffset: offset,
      rangeLength: 0,
      edit,
    });
  }
  await tabManager.whenEventsAppended(tab.id);

  const { events } = proof;
  const checkpoints = [events[0]!, events.at(-1)!].map(({ sequence, hash, timestamp }) => ({
    eventIndex: sequence,
    hash,
    timestamp,
    contentHash: 'c'.repeat(64),
  }));
  const row = (tabManager as unknown as Internals).buildStoredTabData(tab.id, tab, 'unset', TYPED, {
    ...proof.serializeState(),
    checkpoints,
  });
  const snapshot: LightweightTabState = {
    id: tab.id,
    filename: tab.filename,
    language: tab.language,
    content: TYPED,
    proofState: { ...proof.serializeLightweightState(), checkpoints },
    createdAt: tab.createdAt,
    verificationState: tab.verificationState,
    verificationDetails: tab.verificationDetails,
  };
  return structuredClone({ row, events, snapshot });
}

function withContent(saved: SavedTab, content: string): SavedTab {
  return { ...saved, row: { ...saved.row, content }, snapshot: { ...saved.snapshot, content } };
}

/** 'c' を打ったイベントの行だけが無い保存内容 (末尾から 3 番目) */
function withoutOneEvent(saved: SavedTab): SavedTab {
  const missing = saved.events.length - 3;
  return { ...saved, events: saved.events.filter((event) => event.sequence !== missing) };
}

let service: SessionStorageService | null = null;

/** 保存内容だけがある、まっさらな端末にする */
async function seed(path: RestorePath, saved: SavedTab): Promise<void> {
  service?.close();
  globalThis.indexedDB = new IDBFactory();
  sessionStorage.clear();
  service = await initSessionStorageService();
  const { sessionId } = await service.createSession();
  const closed = path === 'closed tab' ? { archived: true, archivedAt: 1 } : {};
  await service.saveTab({ ...saved.row, sessionId, ...closed });
  for (const event of saved.events) await service.appendEvent(saved.row.id, event);
  if (path !== 'sessionStorage') return;
  const id = saved.row.id;
  sessionStorage.setItem(
    tabsKey(),
    JSON.stringify({
      version: 2,
      activeTabId: id,
      tabOrder: [id],
      tabSwitches: [],
      sessionId,
      tabs: { [id]: saved.snapshot },
    })
  );
}

/** 読み込み直したページ (構成の変わったブラウザ) が、`path` から戻したタブ */
async function restore(path: RestorePath, tabId: string): Promise<{ tabManager: Manager; tab: Tab }> {
  if (path !== 'sessionStorage') sessionStorage.clear();
  const tabManager = await newTabManager(changedComponents);
  if (path === 'closed tab') await tabManager.reopenArchivedTab(tabId);
  else await tabManager.loadFromStorage();
  const tab = tabManager.getTab(tabId);
  if (!tab) throw new Error(`the tab did not come back from ${path}`);
  return { tabManager, tab };
}

function outcomeOf(tab: Tab) {
  const { signedCheckpointService, typingProof, unprovenContents, model, ...shown } = tab;
  return {
    shown,
    spec: typingProof.spec,
    fingerprint: typingProof.serializeState().fingerprint,
    chain: typingProof.events.map((event) => event.hash),
    content: model.getValue(),
    unproven: unprovenContents?.map(({ content, reason, chainContentLength, chainEventCount }) => ({
      content,
      reason: reason ?? 'pending-events',
      chainContentLength,
      chainEventCount,
    })),
    signing: signedCheckpointService ? signing.get(tab.id) : null,
  };
}
type Outcome = ReturnType<typeof outcomeOf>;

/** 保存したとおりに戻ったタブ。`changes` は、途切れた記録で変わる所 */
function expectedOutcome(saved: SavedTab, tabSpec: ProofWriterSpec, changes: Partial<Outcome> = {}): Outcome {
  const hash =
    tabSpec === 'legacy' ? expect.stringMatching(/^[0-9a-f]{64}$/) : typingProofV1.computeFingerprintHashV1(components);
  const { id, filename, language, createdAt, verificationState, verificationDetails } = saved.row;
  return {
    shown: { id, filename, language, createdAt, verificationState, verificationDetails, closed: false },
    spec: tabSpec,
    fingerprint: { hash, components },
    chain: saved.events.map((event) => event.hash),
    content: TYPED,
    unproven: [],
    signing: { recordTrimmed: false, resumedFrom: saved.row.checkpoints },
    ...changes,
  };
}

/** `withoutOneEvent` の保存内容から戻ったタブ: 飛びの手前 ('ab' まで) の記録になり、元の content を控えに残す */
function trimmedOutcome(complete: SavedTab, tabSpec: ProofWriterSpec): Outcome {
  const kept = complete.events.slice(0, complete.events.length - 3);
  return expectedOutcome(complete, tabSpec, {
    chain: kept.map((event) => event.hash),
    content: 'ab',
    unproven: [{ content: TYPED, reason: 'sequence-gap', chainContentLength: 2, chainEventCount: kept.length }],
    signing: { recordTrimmed: true, resumedFrom: [complete.row.checkpoints![0]!] },
  });
}

function fromEveryPath(outcome: Outcome): Record<RestorePath, Outcome> {
  return { sessionStorage: outcome, IndexedDB: outcome, 'closed tab': outcome };
}

describe('restoring the same saved tab by a reload, from IndexedDB and as a reopened closed tab (#1187)', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    setStorageNamespace('');
    signing.clear();
    const items = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
      clear: () => items.clear(),
    });
    vi.stubGlobal('Worker', MockPoswWorker);
    // デバウンス保存を走らせない。保存は `flushToIndexedDB` を呼んだときだけ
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

  it('logs that the saved tabs are not valid JSON without the text of the saved tabs (#1337)', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    sessionStorage.setItem(tabsKey(), '{"content": himitsu}');
    const tabManager = await newTabManager(components);

    expect(await tabManager.loadFromStorage()).toBe(false);

    expect(consoleError).toHaveBeenCalledOnce();
    expect(consoleError.mock.calls.flat().map(String).join(' ')).not.toContain('himitsu');
  });

  /** 保存内容を 3 通りで読んだ結果。新しいタブの既定は、保存したタブと違う仕様にしておく */
  async function restoreFromEveryPath(saved: SavedTab, tabSpec: ProofWriterSpec) {
    spec.next = tabSpec === 'typing-proof@2' ? 'legacy' : 'typing-proof@2';
    const outcomes: Partial<Record<RestorePath, Outcome>> = {};
    for (const path of PATHS) {
      await seed(path, saved);
      outcomes[path] = outcomeOf((await restore(path, saved.row.id)).tab);
    }
    return outcomes;
  }

  it.each(SPECS)('brings a complete %s tab back as it was saved, whichever way it is read', async (tabSpec) => {
    const saved = await saveTypedTab(tabSpec);

    const outcomes = await restoreFromEveryPath(saved, tabSpec);

    expect(outcomes).toEqual(fromEveryPath(expectedOutcome(saved, tabSpec)));
  });

  it.each(SPECS)(
    'puts the proven code in the buffer of a %s tab whose last keystrokes never reached the chain, and keeps signing',
    async (tabSpec) => {
      const saved = await saveTypedTab(tabSpec);
      const ahead = `${TYPED}fgh`;

      const outcomes = await restoreFromEveryPath(withContent(saved, ahead), tabSpec);

      const unproven = [
        {
          content: ahead,
          reason: 'pending-events' as const,
          chainContentLength: 5,
          chainEventCount: saved.events.length,
        },
      ];
      expect(outcomes).toEqual(fromEveryPath(expectedOutcome(saved, tabSpec, { unproven })));
    }
  );

  it.each(SPECS)(
    'cuts a %s tab at the missing event, keeps the saved code aside and stops signing, whichever way it is read',
    async (tabSpec) => {
      const complete = await saveTypedTab(tabSpec);

      const outcomes = await restoreFromEveryPath(withoutOneEvent(complete), tabSpec);

      expect(outcomes).toEqual(fromEveryPath(trimmedOutcome(complete, tabSpec)));
    }
  );

  it.each(PATHS)(
    'still does not sign a cut tab the second time it comes back from %s, when the missing event is no longer visible',
    async (path) => {
      const complete = await saveTypedTab('typing-proof@2');
      await seed(path, withoutOneEvent(complete));
      const { tabManager, tab } = await restore(path, complete.row.id);
      await tabManager.flushToIndexedDB();
      if (path === 'closed tab') {
        tabManager.deleteTab(tab.id);
        await tabManager.whenTabsRetired();
      }

      const again = await restore(path, tab.id);

      expect(outcomeOf(again.tab)).toEqual(trimmedOutcome(complete, 'typing-proof@2'));
    }
  );

  it.each(SPECS)('never changes the spec of a %s tab over a reload, a reopening and a resume', async (tabSpec) => {
    const saved = await saveTypedTab(tabSpec);
    const tabId = saved.row.id;
    spec.next = tabSpec === 'typing-proof@2' ? 'legacy' : 'typing-proof@2';
    await seed('sessionStorage', saved);

    const reloaded = await restore('sessionStorage', tabId);
    reloaded.tabManager.deleteTab(tabId);
    await reloaded.tabManager.whenTabsRetired();
    const reopened = await restore('closed tab', tabId);
    const resumed = await restore('IndexedDB', tabId);

    const specs = [reloaded, reopened, resumed].map(({ tab }) => tab.typingProof.spec);
    expect(specs).toEqual([tabSpec, tabSpec, tabSpec]);
    // legacy の行は仕様の項目を持たない (旧い保存と同じ形) まま書き直される
    expect((await service!.getTab(tabId))?.spec).toBe(tabSpec === 'legacy' ? undefined : tabSpec);
  });

  describe('a tab recorded with typing-proof@1, which is no longer read (#1403)', () => {
    /** beta の editor が書いた行。仕様の項目だけが違い、残りの形は typing-proof@2 と同じ */
    async function saveRetiredTab(): Promise<SavedTab> {
      const saved = await saveTypedTab('typing-proof@2');
      const { typingProofV2: context, ...row } = saved.row;
      const { typingProofV2: _context, ...proofState } = saved.snapshot.proofState;
      const retired = { spec: 'typing-proof@1' as ProofWriterSpec, typingProofV1: context };
      return {
        ...saved,
        row: { ...row, ...retired },
        snapshot: { ...saved.snapshot, proofState: { ...proofState, ...retired } },
      };
    }
    const KEPT = { content: TYPED, reason: 'retired-spec', chainContentLength: 0, chainEventCount: 0 };

    it.each(PATHS)(
      'starts empty with a new record and hands its code over when it comes back from %s',
      async (path) => {
        const saved = await saveRetiredTab();
        await seed(path, saved);

        const { tabManager, tab } = await restore(path, saved.row.id);
        await tabManager.whenEventsAppended(tab.id);

        const { id, filename, language, createdAt } = saved.row;
        expect(outcomeOf(tab)).toMatchObject({
          shown: { id, filename, language, createdAt },
          spec: 'typing-proof@2',
          content: '',
          unproven: [KEPT],
          signing: { recordTrimmed: true, resumedFrom: [] },
        });
        expect(tab.typingProof.events.map((event) => event.type)).toEqual(['languageSet']);
        expect(tabManager.takeRestoreDivergences()).toEqual([
          { tabId: id, filename, language, original: TYPED, chainContent: '', reason: 'retired-spec' },
        ]);
        const [stored] = await service!.getUnprovenContents(id);
        expect(stored).toMatchObject({ content: TYPED, truncatedEvents: saved.events });
      }
    );

    it.each(PATHS)(
      'continues the new record, still with the old code at hand, on the way back from %s',
      async (path) => {
        const saved = await saveRetiredTab();
        await seed(path, saved);
        const { tabManager, tab } = await restore(path, saved.row.id);
        await tabManager.flushToIndexedDB();
        if (path === 'closed tab') {
          tabManager.deleteTab(tab.id);
          await tabManager.whenTabsRetired();
        }

        const again = await restore(path, tab.id);

        expect(outcomeOf(again.tab)).toMatchObject({
          spec: 'typing-proof@2',
          chain: tab.typingProof.events.map((event) => event.hash),
          unproven: [KEPT],
          signing: { recordTrimmed: true },
        });
        expect(again.tabManager.takeRestoreDivergences()).toEqual([]);
      }
    );

    it('can still record after the page was lost before the new record was saved', async () => {
      const saved = await saveRetiredTab();
      await seed('IndexedDB', saved);
      const lost = await restore('IndexedDB', saved.row.id);
      await lost.tabManager.whenEventsAppended(saved.row.id);

      const { tabManager, tab } = await restore('IndexedDB', saved.row.id);
      await tabManager.whenEventsAppended(tab.id);

      expect(tabManager.takeRestoreDivergences().map(({ original }) => original)).toEqual([TYPED]);
      const storedChain = (await service!.getEvents(tab.id)).map((event) => event.hash);
      expect(storedChain).toEqual(tab.typingProof.events.map((event) => event.hash));
    });

    it('says nothing about a tab that had no code', async () => {
      const saved = withContent(await saveRetiredTab(), '');
      await seed('IndexedDB', saved);

      expect((await restore('IndexedDB', saved.row.id)).tabManager.takeRestoreDivergences()).toEqual([]);
    });

    it('leaves a tab of a spec it does not know untouched instead of starting it over', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { row, ...saved } = await saveRetiredTab();
      await seed('IndexedDB', { ...saved, row: { ...row, spec: 'typing-proof@9' as ProofWriterSpec } });

      await expect(restore('IndexedDB', row.id)).rejects.toThrow('did not come back');

      expect(await service!.getEvents(row.id)).toEqual(saved.events);
      expect(await service!.getUnprovenContents(row.id)).toEqual([]);
    });
  });
});
