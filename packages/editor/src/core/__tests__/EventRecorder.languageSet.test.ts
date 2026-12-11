/**
 * EventRecorder.recordLanguageSet (#935 / 受け入れ条件 d の記録側)。
 *
 * typing-proof@1 のタブの言語の変更は languageSet としてチェーンに載り、IndexedDB へ append される
 * (append は確定の通知を受ける CommittedEventAppender が行う = #877。ここでも TabManager と同じく配線する)。
 * legacy のタブでは何も記録しない (legacy の出力は変わらない)。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TypingProof } from '@typedcode/shared';
import type { FingerprintComponents } from '@typedcode/shared';
import type { TabManager } from '../../ui/tabs/TabManager.js';
import { handleWorkerRequest } from '../../workers/poswWorker.js';
import type { SessionStorageService } from '../../services/SessionStorageService.js';
import { CommittedEventAppender } from '../CommittedEventAppender.js';

const persistence = vi.hoisted(() => ({
  /** 確定の通知を受けた CommittedEventAppender が呼ぶ保存層の append (#877) */
  appendEvent: vi.fn(async (_tabId: string, _event: { type: string }) => {}),
  saveTabsToSessionStorage: vi.fn(),
}));

vi.mock('../EventPersistence.js', () => ({
  EventPersistence: class {
    saveTabsToSessionStorage = persistence.saveTabsToSessionStorage;
  },
}));

/** 初期化済みのセッションを装う保存層。append だけを数える */
const fakeSessionService = {
  isInitialized: () => true,
  getCurrentSessionId: () => 'session-1',
  appendEvent: (tabId: string, event: { type: string }) => persistence.appendEvent(tabId, event),
} as unknown as SessionStorageService;

vi.mock('../../i18n/index.js', () => ({
  t: (key: string) => key,
}));

const { EventRecorder } = await import('../EventRecorder.js');

const components = { userAgent: 'EventRecorder languageSet test', language: 'en' } as unknown as FingerprintComponents;

class InProcessPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  addEventListener(): void {}
  postMessage(message: Parameters<typeof handleWorkerRequest>[0]): void {
    void handleWorkerRequest(message).then((data) => this.onmessage?.({ data } as MessageEvent));
  }
  terminate(): void {}
}

async function setup(spec: 'legacy' | 'typing-proof@1') {
  const typingProof = new TypingProof();
  const worker = new InProcessPoswWorker() as unknown as Worker;
  if (spec === 'typing-proof@1') {
    await typingProof.initializeV1({
      mode: 'casual',
      fingerprintComponents: components,
      anchor: { type: 'none' },
      externalWorker: worker,
    });
    await typingProof.recordLanguageSet('c');
  } else {
    await typingProof.initialize('f'.repeat(64), components, worker);
  }
  const tab = { id: 'tab-1', typingProof };
  // TabManager.watchProofChanges と同じく、確定の通知の受け手を配線する (作成時の languageSet の後から数える)
  new CommittedEventAppender(() => fakeSessionService).watch(tab.id, typingProof);
  const tabManager = {
    getActiveTab: () => tab,
    getTab: (id: string) => (id === tab.id ? tab : undefined),
    getAllTabs: () => [tab],
    saveToStorage: vi.fn(),
  } as unknown as TabManager;
  const recorder = new EventRecorder({ tabManager, getLogViewer: () => null });
  recorder.setInitialized(true);
  return { typingProof, recorder };
}

const languagesOf = (typingProof: TypingProof): unknown[] =>
  typingProof.events
    .filter((event) => event.type === 'languageSet')
    .map((event) => (event.data as { language: string }).language);

describe('EventRecorder.recordLanguageSet (#935)', () => {
  beforeEach(() => {
    persistence.appendEvent.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('appends a languageSet event to a typing-proof@1 tab and persists it to IndexedDB', async () => {
    const { typingProof, recorder } = await setup('typing-proof@1');

    recorder.recordLanguageSet('tab-1', 'python');
    await vi.waitFor(() => expect(languagesOf(typingProof)).toEqual(['c', 'python']));

    await vi.waitFor(() =>
      expect(persistence.appendEvent.mock.calls.map(([, event]) => event.type)).toEqual(['languageSet'])
    );
  });

  it('records nothing for a legacy tab', async () => {
    const { typingProof, recorder } = await setup('legacy');
    const recordEvent = vi.spyOn(typingProof, 'recordEvent');

    recorder.recordLanguageSet('tab-1', 'python');
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(recordEvent).not.toHaveBeenCalled();
    expect(typingProof.events).toHaveLength(0);
    expect(persistence.appendEvent).not.toHaveBeenCalled();
  });
});
