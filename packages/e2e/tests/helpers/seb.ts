import { expect, type Page } from '@playwright/test';
import { EditorApp, installTermsAccepted } from './app.js';

/** Safe Exam Browser (SEB) の中で開いた editor を再現する部品 (#1054 / #1052)。実物の SEB は動かさない */

/** macOS の SEB 3.7.2 が UA の末尾に足すトークン (playwright.config.ts の SEB_USER_AGENT と同じ) */
export const SEB_TOKENS = ' SEB/3.7.2 SEB/3.7 SEB/3.7.1 SEB/3.7.1.1';

/**
 * 実機と同じ計算をする偽の `window.SafeExamBrowser` を置く: `configKey` は SHA-256(fragment を除いたページの URL + Config Key) で、
 * URL が変わると少し後に新しい値へ変わる。`updateKeys` の callback は呼ばない (macOS の SEB 3.7.2 で返らなかった。ADR-0064)
 */
export async function installSebWithConfigKey(page: Page, configKey: string): Promise<void> {
  await page.addInitScript((key) => {
    const security: { configKey: string | null; browserExamKey: null; updateKeys: () => void } = {
      configKey: null,
      browserExamKey: null,
      updateKeys: () => {},
    };
    const compute = async (): Promise<void> => {
      const url = location.href.split('#')[0]!;
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url + key));
      security.configKey = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    };
    void compute();
    for (const method of ['pushState', 'replaceState'] as const) {
      const original = history[method];
      history[method] = function (this: History, ...args: Parameters<History['pushState']>) {
        original.apply(this, args);
        setTimeout(() => void compute(), 100);
      };
    }
    (window as unknown as { SafeExamBrowser: unknown }).SafeExamBrowser = { version: '3.7.2', security };
  }, configKey);
}

/** 入口 (`entry`) で SEB を指定したパッケージを選び、その試験の作業スペースへ移るまで進める */
export async function chooseSebExamFile(
  page: Page,
  entry: '/seb/exam' | '/exam',
  exam: { examId: string; path: string }
): Promise<EditorApp> {
  await installTermsAccepted(page);
  const app = new EditorApp(page);
  await page.goto(entry);
  await app.waitExamGateStep('file');
  await page.locator('#exam-gate-file').setInputFiles(exam.path);
  await page.waitForURL((url) => url.pathname === `${entry.replace(/exam$/, '')}w/exam/${exam.examId}`, {
    timeout: 60_000,
  });
  return app;
}

/** SEB の記録の API (`/api/seb/*`) へ届いた要求と、署名の付いた応答を数える */
export function watchSebApi(page: Page): { requests: string[]; attested(): number } {
  const requests: string[] = [];
  let attested = 0;
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/api/seb/')) requests.push(pathname);
  });
  page.on('response', (response) => {
    if (new URL(response.url()).pathname === '/api/seb/attest' && response.ok()) attested += 1;
  });
  return { requests, attested: () => attested };
}

/** SEB の記録が `count` 件付き、URL から nonce が外れるまで待つ (記録は nonce を外した直後に付く) */
export async function waitSebAttested(page: Page, api: { attested(): number }, count: number): Promise<void> {
  await expect.poll(() => api.attested(), { timeout: 60_000 }).toBe(count);
  await expect.poll(() => new URL(page.url()).searchParams.has('sebNonce')).toBe(false);
}
