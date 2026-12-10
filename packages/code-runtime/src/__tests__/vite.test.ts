/**
 * アプリの Vite 設定の補助 (`vite.ts`) のうち、runner のページ (#897) と Wasmer の worker の出力先。
 * ビルドが runner のページを出して親に URL を渡すこと、dev サーバが同じページを runner の CSP と cross-origin isolation の
 * ヘッダ付きで返すこと、Wasmer の worker だけが決まったディレクトリに出ることを確かめる。
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { runnerPagesMiddleware, runnerPagesPlugin, workerFileName } from '../../vite.js';
import { WASM_RUNTIME_DIR } from '../deliveryPaths.js';
import { buildRunnerPages, RUNNER_PAGE_CSP } from '../executors/runnerPages.js';
import { CROSS_ORIGIN_ISOLATION_HEADERS } from '../origins.js';

type Hook = (...args: unknown[]) => unknown;
const hook = (plugin: object, name: string) => (plugin as Record<string, Hook>)[name] as Hook;

function request(middleware: ReturnType<typeof runnerPagesMiddleware>, url: string) {
  const headers: Record<string, string> = {};
  let body: string | null = null;
  const res = {
    statusCode: 0,
    setHeader: (name: string, value: string) => {
      headers[name] = value;
    },
    end: (text: string) => {
      body = text;
    },
  };
  const next = vi.fn();
  middleware({ url } as IncomingMessage, res as unknown as ServerResponse, next);
  return { headers, body: body as string | null, status: res.statusCode, passed: next.mock.calls.length > 0 };
}

describe('runnerPagesPlugin', () => {
  it('hands the versioned runner page URLs to the app through define and emits every page file in the build', () => {
    const plugin = runnerPagesPlugin();
    const config = hook(plugin, 'config')({ base: '/' }) as { define: Record<string, string> };
    const urls = JSON.parse(config.define.__TC_RUNNER_PAGES__ as string) as Record<string, string>;
    expect(urls.js).toMatch(/^\/runner\/js\/\?v=[0-9a-f]{12}$/);
    expect(urls.python).toMatch(/^\/runner\/python\/\?v=[0-9a-f]{12}$/);

    const emitted: { fileName: string; source: string }[] = [];
    hook(plugin, 'generateBundle').call({ emitFile: (f: { fileName: string; source: string }) => emitted.push(f) });
    expect(emitted.map((f) => f.fileName).sort()).toEqual(
      [
        'runner/js/index.html',
        `runner/js/runner-${urls.js?.split('=')[1]}.js`,
        'runner/python/index.html',
        `runner/python/runner-${urls.python?.split('=')[1]}.js`,
      ].sort()
    );
  });
});

describe('runnerPagesMiddleware', () => {
  const pages = buildRunnerPages(() => 'abc');
  const middleware = runnerPagesMiddleware(pages);

  it('serves each runner page at its directory URL with the runner CSP and cross-origin isolation headers', () => {
    for (const [path, kind] of [
      ['/runner/js/?v=abc', 'js'],
      ['/runner/python/', 'python'],
      ['/runner/python/index.html', 'python'],
    ] as const) {
      const r = request(middleware, path);
      expect(r.passed, path).toBe(false);
      expect(r.status).toBe(200);
      expect(r.body).toBe(pages.find((p) => p.kind === kind)?.files[0]?.source);
      expect(r.headers).toMatchObject({
        ...CROSS_ORIGIN_ISOLATION_HEADERS,
        'Content-Security-Policy': RUNNER_PAGE_CSP[kind],
        'Content-Type': 'text/html; charset=utf-8',
      });
    }
  });

  it('serves the runner script and leaves every other path to the dev server', () => {
    const script = request(middleware, '/runner/js/runner-abc.js');
    expect(script.headers['Content-Type']).toBe('text/javascript; charset=utf-8');
    expect(script.body).toBe(pages[0]?.files[1]?.source);
    for (const path of ['/', '/runner/js/other.js', '/runner/', '/src/main.ts']) {
      expect(request(middleware, path).passed, path).toBe(true);
    }
  });
});

describe('workerFileName', () => {
  it('puts only the C / C++ runtime worker and the Wasmer worker and glue under the wasm-runtime directory', () => {
    const name = workerFileName('author-assets');
    for (const chunk of ['clangWorker', 'browser-worker', 'wasmer_sdk_js']) {
      expect(name({ name: chunk })).toBe(`author-assets/${WASM_RUNTIME_DIR}/[name]-[hash].js`);
    }
    for (const chunk of ['poswWorker', 'editor.worker', 'wisp-network']) {
      expect(name({ name: chunk })).toBe('author-assets/[name]-[hash].js');
    }
  });
});
