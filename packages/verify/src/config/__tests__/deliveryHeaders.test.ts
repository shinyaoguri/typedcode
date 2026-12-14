import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  effectiveHeaders,
  parseCsp,
  parseHeadersFile,
  renderHeadersFile,
} from '../../../../../scripts/pages-headers.mjs';
import {
  CROSS_ORIGIN_ISOLATION_HEADERS,
  contentSecurityPolicyDirectives,
  deliveryHeaderRules,
  deliveryHeaders,
} from '../deliveryHeaders.js';

/**
 * verify の配信ヘッダ (#857)。生成した `_headers` と `vite preview` が同じ値を返すこと、CSP の下で検証が動くことは
 * e2e の `production-build.spec.ts` が見る。ここは CSP の中身 (directive と許可先) を固定する。
 */

const CSP = 'Content-Security-Policy';

function csp(): Map<string, string[]> {
  return parseCsp(deliveryHeaders()[CSP] ?? '');
}

function allSources(): string[] {
  return [...csp().values()].flat();
}

describe('verify deliveryHeaders', () => {
  it('locks the baseline directives (default-src, object-src, base-uri, frame-ancestors, frame-src)', () => {
    const p = csp();
    expect(p.get('default-src')).toEqual(["'self'"]);
    expect(p.get('object-src')).toEqual(["'none'"]);
    expect(p.get('base-uri')).toEqual(["'self'"]);
    expect(p.get('frame-ancestors')).toEqual(["'self'"]);
    expect(p.get('frame-src')).toEqual(["'none'"]);
  });

  it("keeps 'unsafe-inline', 'unsafe-eval', 'wasm-unsafe-eval' and blob: out of script-src", () => {
    const script = csp().get('script-src') ?? [];
    expect(script).toContain("'self'");
    for (const source of ["'unsafe-inline'", "'unsafe-eval'", "'wasm-unsafe-eval'", 'blob:']) {
      expect(script).not.toContain(source);
    }
  });

  it('never allows Turnstile, the signing API or the clang assets, which verify does not use', () => {
    for (const source of allSources()) {
      expect(source).not.toMatch(/challenges\.cloudflare\.com|assets\.typedcode\.dev|localhost|workers\.dev|api\./);
    }
    expect(csp().get('connect-src')).toEqual(["'self'", 'https://cloudflareinsights.com']);
  });

  it('pins the full set of external hosts to Font Awesome and Web Analytics', () => {
    const hosts = new Set(allSources().filter((source) => /^https?:\/\//.test(source)));
    expect([...hosts].sort()).toEqual(
      ['https://cdnjs.cloudflare.com', 'https://cloudflareinsights.com', 'https://static.cloudflareinsights.com'].sort()
    );
  });

  it('allows every external stylesheet and script the verify page links to', () => {
    const html = readFileSync(fileURLToPath(new URL('../../../index.html', import.meta.url)), 'utf8');
    const linked = [...html.matchAll(/<(?:link|script)\b[^>]*\b(?:href|src)="(https?:\/\/[^"]+)"/g)].map(
      (m) => new URL(String(m[1])).origin
    );
    expect(linked.length).toBeGreaterThan(0);
    const allowed = new Set([...(csp().get('style-src') ?? []), ...(csp().get('script-src') ?? [])]);
    for (const origin of linked) expect(allowed.has(origin), origin).toBe(true);
  });

  it('runs the verification worker from the same origin and shows screenshots from blob URLs', () => {
    expect(csp().get('worker-src')).toEqual(["'self'"]);
    expect(csp().get('img-src')).toEqual(["'self'", 'data:', 'blob:']);
  });

  it('keeps cross-origin isolation (COOP same-origin, COEP credentialless) next to the CSP', () => {
    expect(deliveryHeaders()).toMatchObject(CROSS_ORIGIN_ISOLATION_HEADERS);
    expect(CROSS_ORIGIN_ISOLATION_HEADERS).toEqual({
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    });
  });

  it('starts the policy with default-src', () => {
    expect(contentSecurityPolicyDirectives()[0]).toEqual(['default-src', ["'self'"]]);
  });
});

describe('verify deliveryHeaderRules', () => {
  it('serves every path with the same headers from a single /* rule, and reads back from the rendered _headers', () => {
    const rules = deliveryHeaderRules();
    expect(rules).toEqual([{ path: '/*', detach: [], headers: deliveryHeaders() }]);
    for (const path of ['/', '/index.html', '/assets/main-1.js', '/assets/verificationWorker-1.js']) {
      expect(effectiveHeaders(rules, path), path).toEqual(deliveryHeaders());
    }
    expect(parseHeadersFile(renderHeadersFile(rules))).toEqual(rules);
  });
});
