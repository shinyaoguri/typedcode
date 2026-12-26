/**
 * 配信物に入る外部のソフトウェアのライセンスの一覧を組み立てる (#1415)。
 *
 * ビルド (`vite.ts` の `thirdPartyLicenses`) だけが読む。ブラウザのバンドルには入らない。
 *
 * - npm の分は、バンドルに入ったモジュールのパスからパッケージを割り出し、`node_modules` の `package.json` とライセンス文を読む
 *   (手で写した一覧を持たないので、版を上げても古くならない)
 * - npm の依存として見えないもの (clang の bundle・Pyodide など) は、呼び出し側が出所付きの文 (`ThirdPartyEntry`) を渡す
 * - ライセンス文が見つからないパッケージがあれば、名前を出して投げる (文の無い配信物を黙って出さない)
 */

import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/** 1 つのライセンス文 (改変しない原文) */
export interface LicenseText {
  /** 何の文か (パッケージの中のファイル名、または上流の URL) */
  origin: string;
  text: string;
}

/** 一覧の 1 項目 */
export interface ThirdPartyEntry {
  name: string;
  version: string;
  /** ライセンスの識別子 (SPDX の式。npm の分は `package.json` の値のまま) */
  license: string;
  /** ソースの在処 */
  source: string;
  /** 何として配信物に入るか・改変の有無など。無ければ出さない */
  note?: string;
  texts: readonly LicenseText[];
}

/** モジュールの id が指す npm のパッケージのディレクトリ。`node_modules` の外 (自分のソース・仮想モジュール) なら null */
export function packageDirOf(moduleId: string): string | null {
  if (moduleId.startsWith('\0')) return null;
  const path = moduleId.replace(/[?#].*$/, '').replaceAll('\\', '/');
  return /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/.exec(path)?.[0] ?? null;
}

/** CSS の `@import` の行き先 (コメントの中は数えない。http(s) の URL は配信物に入らないので除く) */
export function cssImports(css: string): string[] {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...code.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/g)]
    .map((match) => match[1] as string)
    .filter((specifier) => !/^(?:https?:)?\/\//.test(specifier));
}

const LICENSE_FILE = /^(?:licen[cs]es?|copying|copyright|notices?|third-?party-?(?:notices?|licen[cs]es?))(?:$|[._-])/i;
/** パッケージが取り込んだ別のソフトウェアの隣に置かれる形 (`acorn.LICENSE` など) */
const NESTED_LICENSE_FILE = /\.licen[cs]e(?:\.txt)?$/i;
const NOT_TEXT = /\.(?:[cm]?[jt]sx?|json|map|html?|css)$/i;

/** パッケージの中のライセンス文のファイル (パッケージのディレクトリからの相対パス、名前順。入れ子の `node_modules` は別のパッケージ) */
export function licenseFilesIn(packageDir: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(packageDir, dir), { withFileTypes: true })) {
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(path);
      } else if (
        !NOT_TEXT.test(entry.name) &&
        (LICENSE_FILE.test(entry.name) || NESTED_LICENSE_FILE.test(entry.name))
      ) {
        found.push(path);
      }
    }
  };
  walk('');
  return found.sort(compare);
}

interface PackageJson {
  name: string;
  version: string;
  license?: string | { type?: string };
  repository?: string | { url?: string };
}

/** `package.json` の `repository` を、ブラウザで開ける URL にする。読めなければ npm のページ */
export function sourceUrlOf({ name, version, repository }: PackageJson): string {
  const raw = (typeof repository === 'string' ? repository : repository?.url)?.trim() ?? '';
  const shorthand = /^(?:github:)?([\w.-]+\/[\w.-]+)$/.exec(raw)?.[1];
  if (shorthand) return `https://github.com/${shorthand}`;
  const url = raw
    .replace(/^git\+/, '')
    .replace(/^(?:ssh:\/\/)?git@([^:/]+)[:/]/, 'https://$1/')
    .replace(/^git:\/\//, 'https://')
    .replace(/\.git$/, '');
  return /^https?:\/\//.test(url) ? url : `https://www.npmjs.com/package/${name}/v/${version}`;
}

/** npm のパッケージ 1 つの項目。ライセンス文が無ければ、名前を出して投げる */
export function packageEntry(packageDir: string): ThirdPartyEntry {
  const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as PackageJson;
  const { name, version, license } = manifest;
  const files = licenseFilesIn(packageDir);
  if (files.length === 0) {
    throw new Error(
      `[third-party-licenses] no license text in npm package ${name}@${version} (${packageDir}). ` +
        'Add the upstream text with its origin instead of shipping it without one.'
    );
  }
  return {
    name,
    version,
    license: (typeof license === 'string' ? license : license?.type) ?? 'see the license text below',
    source: sourceUrlOf(manifest),
    texts: files.map((file) => ({ origin: file, text: readFileSync(join(packageDir, file), 'utf8') })),
  };
}

/**
 * 配布物が、依存を 1 つのファイルに束ねてあるパッケージ。バンドルのモジュールには束ねた側の 1 つしか出てこないので、中身をここで補う。
 *
 * - jszip (`dist/jszip.min.js`): 束ねる前の対応表は `dist/jszip.js` にある。`readable-stream` はブラウザ用の空の代わりで、入らない
 */
const EMBEDDED_PACKAGES: Readonly<Record<string, readonly string[]>> = {
  jszip: ['immediate', 'lie', 'pako', 'setimmediate'],
};

/** npm のパッケージ 1 つと、その配布物に束ねてあるパッケージの項目 */
export function packageEntries(packageDir: string): ThirdPartyEntry[] {
  const own = packageEntry(packageDir);
  const require = createRequire(join(packageDir, 'package.json'));
  const embedded = (EMBEDDED_PACKAGES[own.name] ?? []).map((name) => ({
    ...packageEntry(dirname(require.resolve(`${name}/package.json`))),
    note: `Included in the distributed file of ${own.name} ${own.version}.`,
  }));
  return [own, ...embedded];
}

/** 環境のロケールに依らない順 */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 名前 (大文字小文字と `@` を区別しない)、版の順に並べ、同じ名前と版は 1 つにする */
function sortEntries(entries: readonly ThirdPartyEntry[]): ThirdPartyEntry[] {
  const unique = new Map(entries.map((entry) => [`${entry.name}@${entry.version}`, entry]));
  const key = (name: string): string => name.replace(/^@/, '').toLowerCase();
  return [...unique.values()].sort(
    (a, b) => compare(key(a.name), key(b.name)) || compare(a.name, b.name) || compare(a.version, b.version)
  );
}

const RULE = '='.repeat(80);
const THIN_RULE = '-'.repeat(80);

const PREAMBLE = `Third-party software licenses / オープンソースライセンス

TypedCode itself is licensed under the MIT License
(https://github.com/shinyaoguri/typedcode/blob/main/LICENSE).
This file covers the third-party software that this TypedCode application delivers to your browser: its name,
version, license, where to get the source code, and the full license texts. It does not cover software that you
choose to load while using the application, such as additional Python packages.

TypedCode 自身のライセンスは MIT です。この一覧は、このアプリがブラウザへ配る外部のソフトウェアの、名前・版・ライセンス・
ソースコードの在処と、ライセンス文の全文です。利用者が使うときに読み込むもの (Python の追加のパッケージなど) は含みません。`;

/** 一覧のテキスト。項目の順と中身だけから決まる (時刻・パス・環境を入れない) */
export function renderThirdPartyLicenses(entries: readonly ThirdPartyEntry[]): string {
  const sorted = sortEntries(entries);
  const index = sorted.map(({ name, version, license }) => `- ${name} ${version}: ${license}`);
  const sections = sorted.map(({ name, version, license, source, note, texts }) => {
    if (texts.length === 0) throw new Error(`[third-party-licenses] no license text for ${name}@${version}`);
    return [
      RULE,
      `${name} ${version}`,
      `License: ${license}`,
      `Source: ${source}`,
      ...(note ? [`Note: ${note}`] : []),
      ...texts.flatMap(({ origin, text }) => {
        const body = text
          .replace(/^\uFEFF/, '')
          .replace(/\r\n?/g, '\n')
          .trimEnd();
        if (!body.trim())
          throw new Error(`[third-party-licenses] empty license text for ${name}@${version}: ${origin}`);
        return [THIN_RULE, `[${origin}]`, '', body, ''];
      }),
    ].join('\n');
  });
  return `${[PREAMBLE, '', ...index, '', ...sections].join('\n')}\n`;
}
