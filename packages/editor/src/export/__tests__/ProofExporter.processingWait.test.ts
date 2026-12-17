// @vitest-environment happy-dom
/**
 * export 前の待機 (`ProofExporter.waitForProcessingComplete`) のテスト (#1088)。
 *
 * export の前に PoSW の待ちが残っていると、処理待ちのダイアログ (`ProcessingDialog`) を出し、待ちの件数を
 * 100ms ごとに読んで 0 件になるまで待つ。読むのは件数だけなので、events を走査しない `getRecordingStatus`
 * から取る (以前は種別の集計をする `getStats` を毎回呼んでいた)。待ち方 (ダイアログを出して待ち、0 件で閉じて
 * 続ける) は変えない。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TypingProof, computeHash, type FingerprintComponents } from '@typedcode/shared';
import type { TabManager } from '../../ui/tabs/TabManager.js';
import { ProcessingDialog } from '../../ui/components/ProcessingDialog.js';
import { typeCountingProof } from '../../core/__tests__/fixtures/typeCountingProof.js';

vi.mock('../../services/TurnstileService.js', () => ({
  isTurnstileConfigured: () => false,
  loadTurnstileScript: async (): Promise<void> => {},
  performTurnstileVerification: async () => ({ success: true, attestation: null }),
}));

vi.mock('../../ui/components/ExportProgressDialog.js', () => ({
  ExportProgressDialog: class {
    show(): void {}
    hide(): void {}
    updatePhase(): void {}
    updateProgress(): void {}
    showDrainProgress(): void {}
    getTurnstileContainer(): HTMLElement | null {
      return null;
    }
  },
}));

const { ProofExporter } = await import('../ProofExporter.js');

const components: FingerprintComponents = {
  userAgent: 'Mozilla/5.0 (ProcessingWait Test)',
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

const HTML = `
  <div id="processing-dialog" class="modal-overlay hidden" data-dialog="processing">
    <div class="modal-dialog modal-info">
      <div class="modal-header"><h3>Generating hash chain</h3></div>
      <div class="modal-body">
        <div id="processing-progress-bar"></div>
        <p id="processing-status"></p>
      </div>
      <div class="modal-footer"><button id="processing-cancel-btn">cancel</button></div>
    </div>
  </div>`;

const isDialogOpen = (): boolean => !document.getElementById('processing-dialog')!.classList.contains('hidden');

type ProcessingDialogLike = Pick<ProcessingDialog, 'waitForComplete'>;

/** アクティブな proof と処理待ちのダイアログだけを持つ exporter */
function exporterWith(activeProof: TypingProof, dialog: ProcessingDialogLike) {
  const exporter = new ProofExporter();
  exporter.setTabManager({ getActiveProof: () => activeProof } as unknown as TabManager);
  exporter.setProcessingDialog(dialog as ProcessingDialog);
  return {
    waitForProcessingComplete: () =>
      (exporter as unknown as { waitForProcessingComplete(): Promise<boolean> }).waitForProcessingComplete(),
  };
}

describe('ProofExporter waiting for pending PoSW before export (#1088)', () => {
  beforeEach(() => {
    document.body.innerHTML = HTML;
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });

  it('polls the pending count without calling getStats or reading the type of any recorded event', async () => {
    const { proof, typeReads, getStatsCalls } = typeCountingProof(5_000);
    const polled: number[] = [];
    const dialog: ProcessingDialogLike = {
      waitForComplete: async (stats) => {
        polled.push(stats().pendingCount, stats().pendingCount);
        return true;
      },
    };

    await exporterWith(proof, dialog).waitForProcessingComplete();

    expect({ polled, typeReads: typeReads(), getStatsCalls: getStatsCalls() }).toEqual({
      polled: [0, 0],
      typeReads: 0,
      getStatsCalls: 0,
    });
  });

  it('shows the processing dialog while PoSW is pending and continues once the event has committed', async () => {
    vi.stubGlobal('Worker', MockPoswWorker);
    const proof = new TypingProof();
    await proof.initialize(await computeHash(JSON.stringify(components)), components);
    const { waitForProcessingComplete } = exporterWith(proof, new ProcessingDialog());

    const recording = proof.recordEvent({ type: 'contentChange', data: 'a' });
    const waiting = waitForProcessingComplete();
    const openWhilePending = isDialogOpen();
    const completed = await waiting;
    const committedWhenDone = proof.events.length;
    await recording;

    expect({ openWhilePending, completed, committedWhenDone, openAfter: isDialogOpen() }).toEqual({
      openWhilePending: true,
      completed: true,
      committedWhenDone: 1,
      openAfter: false,
    });
  });
});
