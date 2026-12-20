/**
 * EventRecorder が、全タブに同じ形で配るイベントを typing-proof@2 のタブにも記録できること (#1175)。
 *
 * typing-proof@2 の `environmentProbe` は `trigger` と `status` を必ず持ち、無いと記録の入口が拒む。起動時の 1 回の
 * 記録は全タブへ同じ形で流れるので、@2 のタブにだけ 2 項目を足す。ほかの仕様のタブの記録は変えない。
 */

import { describe, expect, it, vi } from 'vitest';
import { TypingProof } from '@typedcode/shared';
import type { EnvironmentProbeData, FingerprintComponents, ProofWriterSpec, RecordEventInput } from '@typedcode/shared';
import type { TabManager } from '../../ui/tabs/TabManager.js';
import { handleWorkerRequest } from '../../workers/poswWorker.js';

vi.mock('../EventPersistence.js', () => ({
  EventPersistence: class {
    saveTabsToSessionStorage(): void {}
  },
}));
vi.mock('../../i18n/index.js', () => ({ t: (key: string) => key }));

const { EventRecorder } = await import('../EventRecorder.js');

const components = { userAgent: 'EventRecorder v2 test', language: 'en' } as unknown as FingerprintComponents;
const NONE = { type: 'none' } as const;
const PROBE: EnvironmentProbeData = { webdriver: false, automationGlobals: ['__playwright'], editorAssist: null };

class InProcessPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage(message: Parameters<typeof handleWorkerRequest>[0]): void {
    void handleWorkerRequest(message).then((data) => this.onmessage?.({ data } as MessageEvent));
  }
  terminate(): void {}
}

async function proofOf(spec: ProofWriterSpec): Promise<TypingProof> {
  const proof = new TypingProof();
  const externalWorker = new InProcessPoswWorker() as unknown as Worker;
  switch (spec) {
    case 'legacy':
      await proof.initialize('f'.repeat(64), components, externalWorker);
      break;
    case 'typing-proof@1':
      await proof.initializeV1({ mode: 'casual', fingerprintComponents: components, anchor: NONE, externalWorker });
      break;
    case 'typing-proof@2':
      await proof.initializeV2({ mode: 'casual', fingerprintComponents: components, anchor: NONE });
      break;
  }
  return proof;
}

async function setup(specs: ProofWriterSpec[], probeEnvironment?: () => RecordEventInput) {
  const tabs = await Promise.all(specs.map(async (spec) => ({ id: spec, typingProof: await proofOf(spec) })));
  const tabManager = {
    getActiveTab: () => tabs[0],
    getTab: (id: string) => tabs.find((tab) => tab.id === id),
    getAllTabs: () => tabs,
  } as unknown as TabManager;
  const recorder = new EventRecorder({ tabManager, getLogViewer: () => null, probeEnvironment });
  recorder.setInitialized(true);
  return {
    recorder,
    tabs,
    addTab: async (spec: ProofWriterSpec) => ({ id: 'late', typingProof: await proofOf(spec) }),
  };
}

const probeEvent = (): RecordEventInput => ({ type: 'environmentProbe', data: structuredClone(PROBE) });
const dataOf = (proof: TypingProof): unknown[] => proof.events.map((event) => event.data);

describe('EventRecorder with typing-proof@2 tabs (#1175)', () => {
  it('records the startup environment probe into every tab, with trigger and status only for typing-proof@2', async () => {
    const { recorder, tabs } = await setup(['legacy', 'typing-proof@1', 'typing-proof@2']);

    await recorder.recordToAllTabs(probeEvent());

    expect(tabs.map((tab) => dataOf(tab.typingProof))).toEqual([
      [PROBE],
      [PROBE],
      [{ ...PROBE, trigger: 'start', status: 'ok' }],
    ]);
  });

  it('replays the startup environment probe into a typing-proof@2 tab created later', async () => {
    const { recorder, addTab } = await setup(['typing-proof@1']);
    await recorder.recordToAllTabs(probeEvent());

    const late = await addTab('typing-proof@2');
    await recorder.recordSessionSnapshotTo(late as never);

    expect(dataOf(late.typingProof)).toEqual([{ ...PROBE, trigger: 'start', status: 'ok' }]);
  });

  it('keeps the trigger and status that the probe carries for typing-proof@2, and drops them for the other tabs', async () => {
    const { recorder, tabs } = await setup(['legacy', 'typing-proof@1', 'typing-proof@2']);
    const measured = { ...PROBE, trigger: 'resume', status: 'failed' } as const;

    await recorder.recordToAllTabs({ type: 'environmentProbe', data: measured });

    expect(tabs.map((tab) => dataOf(tab.typingProof))).toEqual([[PROBE], [PROBE], [measured]]);
  });

  it('measures the environment again for a typing-proof@2 tab created later, but not for a typing-proof@1 tab', async () => {
    const measured = { ...PROBE, webdriver: true, trigger: 'start', status: 'ok' } as const;
    const { recorder, addTab } = await setup(['typing-proof@1'], () => ({ type: 'environmentProbe', data: measured }));
    await recorder.recordToAllTabs({ ...probeEvent(), data: { ...PROBE, trigger: 'resume', status: 'ok' } as never });

    const late = [await addTab('typing-proof@1'), await addTab('typing-proof@2')];
    for (const tab of late) await recorder.recordSessionSnapshotTo(tab as never);

    expect(late.map((tab) => dataOf(tab.typingProof))).toEqual([[PROBE], [measured]]);
  });

  it('records a capture failure and a later environment probe into typing-proof@2 tabs only', async () => {
    const { recorder, tabs } = await setup(['legacy', 'typing-proof@1', 'typing-proof@2']);
    const failure = { captureType: 'periodic', reason: 'frame-unavailable' } as const;
    const probe = { ...PROBE, trigger: 'visible', status: 'ok' } as const;

    await recorder.recordToV2Tabs({ type: 'screenshotFailed', data: failure });
    // ほかの仕様の記録の入口も受け付けるイベント。配る先の絞り込みが無ければ、ほかのタブにも残る
    await recorder.recordToV2Tabs({ type: 'environmentProbe', data: probe });

    expect(tabs.map((tab) => dataOf(tab.typingProof))).toEqual([[], [], [failure, probe]]);
  });

  it('does not replay a later environment probe into a tab created afterwards', async () => {
    const { recorder, addTab } = await setup(['typing-proof@2']);
    await recorder.recordToAllTabs(probeEvent());
    await recorder.recordToV2Tabs({
      type: 'environmentProbe',
      data: { ...PROBE, trigger: 'visible', status: 'ok' } as never,
    });

    const late = await addTab('typing-proof@2');
    await recorder.recordSessionSnapshotTo(late as never);

    expect(dataOf(late.typingProof)).toEqual([{ ...PROBE, trigger: 'start', status: 'ok' }]);
  });

  it('records a language change of a typing-proof@2 tab as languageSet', async () => {
    const { recorder, tabs } = await setup(['typing-proof@2']);

    recorder.recordLanguageSet('typing-proof@2', 'python');

    await vi.waitFor(() =>
      expect(tabs[0]!.typingProof.events.map((event) => [event.type, event.data])).toEqual([
        ['languageSet', { language: 'python' }],
      ])
    );
  });
});
