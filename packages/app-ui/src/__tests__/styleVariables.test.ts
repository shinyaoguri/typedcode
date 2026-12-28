/**
 * 3 つのアプリの CSS は、色と書体を変数からだけ取る (#1567)。直接書いた色は、画面を足すたびに同じ意味の別の色が増える元に
 * なり (#1550)、定義の無い変数は、書いた所だけ黙って親の値になる (以前の `--font-mono`)。どちらも画面を見て気づくのは難しい。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';

const PACKAGES = join(import.meta.dirname, '../../..');

const read = (root: string, pattern: RegExp): { file: string; text: string }[] =>
  readdirSync(join(PACKAGES, root), { recursive: true, encoding: 'utf8' })
    .filter((name) => pattern.test(name) && !name.includes('__tests__'))
    .map((name) => join(PACKAGES, root, name))
    .map((path) => ({
      file: relative(PACKAGES, path),
      // コメントは行の数を保ったまま消す
      text: readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, '')),
    }));

const CSS = ['app-ui/styles', 'editor/src', 'author/src', 'verify/src'].flatMap((root) => read(root, /\.css$/));
/** 変数の定義と、アイコンの字体の定義。値を書いてよいのはここだけ */
const isDefinition = (file: string): boolean => /\/styles\/(?:variables|icons)\//.test(file);

/** 変数の定義の外にある宣言のうち、`wrong` に当たるもの */
const declarations = (wrong: (property: string, value: string) => boolean): string[] =>
  CSS.filter(({ file }) => !isDefinition(file)).flatMap(({ file, text }) =>
    [...text.matchAll(/([\w-]+)\s*:\s*([^;{}]+);/g)]
      .filter(([, property, value]) => wrong(property as string, value as string))
      .map((match) => `${file}:${text.slice(0, match.index).split('\n').length}: ${match[0]}`)
  );

it('reads the styles of the three apps and the shared parts', () => {
  expect(CSS.length).toBeGreaterThan(50);
  expect(CSS.filter(({ file }) => isDefinition(file)).map(({ file }) => file)).toContain(
    'app-ui/styles/variables/_colors.css'
  );
});

it('no color is written outside the variable definitions', () => {
  const COLOR =
    /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(|(?<![\w-])(?:white|black|red|green|blue|gray|grey)(?![\w-])/i;
  expect(declarations((_, value) => COLOR.test(value))).toEqual([]);
});

it('every font is the shared one for text or for code', () => {
  expect(
    declarations((name, value) => name === 'font-family' && !/^(?:inherit|var\(--font-(?:ui|mono)\))$/.test(value))
  ).toEqual([]);
});

it('every variable used in the styles is defined', () => {
  // 部品の寸法は TypeScript からも渡す (`style.setProperty('--…')`)
  const scripts = ['app-ui/src', 'editor/src', 'author/src', 'verify/src'].flatMap((root) => read(root, /\.ts$/));
  const defined = new Set([
    ...CSS.flatMap(({ text }) => [...text.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1])),
    ...scripts.flatMap(({ text }) => [...text.matchAll(/setProperty\(\s*'(--[\w-]+)'/g)].map((match) => match[1])),
  ]);
  const unknown = CSS.flatMap(({ file, text }) =>
    [...text.matchAll(/var\((--[\w-]+)/g)].filter((m) => !defined.has(m[1])).map((m) => `${file}: ${m[1]}`)
  );
  expect(unknown).toEqual([]);
});
