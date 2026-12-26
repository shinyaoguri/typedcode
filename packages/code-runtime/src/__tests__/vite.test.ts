/**
 * アプリの Vite 設定の補助 (`vite.ts`) のうち、runner のページ (#897) と Wasmer の worker の出力先。
 * ビルドが runner のページを出して親に URL を渡すこと、dev サーバが同じページを runner の CSP と cross-origin isolation の
 * ヘッダ付きで返すこと、Wasmer の worker だけが決まったディレクトリに出ることを確かめる。
 */

import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  readP5Library,
  readPyodideLibrary,
  runnerPagesMiddleware,
  runnerPagesPlugin,
  workerFileName,
} from '../../vite.js';
import { WASM_RUNTIME_DIR } from '../deliveryPaths.js';
import { buildRunnerPages, RUNNER_PAGE_CSP } from '../executors/runnerPages.js';
import { PYODIDE_FILE_NAMES } from '../executors/python/pyodideLibrary.js';
import { CROSS_ORIGIN_ISOLATION_HEADERS, PYODIDE_VERSION } from '../origins.js';

type Hook = (...args: unknown[]) => unknown;
const hook = (plugin: object, name: string) => (plugin as Record<string, Hook>)[name] as Hook;

function request(middleware: ReturnType<typeof runnerPagesMiddleware>, url: string) {
  const headers: Record<string, string> = {};
  let body: string | Uint8Array | null = null;
  const res = {
    statusCode: 0,
    setHeader: (name: string, value: string) => {
      headers[name] = value;
    },
    end: (content: string | Uint8Array) => {
      body = content;
    },
  };
  const next = vi.fn();
  middleware({ url } as IncomingMessage, res as unknown as ServerResponse, next);
  return {
    headers,
    body: body as string | Uint8Array | null,
    status: res.statusCode,
    passed: next.mock.calls.length > 0,
  };
}

describe('runnerPagesPlugin', () => {
  it('hands the versioned runner page URLs to the app through define and emits every page file in the build', () => {
    const plugin = runnerPagesPlugin();
    const config = hook(plugin, 'config')({ base: '/' }) as { define: Record<string, string> };
    const urls = JSON.parse(config.define.__TC_RUNNER_PAGES__ as string) as Record<string, string>;
    expect(urls.js).toMatch(/^\/runner\/js\/\?v=[0-9a-f]{12}$/);
    expect(urls.python).toMatch(/^\/runner\/python\/\?v=[0-9a-f]{12}$/);

    const emitted: { fileName: string }[] = [];
    hook(plugin, 'generateBundle').call({ emitFile: (f: { fileName: string }) => emitted.push(f) });
    expect(emitted.map((f) => f.fileName).sort()).toEqual(
      [
        'runner/js/index.html',
        `runner/js/runner-${urls.js?.split('=')[1]}.js`,
        'runner/python/index.html',
        `runner/python/runner-${urls.python?.split('=')[1]}.js`,
        'runner/p5/index.html',
        `runner/p5/runner-${urls.p5?.split('=')[1]}.js`,
        'runner/p5/p5-1.11.10.min.js',
        'runner/p5/p5-license.txt',
        'runner/p5/p5-notice.txt',
        ...[...PYODIDE_FILE_NAMES, 'pyodide-notice.txt'].map((name) => `runner/python/pyodide-0.27.0/${name}`),
      ].sort()
    );
  });
});

describe('readP5Library', () => {
  it('reads the pinned p5 1.11.10 and its LGPL-2.1 license from the npm package byte for byte (#1295)', () => {
    const npm = (file: string) =>
      readFileSync(fileURLToPath(new URL(`../../../../node_modules/p5/${file}`, import.meta.url)), 'utf-8');
    const p5 = readP5Library();
    expect(p5.version).toBe('1.11.10');
    expect(p5.script).toBe(npm('lib/p5.min.js'));
    expect(p5.script).toMatch(/^\/\*! p5\.js v1\.11\.10 /);
    expect(p5.license).toBe(npm('license.txt'));
    expect(p5.license).toMatch(/GNU LESSER GENERAL PUBLIC LICENSE\s+Version 2\.1/);
  });
});

describe('readPyodideLibrary', () => {
  it('reads the Pyodide version that origins.ts names from the npm package, byte for byte (#1414)', () => {
    const pyodide = readPyodideLibrary();
    expect(pyodide.version).toBe(PYODIDE_VERSION);
    for (const name of PYODIDE_FILE_NAMES) {
      const npm = readFileSync(fileURLToPath(new URL(`../../../../node_modules/pyodide/${name}`, import.meta.url)));
      expect(npm.equals(pyodide.files[name]), name).toBe(true);
    }
  });

  it('stops the build when the npm package is another version than origins.ts names', () => {
    expect(() => readPyodideLibrary('0.27.1')).toThrow(/npm pyodide is 0\.27\.0, .*PYODIDE_VERSION .* 0\.27\.1/);
  });
});

describe('runnerPagesMiddleware', () => {
  const pages = buildRunnerPages(() => 'abc', readP5Library(), readPyodideLibrary());
  const middleware = runnerPagesMiddleware(pages);

  it('serves each runner page at its directory URL with the runner CSP and cross-origin isolation headers', () => {
    for (const [path, kind] of [
      ['/runner/js/?v=abc', 'js'],
      ['/runner/python/', 'python'],
      ['/runner/python/index.html', 'python'],
      ['/runner/p5/', 'p5'],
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

  it('lets only the p5.js runner directory be read with CORS, as the production headers do (#1318)', () => {
    expect(request(middleware, '/runner/p5/p5-1.11.10.min.js').headers['Access-Control-Allow-Origin']).toBe('*');
    for (const path of ['/runner/js/', '/runner/js/runner-abc.js', '/runner/python/']) {
      expect(request(middleware, path).headers, path).not.toHaveProperty('Access-Control-Allow-Origin');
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

describe('runnerPagesMiddleware for Pyodide', () => {
  const middleware = runnerPagesMiddleware(buildRunnerPages(() => 'abc', readP5Library(), readPyodideLibrary()));

  it('serves the Pyodide binaries as they are, readable with CORS from the opaque-origin runner (#1414)', () => {
    const wasm = request(middleware, `/runner/python/pyodide-${PYODIDE_VERSION}/pyodide.asm.wasm`);
    expect(wasm.body).toBeInstanceOf(Uint8Array);
    expect(wasm.headers).toMatchObject({
      'Content-Type': 'application/wasm',
      'Access-Control-Allow-Origin': '*',
    });
    // runner のページと script は fetch で読まれないので、CORS を開けない
    expect(request(middleware, '/runner/python/').headers).not.toHaveProperty('Access-Control-Allow-Origin');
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
