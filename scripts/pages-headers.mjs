/**
 * Cloudflare Pages の `_headers` の書式と当て方 (#411 / #897 / #857)。
 *
 * editor と verify はそれぞれ自分の配信ヘッダ (COOP / COEP / CSP) の規則を持ち (editor は `src/config/deliveryHeaders.ts`、
 * verify は `src/config/deliveryHeaders.ts`)、vite.config.ts のプラグインがビルドで dist の直下に `_headers` を出し、
 * `vite preview` は同じ規則を要求のパスごとに当てる。ここは両方が使う書式の汎用部分 (規則の型・本文の生成と読み戻し・
 * パスの一致・Pages と同じ当て方・CSP の値の組み立てと分解) と、どのアプリでも同じ `/version.json` の規則だけを持つ。
 * アプリの許可の中身は持たない。
 *
 * 型は隣の `pages-headers.d.mts` (アプリの src から型付きで import するため)。JSDoc と同じ形に保つ。
 */

const PREFIX = '[delivery-headers]';

/**
 * @typedef {ReadonlyArray<readonly [directive: string, sources: readonly string[]]>} CspDirectives
 * @typedef {{ path: string, detach: readonly string[], headers: Readonly<Record<string, string>> }} HeaderRule
 */

/**
 * `version.json` (#1506。`scripts/version-file.mjs`) の規則。editor・verify・author が自分の規則に並べる。別の origin の
 * 状況ページから読めるようにし、配信を入れ替えた後に古い版を見せないよう、キャッシュさせない。中身は公開してよい値だけで、
 * Cookie も使わないので `*` でよい。Pages は `Cache-Control` を既定で付けるので、外してから付ける
 *
 * @returns {HeaderRule}
 */
export function versionFileHeaderRule() {
  return {
    path: '/version.json',
    detach: ['Cache-Control'],
    headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' },
  };
}

/**
 * directive を CSP のヘッダ値にする
 *
 * @param {CspDirectives} directives
 * @returns {string}
 */
export function serializeCsp(directives) {
  return directives.map(([name, sources]) => [name, ...sources].join(' ')).join('; ');
}

/**
 * Cloudflare Pages の `_headers` の本文
 *
 * @param {readonly HeaderRule[]} rules
 * @returns {string}
 */
export function renderHeadersFile(rules) {
  return rules
    .map((rule) => {
      const lines = [
        ...rule.detach.map((name) => `  ! ${name}`),
        ...Object.entries(rule.headers).map(([name, value]) => `  ${name}: ${value}`),
      ];
      return `${rule.path}\n${lines.join('\n')}\n`;
    })
    .join('');
}

/**
 * `_headers` の本文から規則を読む (`renderHeadersFile` の逆。e2e が dist の生成物を読むのに使う)。
 * 1 つの規則の中の同じ名前は後勝ちにせず、重複として投げる (Pages は重ねて送るので、2 つの CSP が両方効いてしまう)
 *
 * @param {string} text
 * @returns {HeaderRule[]}
 */
export function parseHeadersFile(text) {
  /** @type {{ path: string, detach: string[], headers: Record<string, string> }[]} */
  const rules = [];
  for (const raw of text.split('\n')) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      rules.push({ path: raw.trim(), detach: [], headers: {} });
      continue;
    }
    const current = rules.at(-1);
    if (!current) throw new Error(`${PREFIX} header line before any path: ${raw}`);
    const line = raw.trim();
    if (line.startsWith('!')) {
      const name = line.slice(1).trim();
      if (!name || current.detach.includes(name)) throw new Error(`${PREFIX} malformed detach line: ${raw}`);
      current.detach.push(name);
      continue;
    }
    const colon = line.indexOf(':');
    if (colon < 0) throw new Error(`${PREFIX} malformed header line: ${raw}`);
    const name = line.slice(0, colon).trim();
    if (Object.hasOwn(current.headers, name)) throw new Error(`${PREFIX} duplicate header: ${name}`);
    current.headers[name] = line.slice(colon + 1).trim();
  }
  return rules;
}

/**
 * `_headers` のパスの形が、要求のパス (クエリを除く) に合うか。`*` は任意の文字列 (空も) に合う
 *
 * @param {string} pattern
 * @param {string} pathname
 * @returns {boolean}
 */
export function headerPathMatches(pattern, pathname) {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${source}$`).test(pathname);
}

/**
 * 要求のパスに効くヘッダ (名前は規則に書いたまま)。Pages と同じく、合う規則を上から全部当てる: 規則ごとに、
 * まず `detach` の名前を (大文字小文字を区別せず) 外し、次に `headers` を付ける。既にある名前に付けると
 * `, ` でつないで両方を送る (Pages が同じ名前を重ねたときの振る舞い。CSP なら両方が効く)
 *
 * @param {readonly HeaderRule[]} rules
 * @param {string} pathname
 * @returns {Record<string, string>}
 */
export function effectiveHeaders(rules, pathname) {
  /** @type {Map<string, [name: string, value: string]>} */
  const out = new Map();
  for (const rule of rules) {
    if (!headerPathMatches(rule.path, pathname)) continue;
    for (const name of rule.detach) out.delete(name.toLowerCase());
    for (const [name, value] of Object.entries(rule.headers)) {
      const existing = out.get(name.toLowerCase());
      out.set(name.toLowerCase(), existing ? [existing[0], `${existing[1]}, ${value}`] : [name, value]);
    }
  }
  return Object.fromEntries(out.values());
}

/**
 * CSP のヘッダ値を directive ごとの source の配列に分ける
 *
 * @param {string} value
 * @returns {Map<string, string[]>}
 */
export function parseCsp(value) {
  /** @type {Map<string, string[]>} */
  const out = new Map();
  for (const part of value.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) out.set(name.toLowerCase(), sources);
  }
  return out;
}
