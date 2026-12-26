/**
 * TabManager.reorderTab のテスト (#931)。
 *
 * タブの並び (tabOrder) は保存・復元・export の順序になる。範囲外や同じ位置の要求で並びを壊さないこと、
 * 動かしたときだけ保存して描き直しを通知することを確かめる。
 * Monaco / Turnstile / IndexedDB は node 環境に無いので境界だけスタブし、TypingProof は本物を使う
 * (TabManager.onTabCreated.test.ts と同じ流儀)。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeHash } from '@typedcode/shared';
import type { FingerprintComponents, HumanAttestationEventData } from '@typedcode/shared';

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

/** PoSW Web Worker のスタブ (EventRecorder.test.ts と同じ流儀) */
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

let saveToStorage: ReturnType<typeof vi.spyOn>;

/** a.c / b.c / c.c の 3 タブを持つ TabManager */
async function setup() {
  const editor = { setModel: vi.fn(), saveViewState: vi.fn(() => null), restoreViewState: vi.fn() };
  const tabManager = new TabManager(editor as unknown as ConstructorParameters<typeof TabManager>[0]);
  const internals = tabManager as unknown as { fingerprint: string; fingerprintComponents: FingerprintComponents };
  internals.fingerprint = await computeHash(JSON.stringify(components));
  internals.fingerprintComponents = components;
  for (const name of ['a.c', 'b.c', 'c.c']) {
    await tabManager.createTab(name, 'c', '', { sharedAttestation });
  }
  const onUpdate = vi.fn();
  tabManager.setOnTabUpdate(onUpdate);
  saveToStorage.mockClear();
  const names = (): string[] => tabManager.getAllTabs().map((t) => t.filename);
  return { tabManager, onUpdate, names };
}

beforeEach(() => {
  vi.stubGlobal('Worker', MockPoswWorker);
  saveToStorage = vi.spyOn(TabManager.prototype, 'saveToStorage').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('TabManager.reorderTab', () => {
  it('moves a tab forward and backward in getAllTabs order', async () => {
    const { tabManager, names } = await setup();

    expect(tabManager.reorderTab(0, 2)).toBe(true);
    expect(names()).toEqual(['b.c', 'c.c', 'a.c']);

    expect(tabManager.reorderTab(2, 0)).toBe(true);
    expect(names()).toEqual(['a.c', 'b.c', 'c.c']);
  });

  it('saves the new order and notifies the tab update listener once per move', async () => {
    const { tabManager, onUpdate } = await setup();

    tabManager.reorderTab(1, 0);

    expect(saveToStorage).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledWith(tabManager.getActiveTab());
  });

  it.each([
    ['a negative source', -1, 0],
    ['a source past the end', 3, 0],
    ['a negative target', 0, -1],
    ['a target past the end', 0, 3],
    ['the same position', 1, 1],
  ])('rejects %s without changing, saving or notifying', async (_label, from, to) => {
    const { tabManager, onUpdate, names } = await setup();

    expect(tabManager.reorderTab(from, to)).toBe(false);

    expect(names()).toEqual(['a.c', 'b.c', 'c.c']);
    expect(saveToStorage).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
  });
});
