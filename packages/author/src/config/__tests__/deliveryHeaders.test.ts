import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PYTHON_RUNNER_CSP, SANDBOX_RUNNER_CSP } from '@typedcode/code-runtime/origins';
import { describe, expect, it } from 'vitest';
import {
  effectiveHeaders,
  parseCsp,
  parseHeadersFile,
  renderHeadersFile,
} from '../../../../../scripts/pages-headers.mjs';
import {
  AUTHOR_ASSETS_DIR,
  CROSS_ORIGIN_ISOLATION_HEADERS,
  contentSecurityPolicyDirectives,
  deliveryHeaderRules,
  deliveryHeaders,
} from '../deliveryHeaders.js';

/**
 * author の配信ヘッダ (#858)。生成した `_headers` と `vite preview` が同じ値を返すこと、CSP の下でコードの試行が動くことは
 * e2e の `production-build.spec.ts` が見る。ここは CSP の中身 (directive と許可先) と、パスごとの規則を固定する。
 */

const CSP = 'Content-Security-Policy';

function csp(): Map<string, string[]> {
  return parseCsp(deliveryHeaders()[CSP] ?? '');
}

function allSources(): string[] {
  return [...csp().values()].flat();
}

describe('author deliveryHeaders', () => {
  it('locks the baseline directives (default-src, object-src, base-uri, frame-ancestors)', () => {
    const p = csp();
    expect(p.get('default-src')).toEqual(["'self'"]);
    expect(p.get('object-src')).toEqual(["'none'"]);
    expect(p.get('base-uri')).toEqual(["'self'"]);
    expect(p.get('frame-ancestors')).toEqual(["'self'"]);
  });

  it("allows WebAssembly and Blob workers for the code runtime, but keeps 'unsafe-inline' and 'unsafe-eval' out", () => {
    const script = csp().get('script-src') ?? [];
    expect(script).toEqual(expect.arrayContaining(["'self'", "'wasm-unsafe-eval'", 'blob:']));
    for (const directive of ['script-src', 'default-src']) {
      const sources = csp().get(directive) ?? [];
      expect(sources, directive).not.toContain("'unsafe-inline'");
      expect(sources, directive).not.toContain("'unsafe-eval'");
    }
    expect(csp().get('worker-src')).toEqual(["'self'", 'blob:']);
  });

  it('lets the page frame the same-origin runner pages and nothing else', () => {
    expect(csp().get('frame-src')).toEqual(["'self'"]);
  });

  it('never allows Turnstile or the signing API, which author does not use', () => {
    for (const source of allSources()) {
      expect(source).not.toMatch(/challenges\.cloudflare\.com|localhost|workers\.dev|api\./);
    }
    expect(csp().get('connect-src')).toEqual([
      "'self'",
      'https://assets.typedcode.dev',
      'https://cloudflareinsights.com',
    ]);
  });

  it('pins the full set of external hosts to the clang assets and Web Analytics', () => {
    const hosts = new Set(allSources().filter((source) => /^https?:\/\//.test(source)));
    expect([...hosts].sort()).toEqual(
      ['https://assets.typedcode.dev', 'https://cloudflareinsights.com', 'https://static.cloudflareinsights.com'].sort()
    );
  });

  it('links no stylesheet or script from another origin in the author page (#1413)', () => {
    const html = readFileSync(fileURLToPath(new URL('../../../index.html', import.meta.url)), 'utf8');
    const linked = [...html.matchAll(/<(?:link|script)\b[^>]*\b(?:href|src)="(https?:\/\/[^"]+)"/g)].map(
      (m) => new URL(String(m[1])).origin
    );
    expect(linked).toEqual([]);
  });

  it('keeps cross-origin isolation (COOP same-origin, COEP credentialless) next to the CSP', () => {
    expect(deliveryHeaders()).toMatchObject(CROSS_ORIGIN_ISOLATION_HEADERS);
    expect(CROSS_ORIGIN_ISOLATION_HEADERS).toEqual({
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    });
    expect(contentSecurityPolicyDirectives()[0]).toEqual(['default-src', ["'self'"]]);
  });
});

describe('author deliveryHeaderRules', () => {
  const rules = deliveryHeaderRules();

  it('puts the page headers under /* first and the code runtime rules under its own assets directory', () => {
    expect(AUTHOR_ASSETS_DIR).toBe('assets');
    expect(rules.map((r) => r.path)).toEqual([
      '/*',
      '/assets/*',
      '/runner/js/*',
      '/runner/python/*',
      '/runner/p5/*',
      '/assets/wasm-runtime/*',
      '/runner/python/pyodide-0.27.0/*',
      '/version.json',
    ]);
    expect(rules[0]).toEqual({ path: '/*', detach: [], headers: deliveryHeaders() });
  });

  it('serves the page and its assets with the page CSP, and each runner page with exactly the runner CSP', () => {
    for (const path of ['/', '/index.html']) {
      expect(effectiveHeaders(rules, path), path).toEqual(deliveryHeaders());
    }
    // 名前にハッシュの入る部品だけは、サーバに確かめ直さずに使い回せる (#1469)。Pages の既定の値は外してから付ける
    expect(rules.find((r) => r.path === '/assets/*')?.detach).toEqual(['Cache-Control']);
    expect(effectiveHeaders(rules, '/assets/main-1.js')).toEqual({
      ...deliveryHeaders(),
      'Cache-Control': 'public, max-age=86400',
    });
    expect(effectiveHeaders(rules, '/runner/js/')).toEqual({
      ...CROSS_ORIGIN_ISOLATION_HEADERS,
      [CSP]: SANDBOX_RUNNER_CSP,
    });
    expect(effectiveHeaders(rules, '/runner/python/')).toEqual({
      ...CROSS_ORIGIN_ISOLATION_HEADERS,
      [CSP]: PYTHON_RUNNER_CSP,
    });
  });

  it('serves the Pyodide files with the Python runner CSP and cached for good, without CORS (#1414 / #1499)', () => {
    expect(effectiveHeaders(rules, '/runner/python/pyodide-0.27.0/pyodide.asm.wasm')).toEqual({
      ...CROSS_ORIGIN_ISOLATION_HEADERS,
      [CSP]: PYTHON_RUNNER_CSP,
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
  });

  it("serves the Wasmer workers with the page CSP plus 'unsafe-eval' and nothing else", () => {
    const worker = parseCsp(effectiveHeaders(rules, '/assets/wasm-runtime/browser-worker-1.js')[CSP] ?? '');
    expect(worker.get('script-src')).toEqual([...(csp().get('script-src') ?? []), "'unsafe-eval'"]);
    expect(new Map([...worker].filter(([name]) => name !== 'script-src'))).toEqual(
      new Map([...csp()].filter(([name]) => name !== 'script-src'))
    );
  });

  it('lets any origin read /version.json and never caches it, replacing the Pages default (#1506)', () => {
    expect(rules.find((r) => r.path === '/version.json')?.detach).toEqual(['Cache-Control']);
    expect(effectiveHeaders(rules, '/version.json')).toEqual({
      ...deliveryHeaders(),
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
  });

  it('reads back the same rules from the rendered _headers', () => {
    expect(parseHeadersFile(renderHeadersFile(rules))).toEqual(rules);
  });
});
