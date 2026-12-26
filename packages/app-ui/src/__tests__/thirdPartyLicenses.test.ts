/**
 * 外部のソフトウェアのライセンスの一覧 (#1415)。集める規則と本文の組み立て (`thirdPartyLicenses.ts`) に加えて、アプリの Vite 設定に入れる
 * プラグイン (`vite.ts` の `thirdPartyLicenses`) を小さなアプリの本番ビルドに掛け、バンドルに入ったものだけが載ることを見る。
 * 3 アプリの実際の一覧は `packages/e2e` の `production-build.spec.ts` が見る。
 */

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { build } from 'vite';
import { licensesNotBuiltMiddleware, thirdPartyLicenses, type ThirdPartyLicensesOptions } from '../../vite.js';
import {
  cssImports,
  licenseFilesIn,
  packageDirOf,
  packageEntries,
  renderThirdPartyLicenses,
  sourceUrlOf,
  type ThirdPartyEntry,
} from '../thirdPartyLicenses.js';
import { THIRD_PARTY_LICENSES_FILE, THIRD_PARTY_LICENSES_URL } from '../thirdPartyLicensesPath.js';

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'third-party-licenses-')));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(files: Record<string, string>): void {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
}

/** ESM のパッケージを `node_modules` に置く。`files` は本体のほかのファイル */
function writePackage(name: string, files: Record<string, string> = { LICENSE: `license of ${name}` }): string {
  const dir = `node_modules/${name}`;
  write({
    [`${dir}/package.json`]: JSON.stringify({
      name,
      version: '1.2.3',
      license: 'MIT',
      type: 'module',
      main: 'index.js',
    }),
    [`${dir}/index.js`]: `export const value = Date.now() + ${JSON.stringify(name)};`,
    ...Object.fromEntries(Object.entries(files).map(([file, content]) => [`${dir}/${file}`, content])),
  });
  return join(root, dir);
}

const entry = (name: string, version = '1.0.0'): ThirdPartyEntry => ({
  name,
  version,
  license: 'MIT',
  source: `https://example.test/${name}`,
  texts: [{ origin: 'LICENSE', text: `license of ${name}` }],
});

describe('packageDirOf', () => {
  it.each([
    ['/app/node_modules/chart.js/dist/chart.js', '/app/node_modules/chart.js'],
    ['/app/node_modules/@xterm/xterm/lib/xterm.mjs?worker&url', '/app/node_modules/@xterm/xterm'],
    ['/app/node_modules/a/node_modules/b/index.js', '/app/node_modules/a/node_modules/b'],
    ['C:\\app\\node_modules\\a\\index.js', 'C:/app/node_modules/a'],
    ['/app/packages/shared/src/index.ts', null],
    ['\0/app/node_modules/a/index.js?commonjs-proxy', null],
  ])('maps the module %j to the package directory %j', (id, expected) => {
    expect(packageDirOf(id)).toBe(expected);
  });
});

describe('cssImports', () => {
  it('finds every import form and skips comments and remote URLs', () => {
    const css = `/* @import "in-a-comment.css"; */
      @import "a/a.css"; @import 'b.css' layer(x); @import url(c.css); @import url("d.css");
      @import "https://example.test/e.css"; @import url(//example.test/f.css);`;
    expect(cssImports(css)).toEqual(['a/a.css', 'b.css', 'c.css', 'd.css']);
  });
});

describe('licenseFilesIn', () => {
  it('finds license, notice and vendored license files but no code and no nested packages', () => {
    const dir = writePackage('many', {
      'LICENSE-MIT': 'x',
      'license.md': 'x',
      COPYING: 'x',
      'NOTICE.txt': 'x',
      'ThirdPartyNotices.txt': 'x',
      'vendor/acorn.LICENSE': 'x',
      'license.js': 'x',
      'licensing-guide.txt': 'x',
      'node_modules/inner/LICENSE': 'x',
    });
    expect(licenseFilesIn(dir)).toEqual([
      'COPYING',
      'LICENSE-MIT',
      'NOTICE.txt',
      'ThirdPartyNotices.txt',
      'license.md',
      'vendor/acorn.LICENSE',
    ]);
  });
});

describe('sourceUrlOf', () => {
  it.each([
    ['processing/p5.js', 'https://github.com/processing/p5.js'],
    ['github:a/b', 'https://github.com/a/b'],
    [{ url: 'git+https://github.com/a/b.git' }, 'https://github.com/a/b'],
    [{ url: 'git://github.com/a/b.git' }, 'https://github.com/a/b'],
    ['git@github.com:a/b.git', 'https://github.com/a/b'],
    [{ url: 'git+ssh://git@github.com/a/b.git' }, 'https://github.com/a/b'],
    [undefined, 'https://www.npmjs.com/package/pkg/v/1.0.0'],
  ])('turns the repository %j into the browsable URL %s', (repository, expected) => {
    expect(sourceUrlOf({ name: 'pkg', version: '1.0.0', repository })).toBe(expected);
  });
});

describe('packageEntries', () => {
  it('throws with the package name when the package has no license text', () => {
    const dir = writePackage('no-license', { 'README.md': 'License: MIT' });
    expect(() => packageEntries(dir)).toThrow('no license text in npm package no-license@1.2.3');
  });

  it('adds the packages that jszip bundles into its distributed file', () => {
    const jszip = writePackage('jszip');
    for (const name of ['immediate', 'lie', 'pako', 'setimmediate']) writePackage(name);
    expect(packageEntries(jszip).map(({ name, note }) => [name, note])).toEqual([
      ['jszip', undefined],
      ...['immediate', 'lie', 'pako', 'setimmediate'].map((name) => [
        name,
        'Included in the distributed file of jszip 1.2.3.',
      ]),
    ]);
  });
});

describe('renderThirdPartyLicenses', () => {
  it('renders the same text for the same entries in any order, sorted by name and version without duplicates', () => {
    const entries = [entry('zlib'), entry('@scope/b'), entry('Alpha', '2.0.0'), entry('Alpha', '1.0.0'), entry('zlib')];
    const text = renderThirdPartyLicenses(entries);
    expect(renderThirdPartyLicenses([...entries].reverse())).toBe(text);
    expect(text.match(/^- .*$/gm)).toEqual([
      '- Alpha 1.0.0: MIT',
      '- Alpha 2.0.0: MIT',
      '- @scope/b 1.0.0: MIT',
      '- zlib 1.0.0: MIT',
    ]);
  });

  it('keeps the whole license text and changes only the line endings', () => {
    const text = 'Copyright © Ægir\r\n\r\n  indented\r\nlast line';
    const rendered = renderThirdPartyLicenses([{ ...entry('a'), texts: [{ origin: 'LICENSE', text }] }]);
    expect(rendered).toContain('[LICENSE]\n\nCopyright © Ægir\n\n  indented\nlast line\n');
  });

  it.each([[[]], [[{ origin: 'LICENSE', text: ' \n' }]]])(
    'throws with the name when the license text is %j',
    (texts) => {
      expect(() => renderThirdPartyLicenses([{ ...entry('blank'), texts }])).toThrow('blank@1.0.0');
    }
  );
});

describe('thirdPartyLicenses in a production build', () => {
  async function buildApp(options?: ThirdPartyLicensesOptions): Promise<string[]> {
    const licenses = thirdPartyLicenses(options);
    await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: licenses.plugins,
      worker: { format: 'es', plugins: () => licenses.workerPlugins },
      build: { target: 'esnext', assetsInlineLimit: 0 },
    });
    return readFileSync(join(root, 'dist', THIRD_PARTY_LICENSES_FILE), 'utf8').match(/^- .*(?=:)/gm) ?? [];
  }

  beforeEach(() => {
    write({
      'package.json': JSON.stringify({ name: 'app', dependencies: { unused: '1.2.3' } }),
      'index.html': '<!doctype html><script type="module" src="/main.js"></script>',
      'main.js': 'import { value } from "in-main"; console.log(value);',
    });
    for (const name of ['in-main', 'unused']) writePackage(name);
  });

  it('lists the packages whose code is in the bundle and not the ones that are only installed', async () => {
    expect(await buildApp()).toEqual(['- in-main 1.2.3']);
  });

  it('leaves out a package that tree shaking removed completely', async () => {
    writePackage('shaken');
    write({ 'main.js': 'import { value } from "in-main"; import * as shaken from "shaken"; console.log(value);' });
    write({ 'node_modules/shaken/index.js': 'export const value = 1;' });
    expect(await buildApp()).toEqual(['- in-main 1.2.3']);
  });

  it('lists a package that is only in a worker started by another worker', async () => {
    writePackage('in-nested-worker');
    write({
      'main.js': 'new Worker(new URL("./outer.js", import.meta.url), { type: "module" });',
      'outer.js': 'new Worker(new URL("./inner.js", import.meta.url), { type: "module" });',
      'inner.js': 'import { value } from "in-nested-worker"; postMessage(value);',
    });
    expect(await buildApp()).toEqual(['- in-nested-worker 1.2.3']);
  });

  it('lists a package that is only imported from CSS through another CSS file', async () => {
    writePackage('only-css', { LICENSE: 'x', 'css/a.css': '.a { color: red }' });
    write({
      'main.js': 'import "./main.css";',
      'main.css': '@import "nested/first.css";',
      'nested/first.css': '@import "only-css/css/a.css";',
    });
    expect(await buildApp()).toEqual(['- only-css 1.2.3']);
  });

  it('lists a package that is only used as a file that the CSS of the app refers to', async () => {
    writePackage('only-asset', { LICENSE: 'x', 'font.woff2': 'data' });
    write({
      'main.js': 'import "./main.css";',
      'main.css': '@font-face { font-family: a; src: url("only-asset/font.woff2"); }',
    });
    expect(await buildApp()).toEqual(['- only-asset 1.2.3']);
  });

  it('adds the packages and the entries that the app passes for files outside the bundle', async () => {
    const options = { packageDirs: [writePackage('copied')], entries: [entry('runtime')] };
    expect(await buildApp(options)).toEqual(['- copied 1.2.3', '- in-main 1.2.3', '- runtime 1.0.0']);
  });

  it('fails the build with the package name when a bundled package has no license text', async () => {
    rmSync(join(root, 'node_modules/in-main/LICENSE'));
    await expect(buildApp()).rejects.toThrow('no license text in npm package in-main@1.2.3');
  });
});

describe('licensesNotBuiltMiddleware', () => {
  function request(url: string) {
    const res = { statusCode: 0, setHeader: vi.fn(), end: vi.fn() };
    const next = vi.fn();
    licensesNotBuiltMiddleware({ url } as IncomingMessage, res as unknown as ServerResponse, next);
    return { res, passed: next.mock.calls.length > 0 };
  }

  it('answers the list URL on the dev server with a UTF-8 text that names the production build', () => {
    const { res } = request(`${THIRD_PARTY_LICENSES_URL}?x`);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'text/plain; charset=utf-8');
    expect(res.end.mock.calls[0]?.[0]).toContain('npm run build');
  });

  it('passes every other URL on', () => {
    expect(request('/').passed).toBe(true);
  });
});
