/**
 * runner のページ (#897)。iframe に `src=` で読ませる静的なページの HTML とスクリプトの形を確かめる:
 * HTML は CSP の `<meta>` と、同じディレクトリの hash 付きのスクリプト 1 本だけを持ち (inline script なし)、
 * 親が読む URL はスクリプトの hash で版が付く。
 */

import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { RUNNER_PAGE_DIRS } from '../../deliveryPaths.js';
import { P5_RUNNER_CSP, PYTHON_RUNNER_CSP, SANDBOX_RUNNER_CSP } from '../../origins.js';
import { buildRunnerPageHtml, buildRunnerPages, type P5Library, RUNNER_PAGE_CSP } from '../runnerPages.js';

/** テスト用の hash: 中身の長さ (中身が変われば変わる) */
const lengthHash = (text: string) => `h${text.length}`;

const P5: P5Library = { version: '9.8.7', script: '/* p5 */', license: 'LICENSE TEXT' };

describe('buildRunnerPages', () => {
  it('builds a page for each runner directory, versioned by the hash of its script', () => {
    const pages = buildRunnerPages(lengthHash, P5);
    expect(pages.map((p) => p.kind)).toEqual(['js', 'python', 'p5']);
    for (const page of pages) {
      const dir = RUNNER_PAGE_DIRS[page.kind];
      const [html, script] = page.files;
      const version = lengthHash(script?.source ?? '');
      expect(page.url).toBe(`/${dir}/?v=${version}`);
      expect(html?.fileName).toBe(`${dir}/index.html`);
      expect(script?.fileName).toBe(`${dir}/runner-${version}.js`);
      expect(html?.source).toContain(`<script src="./runner-${version}.js"></script>`);
    }
  });

  it('puts each runner CSP in the page and loads exactly one external script, with no inline script', () => {
    expect(RUNNER_PAGE_CSP).toEqual({ js: SANDBOX_RUNNER_CSP, python: PYTHON_RUNNER_CSP, p5: P5_RUNNER_CSP });
    for (const page of buildRunnerPages(lengthHash, P5)) {
      const html = page.files[0]?.source ?? '';
      expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${RUNNER_PAGE_CSP[page.kind]}">`);
      expect(html.match(/<script\b[^>]*>/g)).toEqual([expect.stringMatching(/^<script src="\.\/runner-[^"]+\.js">$/)]);
      expect(html).toMatch(/<script [^>]*><\/script>/);
    }
  });

  it('emits classic scripts that parse (no module syntax, no build-time placeholders)', () => {
    for (const page of buildRunnerPages(lengthHash, P5)) {
      const source = page.files[1]?.source ?? '';
      expect(() => new vm.Script(source)).not.toThrow();
      expect(source).not.toMatch(/\bimport\s*[{(*]|\bexport\s/);
    }
  });

  it('resolves URLs under the app base', () => {
    expect(buildRunnerPages(lengthHash, P5, '/app').map((p) => p.url.split('?')[0])).toEqual([
      '/app/runner/js/',
      '/app/runner/python/',
      '/app/runner/p5/',
    ]);
  });

  it('delivers p5 unmodified in its own versioned file, with the license text and the source location beside it (#1295)', () => {
    const p5 = buildRunnerPages(lengthHash, P5).find((page) => page.kind === 'p5');
    const [, runner, library, license, notice] = p5?.files ?? [];
    expect(library).toMatchObject({ fileName: 'runner/p5/p5-9.8.7.min.js', source: P5.script });
    expect(license).toMatchObject({ fileName: 'runner/p5/p5-license.txt', source: P5.license });
    expect(notice?.source).toContain('https://github.com/processing/p5.js/tree/v9.8.7');
    expect(notice?.source).toContain('GNU Lesser General Public License v2.1');
    expect(runner?.source).toContain('"p5-9.8.7.min.js"');
  });
});

describe('buildRunnerPageHtml', () => {
  it('refuses a script name that would break out of the attribute or the directory', () => {
    expect(() => buildRunnerPageHtml('js', '../x.js')).toThrow(/bad script file name/);
    expect(() => buildRunnerPageHtml('js', 'a".js')).toThrow(/bad script file name/);
  });
});
