import type { Page } from '@playwright/test';

/**
 * runner の iframe (opaque origin) の中だけ、`blob:` の Worker を macOS 27 の WebKit と同じ形で失敗させる (#1574):
 * コンストラクタは成功し、スクリプトは 1 行も走らず、`message` の無い `error` だけが後から届く。ほかの URL の Worker
 * (data URL) は本物のまま。ページを開く前に呼ぶ。seb-blob-worker.spec.ts と python-isolation.spec.ts が使う。
 */
export async function blockBlobWorkersInRunners(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (self.origin !== 'null') return;
    const NativeWorker = Worker;
    class BlockedWorker extends EventTarget {
      onmessage = null;
      onmessageerror = null;
      onerror: ((event: Event) => void) | null = null;
      constructor() {
        super();
        setTimeout(() => {
          const event = new Event('error', { cancelable: true });
          this.onerror?.(event);
          this.dispatchEvent(event);
        });
      }
      postMessage(): void {}
      terminate(): void {}
    }
    self.Worker = new Proxy(NativeWorker, {
      construct: (target, args) =>
        String(args[0]).startsWith('blob:') ? new BlockedWorker() : Reflect.construct(target, args),
    });
  });
}
