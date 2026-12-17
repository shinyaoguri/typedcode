// @vitest-environment happy-dom
/**
 * ProofStatusDisplay が出すカウンタの状態契約 (`#event-count[data-count]` / `#current-hash[data-hash]`) のテスト (#433)。
 * 表示は省略形 (`abcd…`) だが、E2E が active タブの currentHash と突き合わせるのは省略しない data-hash。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TypingProof, computeHash } from '@typedcode/shared';
import type { FingerprintComponents, StoredEvent } from '@typedcode/shared';
import { getI18n } from '../../../i18n/index.js';
import { ja } from '../../../i18n/translations/ja.js';
import { ProofStatusDisplay, type ProofStats } from '../ProofStatusDisplay.js';

const FULL_HASH = 'a'.repeat(32) + 'b'.repeat(32);

function display(stats: ProofStats | null): ProofStatusDisplay {
  const d = new ProofStatusDisplay();
  d.setProofSource(() => (stats ? { getRecordingStatus: () => stats } : null));
  return d;
}

const eventCount = (): HTMLElement => document.getElementById('event-count')!;
const currentHash = (): HTMLElement => document.getElementById('current-hash')!;

describe('ProofStatusDisplay state contract', () => {
  beforeEach(() => {
    document.body.innerHTML =
      '<span id="event-count" data-count="0">0</span><span id="current-hash" data-hash="">-</span>';
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('exposes the total event count as data-count and the unabbreviated hash as data-hash', () => {
    display({ totalEvents: 42, currentHash: FULL_HASH, pendingCount: 0 }).update();

    expect(eventCount().dataset.count).toBe('42');
    expect(currentHash().dataset.hash).toBe(FULL_HASH);
    expect(currentHash().textContent).not.toBe(FULL_HASH);
  });

  it('re-renders the counter after the content snapshot it records, so data-count does not lag behind the proof', async () => {
    let stats: ProofStats = { totalEvents: 100, currentHash: FULL_HASH, pendingCount: 0 };
    const d = new ProofStatusDisplay();
    d.setProofSource(() => ({ getRecordingStatus: () => stats }));
    let snapshots = 0;
    d.setSnapshotCallback(
      async () => {
        snapshots += 1;
        stats = { totalEvents: 101, currentHash: 'c'.repeat(64), pendingCount: 0 };
        return { index: 100, recorded: true };
      },
      () => 'content'
    );

    d.update();
    await Promise.resolve();
    await Promise.resolve();

    expect(snapshots).toBe(1);
    expect(eventCount().dataset.count).toBe('101');
    expect(currentHash().dataset.hash).toBe('c'.repeat(64));
  });

  it('clears data-hash and zeroes data-count on reset', () => {
    const d = display({ totalEvents: 7, currentHash: FULL_HASH, pendingCount: 0 });
    d.update();

    d.reset();

    expect(eventCount().dataset.count).toBe('0');
    expect(currentHash().dataset.hash).toBe('');
  });
});

// 証明ステータスのツールチップは index.html では data-i18n-title で訳すが、表示の更新のたびに書き直すので、
// 書き直す側も表示言語で出す (ja の UI で英語に戻さない。#739)
describe('ProofStatusDisplay tooltip', () => {
  const statusItem = (): HTMLElement => document.getElementById('proof-status-item')!;

  beforeEach(() => {
    getI18n().setLocale('ja');
    document.body.innerHTML = `
      <div id="proof-status-item" title="">
        <div id="proof-progress-ring"><svg><circle id="progress-bar"></circle></svg></div>
      </div>`;
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('writes the idle tooltip in the display language', () => {
    display({ totalEvents: 1, currentHash: FULL_HASH, pendingCount: 0 }).update();
    expect(statusItem().title).toBe(ja.statusBar.proofStatusTitle);
  });

  it('writes the processing tooltip in the display language', () => {
    display({ totalEvents: 1, currentHash: FULL_HASH, pendingCount: 3 }).update();
    expect(statusItem().title).toBe('処理中: 3 件待機中 (0/3 完了)');
  });
});

// 表示は打鍵のたびに更新されるので、proof からは events を走査しない getRecordingStatus だけを読む (#1080)。
// 実物の TypingProof をつなぎ、従来どおり 100 件目の直後に 1 回だけスナップショットを記録し、確定後に
// data-count・完全な data-hash・進捗リング・待機数が追従することも確かめる (更新そのものは間引かない)
describe('ProofStatusDisplay reading a TypingProof (#1080)', () => {
  const components: FingerprintComponents = {
    userAgent: 'Mozilla/5.0 (ProofStatusDisplay Test)',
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

  const statusItem = (): HTMLElement => document.getElementById('proof-status-item')!;
  const ring = (): HTMLElement => document.getElementById('proof-progress-ring')!;

  async function fingerprintHash(): Promise<string> {
    return computeHash(JSON.stringify(components));
  }

  async function initProof(): Promise<TypingProof> {
    const proof = new TypingProof();
    await proof.initialize(await fingerprintHash(), components);
    return proof;
  }

  /** 打鍵の代わりに contentChange を n 件、確定まで待って記録する */
  async function recordTyped(proof: TypingProof, n: number): Promise<void> {
    for (let i = 0; i < n; i++) {
      await proof.recordEvent({ type: 'contentChange', data: `e${i}` });
    }
  }

  /** main.ts と同じく、表示に proof をつなぎ、スナップショットをその proof へ記録させる */
  function connect(proof: TypingProof): { d: ProofStatusDisplay; snapshots: Promise<unknown>[] } {
    const d = new ProofStatusDisplay();
    d.setProofSource(() => proof);
    const snapshots: Promise<unknown>[] = [];
    d.setSnapshotCallback(
      (content) => {
        const recording = proof.recordContentSnapshot(content);
        snapshots.push(recording);
        return recording;
      },
      () => 'content'
    );
    return { d, snapshots };
  }

  /** 頼まれたスナップショットの確定と、その後の表示の追従 (記録後の update) を待つ */
  async function settleSnapshots(snapshots: Promise<unknown>[]): Promise<void> {
    await Promise.all(snapshots);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  const snapshotIndices = (proof: TypingProof): number[] =>
    proof.events.flatMap((event, index) => (event.type === 'contentSnapshot' ? [index] : []));

  beforeEach(() => {
    getI18n().setLocale('ja');
    vi.stubGlobal('Worker', MockPoswWorker);
    document.body.innerHTML = `
      <div id="proof-status-item" title="">
        <div id="proof-progress-ring"><svg><circle id="progress-bar"></circle></svg></div>
      </div>
      <span id="event-count" data-count="0">0</span><span id="current-hash" data-hash="">-</span>`;
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('updates from the proof without calling getStats or reading the type of any recorded event', () => {
    const proof = new TypingProof();
    let typeReads = 0;
    proof.events = Array.from({ length: 5_000 }, (_, i) => {
      const event = { sequence: i, hash: `h${i}` } as unknown as StoredEvent;
      Object.defineProperty(event, 'type', {
        get: () => {
          typeReads += 1;
          return 'keyDown';
        },
      });
      return event;
    });
    const getStats = vi.spyOn(proof, 'getStats');
    const d = new ProofStatusDisplay();
    d.setProofSource(() => proof);

    d.update();

    expect({ getStatsCalls: getStats.mock.calls.length, typeReads, count: eventCount().dataset.count }).toEqual({
      getStatsCalls: 0,
      typeReads: 0,
      count: '5000',
    });
  });

  it('records one content snapshot, as event index 100, as the proof goes 99 -> 100 -> 101 events', async () => {
    const proof = await initProof();
    const { d, snapshots } = connect(proof);

    await recordTyped(proof, 99);
    d.update();
    await recordTyped(proof, 1);
    d.update();
    await settleSnapshots(snapshots);
    d.update();
    await recordTyped(proof, 1);
    d.update();
    await settleSnapshots(snapshots);

    expect(snapshotIndices(proof)).toEqual([100]);
  });

  it('does not request a second snapshot when the status is re-notified at the same count', async () => {
    const proof = await initProof();
    const { d, snapshots } = connect(proof);
    await recordTyped(proof, 100);

    d.update();
    d.update();
    await settleSnapshots(snapshots);
    d.update();
    d.update();
    await settleSnapshots(snapshots);

    expect(snapshots).toHaveLength(1);
  });

  it('follows the committed snapshot with data-count and the full data-hash of the proof', async () => {
    const proof = await initProof();
    const { d, snapshots } = connect(proof);
    await recordTyped(proof, 100);

    d.update();
    await settleSnapshots(snapshots);

    expect({ count: eventCount().dataset.count, hash: currentHash().dataset.hash }).toEqual({
      count: '101',
      hash: proof.currentHash,
    });
  });

  it('shows the events waiting for PoSW on the progress ring and in the tooltip', async () => {
    const proof = await initProof();
    const { d } = connect(proof);

    const recording = [
      proof.recordEvent({ type: 'contentChange', data: 'a' }),
      proof.recordEvent({ type: 'contentChange', data: 'b' }),
    ];
    d.update();
    const whilePending = { processing: ring().classList.contains('processing'), title: statusItem().title };
    await Promise.all(recording);

    expect(whilePending).toEqual({ processing: true, title: '処理中: 2 件待機中 (0/2 完了)' });
  });

  it('returns the progress ring and the tooltip to idle once the pending events commit', async () => {
    const proof = await initProof();
    const { d } = connect(proof);
    const recording = [
      proof.recordEvent({ type: 'contentChange', data: 'a' }),
      proof.recordEvent({ type: 'contentChange', data: 'b' }),
    ];
    d.update();

    await Promise.all(recording);
    d.update();

    expect({
      processing: ring().classList.contains('processing'),
      title: statusItem().title,
      count: eventCount().dataset.count,
    }).toEqual({ processing: false, title: ja.statusBar.proofStatusTitle, count: '2' });
  });

  /** 99 件を記録した proof を、editor の復元と同じ fromSerializedState で作り直す */
  async function restoredAt99(): Promise<{ original: TypingProof; restored: TypingProof }> {
    const original = await initProof();
    await recordTyped(original, 99);
    const restored = await TypingProof.fromSerializedState(
      original.serializeState(),
      await fingerprintHash(),
      components
    );
    return { original, restored };
  }

  it('shows the count and the full hash of a proof restored from its serialized state', async () => {
    const { original, restored } = await restoredAt99();
    const { d } = connect(restored);

    d.update();

    expect({ count: eventCount().dataset.count, hash: currentHash().dataset.hash }).toEqual({
      count: '99',
      hash: original.currentHash,
    });
  });

  it('records the snapshot at index 100 after the next event on a proof restored at 99 events', async () => {
    const { restored } = await restoredAt99();
    const { d, snapshots } = connect(restored);
    d.update();

    await recordTyped(restored, 1);
    d.update();
    await settleSnapshots(snapshots);

    expect(snapshotIndices(restored)).toEqual([100]);
  });
});
