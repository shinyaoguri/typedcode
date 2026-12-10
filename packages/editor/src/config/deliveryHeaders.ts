/**
 * editor の配信ヘッダ (COOP / COEP / CSP) の正本 (#411 / #897)。
 *
 * 本番 (Cloudflare Pages) の `_headers` は、ビルド時に `vite.config.ts` のプラグインがこのモジュールから
 * 生成して dist の直下に出す。`vite preview` も同じ規則から、要求のパスごとに効くヘッダを返す (`effectiveHeaders`。
 * e2e の `production-build.spec.ts` が両者の一致と、CSP の下で動くことを見る)。API の origin はビルドごとに違う
 * (`VITE_API_URL`。preview・staging・本番で別) ので、静的な `public/_headers` には書けない。
 *
 * deploy では verify の dist が editor の dist の `verify/` に、author の dist が `author.html` と `author-assets/` に同居し
 * (scripts/stage-pages-dist.mjs)、Pages は直下の `_headers` しか読まないので、`/*` の CSP は `/verify/*` と `/author` にも掛かる
 * (verify と author も同じ CSP の下で動かす。#411 のメンテナ決定。origin の分離は #858)。
 *
 * 規則 (`deliveryHeaderRules`。Pages は合う規則を上から全部当てる):
 * - `/*`: COOP / COEP と、アプリのページの CSP (`contentSecurityPolicyDirectives`)
 * - runner のページ (`/runner/js/*`・`/runner/python/*`。#897): `/*` の CSP を外して (detach)、runner の CSP
 *   (code-runtime の `origins.ts` の `SANDBOX_RUNNER_CSP` / `PYTHON_RUNNER_CSP`) を付ける。runner は opaque origin の sandbox iframe に
 *   `src=` で読ませるので、親の CSP ではなくこの応答の CSP を受ける。Pages は同じ名前のヘッダを重ねると両方を送り、
 *   2 つの CSP が両方効く (runner の `'unsafe-eval'` が親の CSP で塞がれる) ので、必ず外してから付ける。外し損ねても
 *   runner のページは同じ CSP を `<meta>` に持つ
 * - Wasmer の worker (`/<assetsDir>/wasm-runtime/*`): `/*` の CSP を外して、アプリの CSP に `'unsafe-eval'` を
 *   足したものを付ける。C / C++ の実行系の Worker と、その中から起こす Wasmer の worker は同じ origin の URL の
 *   worker なので自分の応答の CSP を受け、Wasmer の glue (wasm-bindgen) が `new Function` を使う。どちらの worker で
 *   呼ばれるかは確かめていないので、両方 (と glue) をこのディレクトリに出す (code-runtime の `vite.ts`)
 *
 * アプリのページの CSP の許可は、アプリ自身が使う配信元だけにする (#411 のメンテナ決定。学校の外部教材は許可しない)。
 * - **`script-src` に `'unsafe-inline'` と `'unsafe-eval'` を入れない** (#897)。inline script を要った JS / Python の runner は
 *   専用のページになり、`'unsafe-eval'` を要る Wasmer の worker は上の規則で自分の CSP を受ける。アプリのページの
 *   HTML は inline script を持たない (Vite の出力は外部の module script だけ)
 * - `'wasm-unsafe-eval'`: Wasmer (Worker の CSP はこの値から作る) と PoSW の WebAssembly のコンパイル
 * - `worker-src 'self'`: PoSW・Monaco・C / C++ の実行系の Worker (#711) と、その中から起こす Wasmer の worker
 * - `blob:` (script-src / worker-src): Monaco が Worker を Blob で包む経路と、Wasmer が Blob の worker を作る経路
 *   (Wasmer の worker の CSP はこの値から作る)。スクリーンショットの表示 (img-src) にも使う
 * - `frame-src 'self'`: runner のページ (同じ origin。sandbox で opaque origin になる)
 * - `data:` (img-src): Monaco の波線の SVG と xterm
 * - `style-src 'unsafe-inline'`: index.html の inline の `<style>`、Monaco・xterm・verify の style 属性
 * - Pyodide の取得元と PyPI は入れない: Python は runner のページの中でだけ動き、その許可は runner の CSP が持つ (#897。
 *   srcdoc だった間は継承のために要った)
 * - Cloudflare Web Analytics: Pages が配信のときに beacon を差し込む (#655)
 *
 * 許可を足す・外すときは、ここと `deliveryHeaders.test.ts` を同じ変更で直す。
 */

// code-runtime はパッケージ名で読む (vite.config.ts の読み込みでは Node がそのまま読むので、読む先は相対の import を持たない)
import { RUNNER_PAGE_DIRS, WASM_RUNTIME_DIR } from '@typedcode/code-runtime/delivery-paths';
import {
  CLANG_ASSETS_ORIGIN,
  CROSS_ORIGIN_ISOLATION_HEADERS,
  PYTHON_RUNNER_CSP,
  SANDBOX_RUNNER_CSP,
} from '@typedcode/code-runtime/origins';

// 実行系の配信元とヘッダの正本は code-runtime の `origins.ts`。vite.config.ts と既存の呼び出し元はここから読む
export { CLANG_ASSETS_ORIGIN, CROSS_ORIGIN_ISOLATION_HEADERS };

/**
 * 配信物に同居するアプリの assetsDir (editor の既定と、author の `build.assetsDir`。author は scripts/stage-pages-dist.mjs が
 * 重ねる)。Wasmer の worker の規則をそれぞれに置く
 */
export const APP_ASSETS_DIRS: readonly string[] = ['assets', 'author-assets'];

const CSP_HEADER = 'Content-Security-Policy';

/** Turnstile の配信元 (script と iframe)。`TurnstileService.ts` の script の URL もここから作る */
export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

/** Font Awesome の stylesheet と webfont の配信元 (editor の `index.html` と author の `index.html` の `<link>`) */
export const FONT_AWESOME_ORIGIN = 'https://cdnjs.cloudflare.com';

/** Cloudflare Web Analytics の beacon の script と、その送信先 */
export const WEB_ANALYTICS_SCRIPT_ORIGIN = 'https://static.cloudflareinsights.com';
export const WEB_ANALYTICS_CONNECT_ORIGIN = 'https://cloudflareinsights.com';

/** CSP の directive (順序は出力の順序) */
export type CspDirectives = ReadonlyArray<readonly [directive: string, sources: readonly string[]]>;

/**
 * `VITE_API_URL` から API の origin を取る。未設定 (空) なら null (Workers を使わないビルド)。
 * URL として読めない値はビルドを止める (connect-src を黙って欠いた配信物を出さない)。
 */
export function apiOriginOf(apiUrl: string | undefined): string | null {
  const value = apiUrl?.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`[delivery-headers] VITE_API_URL is not a valid URL: ${value}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`[delivery-headers] VITE_API_URL must be http(s): ${value}`);
  }
  return url.origin;
}

/** editor の CSP の directive。`apiUrl` は `VITE_API_URL` */
export function contentSecurityPolicyDirectives(apiUrl: string | undefined): CspDirectives {
  const apiOrigin = apiOriginOf(apiUrl);
  return [
    ['default-src', ["'self'"]],
    [
      'script-src',
      [
        "'self'",
        // 'unsafe-inline' と 'unsafe-eval' は入れない (#897。理由はモジュールの doc)
        "'wasm-unsafe-eval'",
        'blob:',
        TURNSTILE_ORIGIN,
        WEB_ANALYTICS_SCRIPT_ORIGIN,
      ],
    ],
    ['style-src', ["'self'", "'unsafe-inline'", FONT_AWESOME_ORIGIN]],
    ['font-src', ["'self'", FONT_AWESOME_ORIGIN]],
    ['img-src', ["'self'", 'data:', 'blob:']],
    ['connect-src', ["'self'", ...(apiOrigin ? [apiOrigin] : []), CLANG_ASSETS_ORIGIN, WEB_ANALYTICS_CONNECT_ORIGIN]],
    ['frame-src', ["'self'", TURNSTILE_ORIGIN]],
    ['worker-src', ["'self'", 'blob:']],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['frame-ancestors', ["'self'"]],
  ];
}

/**
 * Wasmer の worker (`/<assetsDir>/wasm-runtime/*`) の CSP の directive。アプリの CSP の script-src に `'unsafe-eval'`
 * だけを足す (Wasmer の glue の `new Function`。#897)
 */
export function wasmRuntimeCspDirectives(apiUrl: string | undefined): CspDirectives {
  return contentSecurityPolicyDirectives(apiUrl).map(([name, sources]) =>
    name === 'script-src' ? ([name, [...sources, "'unsafe-eval'"]] as const) : ([name, sources] as const)
  );
}

/** directive を CSP のヘッダ値にする */
export function serializeCsp(directives: CspDirectives): string {
  return directives.map(([name, sources]) => [name, ...sources].join(' ')).join('; ');
}

/** 配信のヘッダ (名前 → 値) */
export type DeliveryHeaders = {
  'Cross-Origin-Opener-Policy': string;
  'Cross-Origin-Embedder-Policy': string;
  'Content-Security-Policy': string;
};

/** アプリのページの配信ヘッダ (`_headers` の `/*` の規則) */
export function deliveryHeaders(apiUrl: string | undefined): DeliveryHeaders {
  return {
    ...CROSS_ORIGIN_ISOLATION_HEADERS,
    'Content-Security-Policy': serializeCsp(contentSecurityPolicyDirectives(apiUrl)),
  };
}

/** `_headers` の 1 つの規則 */
export interface HeaderRule {
  /** パスの形 (`*` は任意の文字列。Pages の splat) */
  path: string;
  /** 先に当たった規則が付けたヘッダのうち、外すもの (Pages の `! 名前`)。この規則の `headers` より先に外す */
  detach: readonly string[];
  headers: Readonly<Record<string, string>>;
}

/** `/*` の CSP を外して、別の CSP を付ける規則 */
function replaceCsp(path: string, csp: string): HeaderRule {
  return { path, detach: [CSP_HEADER], headers: { [CSP_HEADER]: csp } };
}

/** 配信の規則。上から順に当てる (`/*` を先頭に置き、後ろの規則が CSP を差し替える) */
export function deliveryHeaderRules(apiUrl: string | undefined): HeaderRule[] {
  const wasmRuntimeCsp = serializeCsp(wasmRuntimeCspDirectives(apiUrl));
  return [
    { path: '/*', detach: [], headers: deliveryHeaders(apiUrl) },
    replaceCsp(`/${RUNNER_PAGE_DIRS.js}/*`, SANDBOX_RUNNER_CSP),
    replaceCsp(`/${RUNNER_PAGE_DIRS.python}/*`, PYTHON_RUNNER_CSP),
    ...APP_ASSETS_DIRS.map((dir) => replaceCsp(`/${dir}/${WASM_RUNTIME_DIR}/*`, wasmRuntimeCsp)),
  ];
}

/** Cloudflare Pages の `_headers` の本文 */
export function renderHeadersFile(rules: readonly HeaderRule[]): string {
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
 */
export function parseHeadersFile(text: string): HeaderRule[] {
  const rules: { path: string; detach: string[]; headers: Record<string, string> }[] = [];
  for (const raw of text.split('\n')) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      rules.push({ path: raw.trim(), detach: [], headers: {} });
      continue;
    }
    const current = rules.at(-1);
    if (!current) throw new Error(`[delivery-headers] header line before any path: ${raw}`);
    const line = raw.trim();
    if (line.startsWith('!')) {
      const name = line.slice(1).trim();
      if (!name || current.detach.includes(name)) throw new Error(`[delivery-headers] malformed detach line: ${raw}`);
      current.detach.push(name);
      continue;
    }
    const colon = line.indexOf(':');
    if (colon < 0) throw new Error(`[delivery-headers] malformed header line: ${raw}`);
    const name = line.slice(0, colon).trim();
    if (Object.hasOwn(current.headers, name)) throw new Error(`[delivery-headers] duplicate header: ${name}`);
    current.headers[name] = line.slice(colon + 1).trim();
  }
  return rules;
}

/** `_headers` のパスの形が、要求のパス (クエリを除く) に合うか。`*` は任意の文字列 (空も) に合う */
export function headerPathMatches(pattern: string, pathname: string): boolean {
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
 */
export function effectiveHeaders(rules: readonly HeaderRule[], pathname: string): Record<string, string> {
  const out = new Map<string, [name: string, value: string]>();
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
/** CSP のヘッダ値を directive ごとの source の配列に分ける */
export function parseCsp(value: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const part of value.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) out.set(name.toLowerCase(), sources);
  }
  return out;
}
