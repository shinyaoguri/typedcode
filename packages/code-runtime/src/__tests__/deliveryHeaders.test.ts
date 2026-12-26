/**
 * 実行系の配信物 (runner のページと Wasmer の worker) の `_headers` の規則 (#897 / #858)。editor と author が自分の `/*` の
 * 規則の後ろに並べる。アプリごとの CSP の中身は各アプリの `config/__tests__/deliveryHeaders.test.ts` が、生成物と配信の
 * 一致は e2e の `production-build.spec.ts` が見る。
 */

import { describe, expect, it } from 'vitest';
import { codeRuntimeHeaderRules, wasmRuntimeCspDirectives } from '../deliveryHeaders.js';
import { P5_RUNNER_CSP, PYTHON_RUNNER_CSP, SANDBOX_RUNNER_CSP } from '../origins.js';

const CSP = 'Content-Security-Policy';
const APP_CSP = [
  ['default-src', ["'self'"]],
  ['script-src', ["'self'", "'wasm-unsafe-eval'", 'blob:']],
  ['connect-src', ["'self'"]],
] as const;

describe('codeRuntimeHeaderRules', () => {
  it('detaches the app CSP before setting the runner CSP on each runner page directory', () => {
    const rules = codeRuntimeHeaderRules({ assetsDir: 'assets', appCsp: APP_CSP });
    expect(rules.slice(0, 3)).toEqual([
      { path: '/runner/js/*', detach: [CSP], headers: { [CSP]: SANDBOX_RUNNER_CSP } },
      { path: '/runner/python/*', detach: [CSP], headers: { [CSP]: PYTHON_RUNNER_CSP } },
      // p5 本体を CORS で読めるようにするのは、p5.js の runner のディレクトリだけ (#1318)
      {
        path: '/runner/p5/*',
        detach: [CSP],
        headers: { [CSP]: P5_RUNNER_CSP, 'Access-Control-Allow-Origin': '*' },
      },
    ]);
  });

  it("puts the Wasmer worker rule under the app's assetsDir with the app CSP plus 'unsafe-eval'", () => {
    const rules = codeRuntimeHeaderRules({ assetsDir: 'assets', appCsp: APP_CSP });
    expect(rules.map((rule) => rule.path)).toEqual([
      '/runner/js/*',
      '/runner/python/*',
      '/runner/p5/*',
      '/assets/wasm-runtime/*',
      '/runner/python/pyodide-0.27.0/*',
    ]);
    expect(rules[3]).toEqual({
      path: '/assets/wasm-runtime/*',
      detach: [CSP],
      headers: {
        [CSP]: "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob: 'unsafe-eval'; connect-src 'self'",
      },
    });
    expect(codeRuntimeHeaderRules({ assetsDir: 'x/y', appCsp: APP_CSP })[3]?.path).toBe('/x/y/wasm-runtime/*');
  });

  it('lets the opaque-origin runner read the versioned Pyodide files with CORS and caches them for good, replacing the Pages defaults (#1414)', () => {
    const rules = codeRuntimeHeaderRules({ assetsDir: 'assets', appCsp: APP_CSP });
    expect(rules.find((rule) => rule.path === '/runner/python/pyodide-0.27.0/*')).toEqual({
      path: '/runner/python/pyodide-0.27.0/*',
      detach: ['Access-Control-Allow-Origin', 'Cache-Control'],
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    });
  });

  it('refuses an assetsDir that would not form a single path pattern', () => {
    for (const bad of ['', '/assets', 'assets/', '*', '../assets']) {
      expect(() => codeRuntimeHeaderRules({ assetsDir: bad, appCsp: APP_CSP }), bad).toThrow(/assetsDir/);
    }
  });
});

describe('wasmRuntimeCspDirectives', () => {
  it("adds only 'unsafe-eval' to script-src and leaves every other directive as it is", () => {
    expect(wasmRuntimeCspDirectives(APP_CSP)).toEqual([
      ['default-src', ["'self'"]],
      ['script-src', ["'self'", "'wasm-unsafe-eval'", 'blob:', "'unsafe-eval'"]],
      ['connect-src', ["'self'"]],
    ]);
  });

  it('refuses an app CSP without script-src instead of shipping a worker rule without the exception', () => {
    expect(() => wasmRuntimeCspDirectives([['default-src', ["'self'"]]])).toThrow(/script-src/);
  });
});
