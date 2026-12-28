/**
 * 3 つのアプリが書く Codicons の名前 (#1446 / #1551)。Codicons に無い名前や、読み込んでいない Font Awesome のクラスは、画面では
 * 空白になるだけで気づきにくいので、3 つのアプリと app-ui が書いている名前を、入れた版の実物と照合する。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';

const PACKAGES = join(import.meta.dirname, '../../..');
const require = createRequire(import.meta.url);

/** アプリのソース。テストは画面に出ないので除く */
function sources(app: string): { file: string; text: string }[] {
  const root = join(PACKAGES, app);
  const files = readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.(?:ts|css|html)$/.test(name) && !name.includes('__tests__'))
    .map((name) => join(root, 'src', name));
  return [...files, ...(app === 'app-ui' ? [] : [join(root, 'index.html')])].map((path) => ({
    file: relative(PACKAGES, path),
    text: readFileSync(path, 'utf8'),
  }));
}

const APPS = [...sources('author'), ...sources('verify')];
const ALL = [...APPS, ...sources('editor'), ...sources('app-ui')];

const find = (files: typeof ALL, pattern: RegExp): string[] =>
  files.flatMap(({ file, text }) => [...text.matchAll(pattern)].map((match) => `${file}: ${match[1] ?? match[0]}`));

/** 入れた版の Codicons の、名前と文字 */
const codicons = new Map(
  [
    ...readFileSync(require.resolve('@vscode/codicons/dist/codicon.css'), 'utf8').matchAll(
      /^\.codicon-([a-z0-9-]+):before \{ content: "\\([0-9a-f]+)"/gm
    ),
  ].map((match) => [match[1] as string, Number.parseInt(match[2] as string, 16)])
);
/** アイコンの名前ではないもの: 回す印のクラスと、CSS がその動きを指す名前 */
const NOT_ICONS = new Set(['modifier-spin', 'spin']);

it('every codicon name written in the three apps and the shared parts exists in the installed codicons', () => {
  const used = find(ALL, /(?<!--)codicon-([a-z0-9-]*)/g);
  expect(used.length).toBeGreaterThan(100);
  // 名前を継ぎ足して組み立てると、途中までの名前 (`codicon-` や `codicon-arrow-`) がここで落ちる
  const unknown = used.filter((entry) => {
    const name = entry.slice(entry.indexOf(': ') + 2);
    return !codicons.has(name) && !NOT_ICONS.has(name);
  });
  expect(unknown).toEqual([]);
});

it('every codicon name comes with the base class that selects the font', () => {
  const markup = ALL.filter(({ file }) => !file.endsWith('.css'));
  expect(find(markup, /(?<!\bcodicon )\bcodicon-(?!modifier-)[a-z0-9-]*/g)).toEqual([]);
});

it('the author app and the verify app name no Font Awesome class', () => {
  expect(find(APPS, /(?<![\w-])(?:fas|fab|fa-[a-z][\w-]*)\b|font-?awesome/gi)).toEqual([]);
});

// /author と editor では Monaco が同じ font-family 名 `codicon` で自分の font を宣言し、後に宣言した方が使われる
it('every icon the author app, the editor and the shared parts use is the same character in the font that Monaco brings', () => {
  const library = require.resolve('monaco-editor/base/common/codiconsLibrary');
  const monaco = new Map(
    [...readFileSync(library, 'utf8').matchAll(/register\(['"]([a-z0-9-]+)['"], (0x[0-9a-f]+|\d+)\)/g)].map((match) => [
      match[1] as string,
      Number(match[2]),
    ])
  );
  const names = new Set(
    ALL.filter(({ file }) => !file.startsWith('verify'))
      .flatMap(({ text }) => [...text.matchAll(/codicon-([a-z0-9-]+)/g)].map((match) => match[1] as string))
      .filter((name) => codicons.has(name))
  );
  expect(names.size).toBeGreaterThan(20);
  expect([...names].filter((name) => monaco.get(name) !== codicons.get(name))).toEqual([]);
});
