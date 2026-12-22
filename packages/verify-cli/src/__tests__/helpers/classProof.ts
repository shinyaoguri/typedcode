/**
 * 授業の配布物から開いたタブの proof を作るテスト用ヘルパ (ADR-0715 / #1258)。検証 Web の `classMaterialsParity.test.ts` も使う。
 */

import { TypingProof, classTemplateName, computeHash, type FingerprintComponents } from '@typedcode/shared';

/** PoSW の Worker の代わりに固定の値を返す (`--mode fast` は PoSW を再計算しないので、検証は通る) */
class FixedPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage(message: Record<string, unknown>): void {
    queueMicrotask(() => {
      if (!this.onmessage || message.type !== 'compute-posw') return;
      const { requestId, iterations } = message;
      const data = { type: 'posw-result', requestId, iterations, nonce: 'n', intermediateHash: 'h', computeTimeMs: 1 };
      this.onmessage({ data } as MessageEvent);
    });
  }
  terminate(): void {}
}

/**
 * 授業 `classId` の問題 `problemId` の雛形の記録 (`templateInjection` の `templateName`) を持つ、`--mode fast` で有効な proof。授業の配布物から
 * 開いた雛形のあるタブの proof の形で、一覧が無くても問題が分かる (`valid.json` には雛形の記録が無い)
 */
export async function templatedClassProof(classId: string, problemId: string): Promise<string> {
  const components = {
    userAgent: 'TypedCode verify-cli test',
    language: 'en',
    languages: ['en'],
    platform: 'TestOS',
    hardwareConcurrency: 1,
    deviceMemory: 1,
    screen: { width: 1, height: 1, availWidth: 1, availHeight: 1, colorDepth: 24, pixelDepth: 24, devicePixelRatio: 1 },
    timezone: 'UTC',
    timezoneOffset: 0,
    canvas: 'test',
    webgl: { vendor: 'test', renderer: 'test' },
    fonts: [],
    cookieEnabled: true,
    doNotTrack: 'unspecified',
    maxTouchPoints: 0,
  } satisfies FingerprintComponents;
  const proof = new TypingProof();
  await proof.initialize(await computeHash(JSON.stringify(components)), components, new FixedPoswWorker() as never);
  const contentHash = await computeHash('ok');
  await proof.recordTemplateInjection({
    templateName: classTemplateName(classId, problemId),
    templateHash: contentHash,
    filename: 'valid.js',
    content: 'ok',
    contentHash,
    contentLength: 2,
    totalFilesInTemplate: 1,
    injectionSource: 'file_import',
  });
  const exported = await proof.exportProof('ok');
  return JSON.stringify({ ...exported, filename: 'valid', content: 'ok', language: 'javascript' });
}
