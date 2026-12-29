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

  it('pins the full set of external hosts to Web Analytics', () => {
    const hosts = new Set(allSources().filter((source) => /^https?:\/\//.test(source)));
    expect([...hosts].sort()).toEqual(
      ['https://cloudflareinsights.com', 'https://static.cloudflareinsights.com'].sort()
    );
  });

  it('links no stylesheet or script from another origin in the verify page (#1413)', () => {
    const html = readFileSync(fileURLToPath(new URL('../../../index.html', import.meta.url)), 'utf8');
    const linked = [...html.matchAll(/<(?:link|script)\b[^>]*\b(?:href|src)="(https?:\/\/[^"]+)"/g)].map(
      (m) => new URL(String(m[1])).origin
    );
    expect(linked).toEqual([]);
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

/** `/version.json` に足すヘッダ (#1506) */
const VERSION_FILE = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };

describe('verify deliveryHeaderRules', () => {
  it('serves every path of the verifier with the same headers, and reads back from the rendered _headers', () => {
    const rules = deliveryHeaderRules();
    expect(rules.map((r) => r.path)).toEqual(['/*', '/version.json']);
    expect(rules[0]).toEqual({ path: '/*', detach: [], headers: deliveryHeaders() });
    for (const path of ['/', '/index.html', '/assets/main-1.js', '/assets/verificationWorker-1.js', '/status/']) {
      expect(effectiveHeaders(rules, path), path).toEqual(deliveryHeaders());
    }
    expect(parseHeadersFile(renderHeadersFile(rules))).toEqual(rules);
  });

  it('lets any origin read /version.json and never caches it, replacing the Pages default (#1506)', () => {
    const rules = deliveryHeaderRules();
    expect(rules.find((r) => r.path === '/version.json')?.detach).toEqual(['Cache-Control']);
    expect(effectiveHeaders(rules, '/version.json')).toEqual({ ...deliveryHeaders(), ...VERSION_FILE });
  });
});

describe('verify deliveryHeaderRules with the status page (#1506)', () => {
  const rules = deliveryHeaderRules({
    statusPage: { editor: 'https://dev.typedcode.pages.dev', author: 'https://dev.author.pages.dev' },
  });

  it('leaves the verifier itself with the same headers as a build without the page', () => {
    for (const path of ['/', '/assets/main-1.js', '/version.json']) {
      expect(effectiveHeaders(rules, path), path).toEqual(effectiveHeaders(deliveryHeaderRules(), path));
    }
  });

  it('widens only connect-src on the page, to the environments, their Workers and the GitHub API', () => {
    const page = parseCsp(effectiveHeaders(rules, '/status/')[CSP] ?? '');
    expect(page.get('connect-src')).toEqual([
      "'self'",
      'https://dev.typedcode.pages.dev',
      'https://dev.author.pages.dev',
      'https://beta.typedcode.dev',
      'https://verify-beta.typedcode.dev',
      'https://author-beta.typedcode.dev',
      'https://typedcode.dev',
      'https://verify.typedcode.dev',
      'https://author.typedcode.dev',
      'https://*.workers.dev',
      'https://*.typedcode.dev',
      'https://*.typedcode-verify.pages.dev',
      'https://*.typedcode.pages.dev',
      'https://*.typedcode-author.pages.dev',
      'https://api.github.com',
      'https://cloudflareinsights.com',
    ]);
    expect(new Map([...page].filter(([name]) => name !== 'connect-src'))).toEqual(
      new Map([...csp()].filter(([name]) => name !== 'connect-src'))
    );
  });
});
