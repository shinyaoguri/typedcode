import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { RUNNER_PAGE_DIRS } from '@typedcode/code-runtime/delivery-paths';
import { P5_RUNNER_CSP, PYTHON_RUNNER_CSP, SANDBOX_RUNNER_CSP } from '@typedcode/code-runtime/origins';
import {
  apiOriginOf,
  CROSS_ORIGIN_ISOLATION_HEADERS,
  contentSecurityPolicyDirectives,
  deliveryHeaderRules,
  deliveryHeaders,
  devServerCrossOriginHeaders,
  effectiveHeaders,
  headerPathMatches,
  parseCsp,
  parseHeadersFile,
  renderHeadersFile,
  serializeCsp,
} from '../deliveryHeaders.js';

/**
 * editor の配信ヘッダ (#411 / #897)。生成した `_headers` と `vite preview` が同じ値を返すこと、CSP の下で実際に動くことは
 * e2e の `production-build.spec.ts` が見る。ここは CSP の中身 (directive と許可先) と、パスごとの規則を固定する。
 */

const API_URL = 'https://api.example.test/base/path';

function csp(apiUrl: string | undefined): Map<string, string[]> {
  return parseCsp(deliveryHeaders(apiUrl)['Content-Security-Policy']);
}

/** 実際の HTML が読む外部の配信元 (`<link href>` / `<script src>` の http(s)) */
function externalOriginsOf(relativeHtmlPath: string): string[] {
  const html = readFileSync(fileURLToPath(new URL(relativeHtmlPath, import.meta.url)), 'utf8');
  const origins = [...html.matchAll(/<(?:link|script)\b[^>]*\b(?:href|src)="(https?:\/\/[^"]+)"/g)].map(
    (m) => new URL(String(m[1])).origin
  );
  return [...new Set(origins)];
}

describe('deliveryHeaders', () => {
  it('locks the baseline directives the issue requires (default-src, object-src, base-uri, frame-ancestors)', () => {
    const p = csp(API_URL);
    expect(p.get('default-src')).toEqual(["'self'"]);
    expect(p.get('object-src')).toEqual(["'none'"]);
    expect(p.get('base-uri')).toEqual(["'self'"]);
    expect(p.get('frame-ancestors')).toEqual(["'self'"]);
  });

  it("allows WebAssembly compilation with 'wasm-unsafe-eval' for Wasmer and Pyodide", () => {
    expect(csp(API_URL).get('script-src')).toContain("'wasm-unsafe-eval'");
  });

  it("keeps 'unsafe-inline' and 'unsafe-eval' out of the app pages' script-src (#897)", () => {
    for (const directive of ['script-src', 'default-src']) {
      const sources = csp(API_URL).get(directive) ?? [];
      expect(sources, directive).not.toContain("'unsafe-inline'");
      expect(sources, directive).not.toContain("'unsafe-eval'");
    }
  });

  it('lets the app pages frame the same-origin runner pages', () => {
    expect(csp(API_URL).get('frame-src')).toContain("'self'");
  });

  it('allows only listed hosts and never a wildcard or a bare scheme for network sources', () => {
    const tooBroad = /^(\*|https?:|wss?:|https?:\/\/\*.*)$/;
    for (const [directive, sources] of csp(API_URL)) {
      for (const source of sources) {
        expect(tooBroad.test(source), `${directive} ${source}`).toBe(false);
      }
    }
  });

  it('pins the full set of external hosts to the ones the app itself uses', () => {
    const hosts = new Set<string>();
    for (const sources of csp(API_URL).values()) {
      for (const source of sources) {
        if (/^https?:\/\//.test(source)) hosts.add(source);
      }
    }
    expect([...hosts].sort()).toEqual(
      [
        'https://api.example.test',
        'https://assets.typedcode.dev',
        'https://challenges.cloudflare.com',
        'https://cloudflareinsights.com',
        'https://static.cloudflareinsights.com',
      ].sort()
    );
  });

  it('puts the origin of VITE_API_URL (without its path) in connect-src', () => {
    expect(csp('https://api.example.test/base/path').get('connect-src')).toContain('https://api.example.test');
    expect(csp('http://localhost:8787').get('connect-src')).toContain('http://localhost:8787');
  });

  it('leaves the API out of connect-src when VITE_API_URL is empty', () => {
    for (const empty of [undefined, '', '  ']) {
      expect(
        csp(empty)
          .get('connect-src')
          ?.some((s) => s.includes('api.example.test'))
      ).toBe(false);
      expect(apiOriginOf(empty)).toBeNull();
    }
  });

  it('stops the build on a VITE_API_URL that is not an http(s) URL', () => {
    expect(() => deliveryHeaders('not a url')).toThrow(/VITE_API_URL/);
    expect(() => deliveryHeaders('ftp://api.example.test')).toThrow(/VITE_API_URL/);
  });

  it('leaves Pyodide and PyPI to the Python runner page, which no longer inherits the app policy', () => {
    const app = serializeCsp(contentSecurityPolicyDirectives(API_URL));
    expect(app).not.toMatch(/jsdelivr|pypi|pythonhosted/);
    expect(PYTHON_RUNNER_CSP).toMatch(/jsdelivr/);
  });

  // verify と author は別の origin で自分の CSP を持つ (#857 / #858。それぞれの deliveryHeaders.test.ts が同じことを見る)
  it('links no stylesheet or script from another origin in the editor page (#1413)', () => {
    expect(externalOriginsOf('../../../index.html')).toEqual([]);
  });

  it('keeps cross-origin isolation (COOP same-origin, COEP credentialless) next to the CSP', () => {
    const headers = deliveryHeaders(API_URL);
    expect(headers).toMatchObject(CROSS_ORIGIN_ISOLATION_HEADERS);
    expect(CROSS_ORIGIN_ISOLATION_HEADERS).toEqual({
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    });
  });
});

const CSP = 'Content-Security-Policy';
const COOP = 'Cross-Origin-Opener-Policy';
const COEP = 'Cross-Origin-Embedder-Policy';
const CORP = 'Cross-Origin-Resource-Policy';
/** 入口が共有する部品の COOP / COEP / CORP (#1049) */
const SHARED_PART = { [COOP]: 'same-origin', [COEP]: 'require-corp', [CORP]: 'cross-origin' };
/** `/assets/*` だけに付くキャッシュの規則 (#1469) */
const ASSETS_CACHE = { 'Cache-Control': 'public, max-age=86400' };
const rules = () => deliveryHeaderRules(API_URL);
const rule = (path: string) => rules().find((r) => r.path === path);

describe('deliveryHeaderRules', () => {
  it('puts the app headers under /* first, so that the narrower rules below can replace its COEP and CSP', () => {
    expect(rules()[0]).toEqual({ path: '/*', detach: [], headers: deliveryHeaders(API_URL) });
    expect(rules().map((r) => r.path)).toEqual([
      '/*',
      // SEB 用の入口の文書と、入口が共有する部品 (#1049)
      '/seb',
      '/seb/*',
      '/assets/*',
      '/runner/*',
      '/runner/js/*',
      '/runner/python/*',
      '/runner/p5/*',
      // author の assets (`/author-assets/`) は持たない: author は別の origin で自分の `_headers` を持つ (#858)
      '/assets/wasm-runtime/*',
      '/runner/python/pyodide-0.27.0/*',
      '/version.json',
    ]);
  });

  it('detaches the inherited CSP before setting the runner CSP on each runner page directory', () => {
    expect(rule('/runner/js/*')).toEqual({
      path: '/runner/js/*',
      detach: [CSP],
      headers: { [CSP]: SANDBOX_RUNNER_CSP },
    });
    expect(rule('/runner/python/*')).toEqual({
      path: '/runner/python/*',
      detach: [CSP],
      headers: { [CSP]: PYTHON_RUNNER_CSP },
    });
    expect(rule('/runner/p5/*')).toEqual({
      path: '/runner/p5/*',
      detach: [CSP],
      headers: { [CSP]: P5_RUNNER_CSP, 'Access-Control-Allow-Origin': '*' },
    });
  });

  it("gives the editor's Wasmer worker directory the app CSP plus 'unsafe-eval' and nothing else", () => {
    const app = csp(API_URL);
    for (const dir of ['assets']) {
      const r = rule(`/${dir}/wasm-runtime/*`);
      expect(r?.detach, dir).toEqual([CSP]);
      const worker = parseCsp(r?.headers[CSP] ?? '');
      expect(worker.get('script-src')).toEqual([...(app.get('script-src') ?? []), "'unsafe-eval'"]);
      expect(new Map([...worker].filter(([name]) => name !== 'script-src'))).toEqual(
        new Map([...app].filter(([name]) => name !== 'script-src'))
      );
    }
  });
});

describe('effectiveHeaders', () => {
  it('serves app pages with the app CSP and cross-origin isolation', () => {
    for (const path of ['/', '/casual', '/exam', '/w/exam/seb', '/w/class/seb/classroom', '/exsm']) {
      expect(effectiveHeaders(rules(), path), path).toEqual(deliveryHeaders(API_URL));
    }
  });

  it('serves the documents below the SEB entry with COEP require-corp and everything else like the app pages', () => {
    for (const path of ['/seb', '/seb/', '/seb/casual', '/seb/w/class/week-1/classroom', '/seb/w/exam/midterm/B']) {
      expect(effectiveHeaders(rules(), path), path).toEqual({ ...deliveryHeaders(API_URL), [COEP]: 'require-corp' });
    }
  });

  it('keeps COEP credentialless on paths that only look like the SEB entry', () => {
    for (const path of ['/sebx', '/sebx/casual', '/seb-probe.html', '/SEB/casual']) {
      expect(effectiveHeaders(rules(), path)[COEP], path).toBe('credentialless');
    }
  });

  it('serves the assets, which every entry shares, with require-corp, CORP cross-origin and the app CSP', () => {
    for (const path of ['/assets/main-1.js', '/assets/poswWorker-1.js']) {
      expect(effectiveHeaders(rules(), path), path).toEqual({
        ...deliveryHeaders(API_URL),
        ...SHARED_PART,
        ...ASSETS_CACHE,
      });
    }
  });

  it('lets the browser reuse the hashed assets without asking the server, and nothing else (#1469)', () => {
    // Pages は Cache-Control を既定で付けるので、外してから付ける (重ねると 2 つの値がつながる)
    expect(rule('/assets/*')?.detach).toContain('Cache-Control');
    for (const path of ['/', '/casual', '/seb', '/seb/casual', '/runner/js/', '/runner/python/', '/runner/p5/']) {
      expect(effectiveHeaders(rules(), path), path).not.toHaveProperty('Cache-Control');
    }
  });

  it('lets any origin read /version.json and never caches it, replacing the Pages default (#1506)', () => {
    expect(rule('/version.json')?.detach).toEqual(['Cache-Control']);
    expect(effectiveHeaders(rules(), '/version.json')).toEqual({
      ...deliveryHeaders(API_URL),
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    });
  });

  it('ends up with a single COEP, CORP and CSP on every path where several rules overlap', () => {
    const runnerPaths = Object.values(RUNNER_PAGE_DIRS).map((dir) => `/${dir}/`);
    for (const path of [...runnerPaths, '/assets/wasm-runtime/browser-worker-1.js', '/seb/casual']) {
      const headers = effectiveHeaders(rules(), path);
      expect(headers[COEP], path).toBe('require-corp');
      expect([undefined, 'cross-origin'], path).toContain(headers[CORP]);
      expect(headers[CSP]?.match(/default-src/g), path).toHaveLength(1);
    }
  });

  it('serves the runner pages with exactly the runner CSP and the cross-origin headers of a shared part', () => {
    for (const [path, policy] of [
      ['/runner/js/', SANDBOX_RUNNER_CSP],
      ['/runner/js/runner-abc.js', SANDBOX_RUNNER_CSP],
      ['/runner/python/', PYTHON_RUNNER_CSP],
    ] as const) {
      expect(effectiveHeaders(rules(), path), path).toEqual({ ...SHARED_PART, [CSP]: policy });
    }
  });

  it('serves the Pyodide files as a shared part cached for good, without CORS (#1414 / #1499)', () => {
    // SEB 用の入口 (`require-corp`) からも読めるように、COEP と CORP は共有の部品のまま
    expect(effectiveHeaders(rules(), '/runner/python/pyodide-0.27.0/pyodide.asm.wasm')).toEqual({
      ...SHARED_PART,
      [CSP]: PYTHON_RUNNER_CSP,
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
  });

  it("serves the Wasmer workers with the app CSP plus 'unsafe-eval'", () => {
    const headers = effectiveHeaders(rules(), '/assets/wasm-runtime/browser-worker-1.js');
    expect(headers).toEqual({
      ...SHARED_PART,
      ...ASSETS_CACHE,
      [CSP]: rule('/assets/wasm-runtime/*')?.headers[CSP],
    });
    expect(parseCsp(headers[CSP] ?? '').get('script-src')).toContain("'unsafe-eval'");
  });

  it('joins a header set by two matching rules, as Pages does, unless the later rule detaches it first', () => {
    const joined = effectiveHeaders(
      [
        { path: '/*', detach: [], headers: { A: '1', B: '1' } },
        { path: '/x/*', detach: [], headers: { a: '2' } },
        { path: '/x/*', detach: ['b'], headers: { B: '2' } },
      ],
      '/x/y'
    );
    expect(joined).toEqual({ A: '1, 2', B: '2' });
  });
});

describe('devServerCrossOriginHeaders', () => {
  const crossOriginOnly = (path: string) => {
    const { [CSP]: _csp, ...headers } = effectiveHeaders(rules(), path);
    return headers;
  };

  it('gives documents and runner pages the same COOP, COEP and CORP as the production rules', () => {
    for (const path of ['/', '/casual', '/w/exam/a.b', '/seb', '/seb/casual', '/seb/w/exam/a.b', '/runner/python/']) {
      expect(devServerCrossOriginHeaders(path), path).toEqual(crossOriginOnly(path));
    }
  });

  it('treats what Vite serves before bundling as shared parts, like /assets/ in production', () => {
    for (const path of [
      '/@vite/client',
      '/@fs/repo/node_modules/vite/dist/client/env.mjs',
      '/@id/__x00__virtual',
      '/src/main.ts',
      '/node_modules/.vite/deps/monaco-editor.js',
    ]) {
      expect(devServerCrossOriginHeaders(path), path).toEqual(SHARED_PART);
    }
  });
});

describe('headerPathMatches', () => {
  it('treats * as any run of characters (including none) and everything else literally', () => {
    expect(headerPathMatches('/runner/js/*', '/runner/js/')).toBe(true);
    expect(headerPathMatches('/runner/js/*', '/runner/js/a/b.js')).toBe(true);
    expect(headerPathMatches('/runner/js/*', '/runner/jsx/')).toBe(false);
    expect(headerPathMatches('/runner/js/*', '/runner/js')).toBe(false);
    expect(headerPathMatches('/a.b', '/aXb')).toBe(false);
  });
});

describe('_headers file', () => {
  it('renders every rule, with detach lines before the headers they replace, and reads back to the same rules', () => {
    const text = renderHeadersFile(rules());
    expect(text.startsWith('/*\n')).toBe(true);
    expect(text).toContain(`/runner/js/*\n  ! ${CSP}\n  ${CSP}: ${SANDBOX_RUNNER_CSP}\n`);
    expect(parseHeadersFile(text)).toEqual(rules());
  });

  it('rejects a malformed or repeated detach line', () => {
    expect(() => parseHeadersFile('/*\n  !\n')).toThrow(/detach/);
    expect(() => parseHeadersFile('/*\n  ! A\n  ! A\n')).toThrow(/detach/);
  });

  it('rejects a duplicated header under one path, which Pages would send twice', () => {
    expect(() => parseHeadersFile('/*\n  A: 1\n  A: 2\n')).toThrow(/duplicate/);
  });

  it('serializes directives in order with sources separated by spaces', () => {
    expect(
      serializeCsp([
        ['default-src', ["'self'"]],
        ['img-src', ["'self'", 'data:']],
      ])
    ).toBe("default-src 'self'; img-src 'self' data:");
    expect(contentSecurityPolicyDirectives(API_URL)[0]).toEqual(['default-src', ["'self'"]]);
  });
});
