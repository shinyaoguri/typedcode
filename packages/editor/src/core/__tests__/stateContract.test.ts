// @vitest-environment happy-dom
/**
 * 状態契約のうち DOM の 1 要素に閉じないもの (`html[data-app-state]` と dev フック `__tcTestSnapshot` の中身) のテスト (#433)。
 * E2E の `expectConsistent()` は snapshot と DOM の data-* を突き合わせるので、snapshot 側の表現
 * (表示順・拡張子込みの filename・タブ 0 本の表し方) をここで固定する。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { TypingProof, computeHash, type FingerprintComponents } from '@typedcode/shared';
import {
  buildTestSnapshot,
  getAppState,
  setAppState,
  setCapabilityContract,
  setSebContract,
  type SnapshotSource,
} from '../stateContract.js';
import { typeCountingProof } from './fixtures/typeCountingProof.js';

interface FakeTabInput {
  id: string;
  filename: string;
  language: string;
  content: string;
  totalEvents: number;
  pendingCount: number;
  currentHash: string | null;
  spec?: string;
  closed?: boolean;
}

function source(tabs: FakeTabInput[], activeId: string | null): SnapshotSource {
  const built = tabs.map((t) => ({
    id: t.id,
    filename: t.filename,
    language: t.language,
    closed: t.closed,
    model: { getValue: () => t.content },
    typingProof: {
      spec: t.spec ?? 'legacy',
      getRecordingStatus: () => ({
        totalEvents: t.totalEvents,
        pendingCount: t.pendingCount,
        currentHash: t.currentHash,
      }),
    },
  }));
  return {
    getAllTabs: () => built as unknown as ReturnType<SnapshotSource['getAllTabs']>,
    getActiveTab: () => built.find((t) => t.id === activeId) ?? null,
  };
}

describe('buildTestSnapshot', () => {
  it('lists tabs in display order with the full filename, content and proof stats', () => {
    const snapshot = buildTestSnapshot(
      source(
        [
          {
            id: 'b',
            filename: 'second',
            language: 'python',
            content: 'x = 1',
            totalEvents: 5,
            pendingCount: 1,
            currentHash: 'h2',
            spec: 'typing-proof@1',
            closed: true,
          },
          {
            id: 'a',
            filename: 'first',
            language: 'c',
            content: '',
            totalEvents: 1,
            pendingCount: 0,
            currentHash: null,
          },
        ],
        'a'
      ),
      'ready'
    );

    expect(snapshot).toEqual({
      appState: 'ready',
      activeTabId: 'a',
      tabs: [
        {
          id: 'b',
          filename: 'second.py',
          language: 'python',
          open: false,
          content: 'x = 1',
          totalEvents: 5,
          pendingCount: 1,
          currentHash: 'h2',
          proofSpec: 'typing-proof@1',
        },
        {
          id: 'a',
          filename: 'first.c',
          language: 'c',
          open: true,
          content: '',
          totalEvents: 1,
          pendingCount: 0,
          currentHash: null,
          proofSpec: 'legacy',
        },
      ],
    });
  });

  it.each(['legacy', 'typing-proof@1', 'typing-proof@2'])('reports the proof spec of a %s tab as it is', (spec) => {
    const tab = {
      id: 'a',
      filename: 'f',
      language: 'c',
      content: '',
      totalEvents: 0,
      pendingCount: 0,
      currentHash: null,
    };

    expect(buildTestSnapshot(source([{ ...tab, spec }], 'a'), 'ready').tabs[0]?.proofSpec).toBe(spec);
  });

  it('reports no active tab and no tabs before the tab manager exists', () => {
    expect(buildTestSnapshot(null, 'initializing')).toEqual({ appState: 'initializing', activeTabId: null, tabs: [] });
  });
});

// E2E は打鍵の後などに snapshot を何度も読むので、件数・待ち数・ハッシュは events を走査しない
// getRecordingStatus から取る (#1088)。値は従来の getStats と同じ
describe('buildTestSnapshot reading a TypingProof (#1088)', () => {
  const components: FingerprintComponents = {
    userAgent: 'Mozilla/5.0 (stateContract Test)',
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

  /** PoSW Web Worker のスタブ (EventRecorder.test.ts と同じ流儀)。PoSW の値はこのテストの関心ではない */
  class MockPoswWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;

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

  function sourceOf(typingProof: TypingProof): SnapshotSource {
    const tab = { id: 't', filename: 'a.c', language: 'c', model: { getValue: () => '' }, typingProof };
    return {
      getAllTabs: () => [tab] as unknown as ReturnType<SnapshotSource['getAllTabs']>,
      getActiveTab: () => tab,
    };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads the counters without calling getStats or reading the type of any recorded event', () => {
    const { proof, typeReads, getStatsCalls } = typeCountingProof(5_000);

    const snapshot = buildTestSnapshot(sourceOf(proof), 'ready');

    expect({
      totalEvents: snapshot.tabs[0]?.totalEvents,
      typeReads: typeReads(),
      getStatsCalls: getStatsCalls(),
    }).toEqual({ totalEvents: 5_000, typeReads: 0, getStatsCalls: 0 });
  });

  it('reports the same totalEvents, pendingCount and currentHash as getStats while an event waits for PoSW', async () => {
    vi.stubGlobal('Worker', MockPoswWorker);
    const proof = new TypingProof();
    await proof.initialize(await computeHash(JSON.stringify(components)), components);

    const recording = proof.recordEvent({ type: 'contentChange', data: 'a' });
    const [tab] = buildTestSnapshot(sourceOf(proof), 'ready').tabs;
    const { totalEvents, pendingCount, currentHash } = proof.getStats();
    await recording;

    expect(pendingCount).toBe(1);
    expect({ totalEvents: tab?.totalEvents, pendingCount: tab?.pendingCount, currentHash: tab?.currentHash }).toEqual({
      totalEvents,
      pendingCount,
      currentHash,
    });
  });
});

describe('app state attribute', () => {
  it('round-trips the app state through html[data-app-state]', () => {
    setAppState('gate');

    expect(document.documentElement.getAttribute('data-app-state')).toBe('gate');
    expect(getAppState()).toBe('gate');
  });
});

describe('capability attributes (#645)', () => {
  it('writes the three policy-driven capabilities as raw true/false on html', () => {
    setCapabilityContract({ screenshots: false, fullscreenTracking: true, preExportBestEffort: false });

    const html = document.documentElement;
    expect([
      html.getAttribute('data-cap-screenshots'),
      html.getAttribute('data-cap-fullscreen-tracking'),
      html.getAttribute('data-cap-pre-export-best-effort'),
    ]).toEqual(['false', 'true', 'false']);
  });
});

describe('SEB attributes (#1054)', () => {
  it.each([
    ['inside', false, 'hidden'],
    ['outside', true, 'shown'],
    ['off', true, 'shown'],
  ] as const)(
    'writes the SEB mode %s on html, and the page exits as shown only when allowed (%s)',
    (sebMode, allowsPageExits, pageExits) => {
      setSebContract(sebMode, allowsPageExits);

      const html = document.documentElement;
      expect([html.getAttribute('data-seb-mode'), html.getAttribute('data-page-exits')]).toEqual([sebMode, pageExits]);
    }
  );
});
