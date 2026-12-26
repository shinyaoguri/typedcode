/**
 * ステータスバーが読む 3 値 (#1080) を、タブの切り替えと非アクティブなタブでの確定でも従来の getStats と
 * 同じ時点で同じ値にすることのテスト。
 *
 * 表示 (ProofStatusDisplay) は `TabManager.getActiveProof()` の `getRecordingStatus()` を読む (main.ts)。読む契機は
 * `setOnProofChange` の通知 (どのタブの proof の変化でも来る。#521) とタブの切り替え (`setOnTabChange`) なので、
 * その各時点でアクティブな proof の `getRecordingStatus()` と `getStats()` の 3 値を並べて比べる。
 * Monaco / Turnstile / sessionStorage は node 環境に無いので境界だけスタブし、TypingProof は本物を使う
 * (TabManager.onProofChange.test.ts と同じ流儀)。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { computeHash } from '@typedcode/shared';
import type { FingerprintComponents, HumanAttestationEventData, RecordingStatus, TypingProof } from '@typedcode/shared';

vi.mock('monaco-editor', () => ({
  editor: {
    createModel: (content: string) => ({ getValue: () => content }),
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

vi.mock('../../../services/SessionStorageService.js', () => ({
  getSessionStorageService: () => ({
    getCurrentSessionId: () => null,
    isInitialized: () => false,
  }),
}));

vi.mock('../../../i18n/index.js', () => ({
  t: (key: string) => key,
}));

const { TabManager } = await import('../TabManager.js');
type TabState = import('../TabManager.js').TabState;

const components: FingerprintComponents = {
  userAgent: 'Mozilla/5.0 (TabManager Test)',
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

/** PoSW Web Worker のスタブ (TabManager.onTabCreated.test.ts と同じ流儀) */
class MockPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  // createPoswWorker が故障の観測 (#701) を付ける。このスタブは error を出さない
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

/** ある時点でアクティブな proof から読んだ新旧の値 */
interface Reading {
  activeTabId: string | null;
  status: RecordingStatus;
  stats: RecordingStatus;
}

/** 従来の取得 (`getStats()`) のうち、ステータスバーが読む 3 値 */
function statusFieldsOfGetStats(proof: TypingProof): RecordingStatus {
  const { totalEvents, currentHash, pendingCount } = proof.getStats();
  return { totalEvents, currentHash, pendingCount };
}

/** microtask とタイマーに積まれた通知を流し切る */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** タブを 2 つ作る。最初のタブ (a) がアクティブで、後から作ったタブ (b) は非アクティブのまま */
async function setup(): Promise<{
  tabManager: InstanceType<typeof TabManager>;
  a: TabState;
  b: TabState;
  readings: Reading[];
}> {
  const editor = { setModel: vi.fn(), saveViewState: vi.fn(() => null), restoreViewState: vi.fn() };
  const tabManager = new TabManager(editor as unknown as ConstructorParameters<typeof TabManager>[0]);
  // initialize() は sessionStorage / IndexedDB を読むので、fingerprint だけ直接入れる
  const internals = tabManager as unknown as {
    fingerprint: string;
    fingerprintComponents: FingerprintComponents;
  };
  internals.fingerprint = await computeHash(JSON.stringify(components));
  internals.fingerprintComponents = components;

  const readings: Reading[] = [];
  const read = (): void => {
    const proof = tabManager.getActiveProof();
    if (!proof) return;
    readings.push({
      activeTabId: tabManager.getActiveTab()?.id ?? null,
      status: proof.getRecordingStatus(),
      stats: statusFieldsOfGetStats(proof),
    });
  };
  tabManager.setOnProofChange(read);
  tabManager.setOnTabChange(read);

  const a = await tabManager.createTab('a.c', 'c', '', { sharedAttestation });
  const b = await tabManager.createTab('b.c', 'c', '', { sharedAttestation });
  if (!a || !b) throw new Error('createTab returned null');
  await flush();
  // タブ作成時の記録の通知はここでは関心外
  readings.length = 0;
  return { tabManager, a, b, readings };
}

describe('TabManager active proof status vs getStats (#1080)', () => {
  beforeEach(() => {
    vi.stubGlobal('Worker', MockPoswWorker);
    // 保存はデバウンス後に sessionStorage / IndexedDB へ書く。このテストの関心ではない
    vi.spyOn(TabManager.prototype, 'saveToStorage').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('reads the same three values as getStats from the newly active proof when the tab is switched', async () => {
    const { tabManager, a, b, readings } = await setup();
    await a.typingProof.recordPreExportAttestation({ ...sharedAttestation, action: 'export_proof' });
    await flush();
    readings.length = 0;

    await tabManager.switchTab(b.id);
    const atSwitch = readings.at(-1);

    expect(atSwitch?.activeTabId).toBe(b.id);
    expect(atSwitch?.status).toEqual(atSwitch?.stats);
  });

  it('reads the same three values as getStats from the active proof at every notification while an inactive tab commits', async () => {
    const { a, b, readings } = await setup();

    await b.typingProof.recordPreExportAttestation({ ...sharedAttestation, action: 'export_proof' });
    await flush();

    expect(readings.length).toBeGreaterThan(0);
    expect(readings.every((r) => r.activeTabId === a.id)).toBe(true);
    expect(readings.map((r) => r.status)).toEqual(readings.map((r) => r.stats));
  });
});
