/**
 * runner のページ (#897)。iframe に `src=` で読ませる静的なページの HTML とスクリプトの形を確かめる:
 * HTML は CSP の `<meta>` と、同じディレクトリの hash 付きのスクリプト 1 本だけを持ち (inline script なし)、
 * 親が読む URL はスクリプトの hash で版が付く。
 */

import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { RUNNER_PAGE_DIRS } from '../../deliveryPaths.js';
import { P5_RUNNER_CSP, PYTHON_RUNNER_CSP, SANDBOX_RUNNER_CSP } from '../../origins.js';
import { PYODIDE_FILE_NAMES, PYODIDE_FILE_TYPES, type PyodideLibrary } from '../python/pyodideLibrary.js';
import {
  buildRunnerPageHtml,
  buildRunnerPages,
  type P5Library,
  RUNNER_PAGE_CSP,
  type RunnerPageFile,
} from '../runnerPages.js';

/** テスト用の hash: 中身の長さ (中身が変われば変わる) */
const lengthHash = (text: string) => `h${text.length}`;

const P5: P5Library = { version: '9.8.7', script: '/* p5 */', license: 'LICENSE TEXT' };

const bytes = (text: string) => new TextEncoder().encode(text);
const PYODIDE: PyodideLibrary = {
  version: '9.8.7',
  files: {
    'pyodide.js': bytes('JS'),
    'pyodide.asm.js': bytes('ASM'),
    'pyodide.asm.wasm': new Uint8Array([0, 0x61, 0x73, 0x6d, 0xff]),
    'python_stdlib.zip': new Uint8Array([0x50, 0x4b, 0xff]),
    'pyodide-lock.json': bytes(
      JSON.stringify({ info: { version: '9.8.7' }, packages: { six: { file_name: 'six-1.whl', sha256: 'ab' } } })
    ),
  },
};

const textOf = (file: RunnerPageFile | undefined): string => {
  if (typeof file?.source !== 'string') throw new Error(`not a text file: ${file?.fileName}`);
  return file.source;
};

describe('buildRunnerPages', () => {
  it('builds a page for each runner directory, versioned by the hash of its script', () => {
    const pages = buildRunnerPages(lengthHash, P5, PYODIDE);
    expect(pages.map((p) => p.kind)).toEqual(['js', 'python', 'p5']);
    for (const page of pages) {
      const dir = RUNNER_PAGE_DIRS[page.kind];
      const [html, script] = page.files;
      const version = lengthHash(textOf(script));
      expect(page.url).toBe(`/${dir}/?v=${version}`);
      expect(html?.fileName).toBe(`${dir}/index.html`);
      expect(script?.fileName).toBe(`${dir}/runner-${version}.js`);
      expect(html?.source).toContain(`<script src="./runner-${version}.js"></script>`);
    }
  });

  it('puts each runner CSP in the page and loads exactly one external script, with no inline script', () => {
    expect(RUNNER_PAGE_CSP).toEqual({ js: SANDBOX_RUNNER_CSP, python: PYTHON_RUNNER_CSP, p5: P5_RUNNER_CSP });
    for (const page of buildRunnerPages(lengthHash, P5, PYODIDE)) {
      const html = textOf(page.files[0]);
      expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${RUNNER_PAGE_CSP[page.kind]}">`);
      expect(html.match(/<script\b[^>]*>/g)).toEqual([expect.stringMatching(/^<script src="\.\/runner-[^"]+\.js">$/)]);
      expect(html).toMatch(/<script [^>]*><\/script>/);
    }
  });

  it('emits classic scripts that parse (no module syntax, no build-time placeholders)', () => {
    for (const page of buildRunnerPages(lengthHash, P5, PYODIDE)) {
      const source = textOf(page.files[1]);
      expect(() => new vm.Script(source)).not.toThrow();
      expect(source).not.toMatch(/\bimport\s*[{(*]|\bexport\s/);
    }
  });

  it('resolves URLs under the app base', () => {
    expect(buildRunnerPages(lengthHash, P5, PYODIDE, '/app').map((p) => p.url.split('?')[0])).toEqual([
      '/app/runner/js/',
      '/app/runner/python/',
      '/app/runner/p5/',
    ]);
  });

  it('delivers p5 unmodified in its own versioned file, with the license text and the source location beside it (#1295)', () => {
    const p5 = buildRunnerPages(lengthHash, P5, PYODIDE).find((page) => page.kind === 'p5');
    const [, runner, library, license, notice] = p5?.files ?? [];
    expect(library).toMatchObject({ fileName: 'runner/p5/p5-9.8.7.min.js', source: P5.script });
    expect(license).toMatchObject({ fileName: 'runner/p5/p5-license.txt', source: P5.license });
    expect(notice?.source).toContain('https://github.com/processing/p5.js/tree/v9.8.7');
    expect(notice?.source).toContain('GNU Lesser General Public License v2.1');
    expect(runner?.source).toContain('"p5-9.8.7.min.js"');
  });

  it('delivers Pyodide in a versioned directory below the Python page, unmodified except for the lock file (#1414)', () => {
    const python = buildRunnerPages(lengthHash, P5, PYODIDE).find((page) => page.kind === 'python');
    const files = new Map((python?.files ?? []).map((file) => [file.fileName, file]));
    for (const name of PYODIDE_FILE_NAMES) {
      const file = files.get(`runner/python/pyodide-9.8.7/${name}`);
      expect(file, name).toMatchObject({ contentType: PYODIDE_FILE_TYPES[name], cors: true });
      if (name !== 'pyodide-lock.json') expect(file?.source, name).toBe(PYODIDE.files[name]);
    }
    const lock = JSON.parse(textOf(files.get('runner/python/pyodide-9.8.7/pyodide-lock.json')));
    expect(new URL(lock.packages.six.file_name).href).toMatch(/^https:\/\/cdn\.jsdelivr\.net\/.*\/six-1\.whl$/);
    expect(textOf(files.get('runner/python/pyodide-9.8.7/pyodide-notice.txt'))).toContain('Mozilla Public License 2.0');
  });
});

describe('buildRunnerPageHtml', () => {
  it('refuses a script name that would break out of the attribute or the directory', () => {
    expect(() => buildRunnerPageHtml('js', '../x.js')).toThrow(/bad script file name/);
    expect(() => buildRunnerPageHtml('js', 'a".js')).toThrow(/bad script file name/);
  });
});
