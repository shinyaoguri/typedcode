/**
 * 監視の記録 (画面共有の開始・停止・optOut・撮影) を含む有効な proof を組むテスト用ヘルパ (#722)。
 *
 * 実 PoSW つき (Node には Worker が無いので、`postMessage` が throw する偽 Worker で main-thread の fallback に落とす。
 * `fixtures/proofs/generate-valid.mts` と同じ方法)。撮影はバイト列の SHA-256 をチェーンの `imageHash` に焼く。
 */

import { TypingProof, computeHash, sha256HexOfBytes, type FingerprintComponents } from '@typedcode/shared';

class FailingWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage(): void {
    throw new Error('no worker in Node');
  }
  terminate(): void {}
}

const components: FingerprintComponents = {
  userAgent: 'TypedCode verify-cli monitoring policy test',
  language: 'en',
  languages: ['en'],
  platform: 'FixtureOS',
  hardwareConcurrency: 4,
  deviceMemory: 8,
  screen: { width: 1, height: 1, availWidth: 1, availHeight: 1, colorDepth: 24, pixelDepth: 24, devicePixelRatio: 1 },
  timezone: 'UTC',
  timezoneOffset: 0,
  canvas: 'fixture',
  webgl: { vendor: 'fixture', renderer: 'fixture' },
  fonts: ['Arial'],
  cookieEnabled: true,
  doNotTrack: 'unspecified',
  maxTouchPoints: 0,
};

export type MonitoringStep =
  | { kind: 'start' }
  | { kind: 'stop' }
  | { kind: 'optOut' }
  | { kind: 'capture'; image: Uint8Array; captureType?: string }
  | { kind: 'focus'; focused: boolean }
  | { kind: 'type'; ch: string };

/** 指定した手順で有効な proof を組み、エクスポートした JSON (content 等を足したもの) を返す */
export async function buildMonitoringProof(
  filename: string,
  steps: MonitoringStep[]
): Promise<Record<string, unknown>> {
  const fingerprintHash = await computeHash(JSON.stringify(components, null, 0));
  const proof = new TypingProof();
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    await proof.initialize(fingerprintHash, components, new FailingWorker() as unknown as Worker);
    let content = '';
    for (const step of steps) {
      switch (step.kind) {
        case 'start':
          await proof.recordEvent({
            type: 'screenShareStart',
            data: {
              displaySurface: 'monitor',
              displayInfo: { width: 1, height: 1, devicePixelRatio: 1, displaySurface: 'monitor' },
              timestamp: 0,
            } as never,
          });
          break;
        case 'stop':
          await proof.recordEvent({
            type: 'screenShareStop',
            data: { reason: 'stream_ended', timestamp: 0, duration: 0 } as never,
          });
          break;
        case 'optOut':
          await proof.recordEvent({
            type: 'screenShareOptOut',
            data: { reason: 'user_choice', acknowledged: true, timestamp: 0 } as never,
          });
          break;
        case 'capture':
          await proof.recordEvent({
            type: 'screenshotCapture',
            data: {
              imageHash: await sha256HexOfBytes(step.image),
              captureType: step.captureType ?? 'periodic',
              timestamp: 0,
            } as never,
          });
          break;
        case 'focus':
          await proof.recordEvent({ type: 'focusChange', data: { focused: step.focused } as never });
          break;
        case 'type':
          await proof.recordEvent({
            type: 'contentChange',
            inputType: 'insertText',
            data: step.ch,
            rangeOffset: content.length,
            rangeLength: 0,
          });
          content += step.ch;
          break;
      }
    }
    const exported = await proof.exportProof(content);
    return { ...exported, mode: 'casual', filename, content, language: 'javascript' };
  } finally {
    console.warn = originalWarn;
  }
}
