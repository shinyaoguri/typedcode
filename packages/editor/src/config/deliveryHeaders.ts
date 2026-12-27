/**
 * editor の配信ヘッダ (COOP / COEP / CSP) の正本 (#411 / #897)。
 *
 * 本番 (Cloudflare Pages) の `_headers` は、ビルド時に `vite.config.ts` のプラグインがこのモジュールから
 * 生成して dist の直下に出す。`vite preview` も同じ規則から、要求のパスごとに効くヘッダを返す (`effectiveHeaders`。
 * e2e の `production-build.spec.ts` が両者の一致と、CSP の下で動くことを見る)。API の origin はビルドごとに違う
 * (`VITE_API_URL`。preview・staging・本番で別) ので、静的な `public/_headers` には書けない。
 *
 * editor の dist はそのまま editor の Pages へ送り、Pages は直下の `_headers` しか読まない。verify と author は別の Pages プロジェクト・
 * 別の origin で配り、自分の CSP を持つ (verify は `packages/verify/src/config/deliveryHeaders.ts` = #857、author は
 * `packages/author/src/config/deliveryHeaders.ts` = #858)。editor の origin の `/verify`・`/author` は `_redirects` で転送する。
 *
 * `_headers` の書式の汎用部分 (`HeaderRule`・本文の生成と読み戻し・Pages と同じ当て方・CSP の組み立てと分解) は
 * verify・author・code-runtime と共有するので `scripts/pages-headers.mjs` に置き、ここから再エクスポートする。
 *
 * 規則 (`deliveryHeaderRules`。Pages は合う規則を上から全部当てる):
 * - `/*`: COOP / COEP と、アプリのページの CSP (`contentSecurityPolicyDirectives`)
 * - SEB 用の入口 (`/seb`・`/seb/*`) と、入口が共有する部品 (`/assets/*`・`/runner/*`): COEP を差し替える
 *   (`crossOriginHeaderRules`。ADR-0064 の Decision 6 / #1049)
 * - 実行系の配信物 (runner のページ `/runner/js/*`・`/runner/python/*` と、Wasmer の worker `/assets/wasm-runtime/*`。#897):
 *   `/*` の CSP を外して (detach) それぞれの CSP を付ける。規則は author と同じなので code-runtime の
 *   `codeRuntimeHeaderRules` (`@typedcode/code-runtime/delivery-headers`) が作る (理由もそちらの doc)。Wasmer の worker の
 *   CSP は、下のアプリの CSP に `'unsafe-eval'` だけを足したもの
 * - `/version.json`: 別の origin の状況ページから読ませ、キャッシュさせない (#1506。`versionFileHeaderRule`)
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
 * - `style-src 'unsafe-inline'`: index.html の inline の `<style>`、Monaco・xterm の style 属性
 * - `font-src 'self'`: アイコン (Font Awesome) の CSS と font は自分の配信物から読む (#1413。`@typedcode/app-ui` の `styles/icons/`)
 * - Pyodide の取得元と PyPI は入れない: Python は runner のページの中でだけ動き、その許可は runner の CSP が持つ (#897。
 *   srcdoc だった間は継承のために要った)
 * - Cloudflare Web Analytics: Pages が配信のときに beacon を差し込む (#655)
 *
 * 許可を足す・外すときは、ここと `deliveryHeaders.test.ts` を同じ変更で直す。
 *
 * dev サーバの文書と部品の COEP / CORP も、同じ規則から決める (`devServerCrossOriginHeaders`)。
 */

// code-runtime はパッケージ名で読む (vite.config.ts の読み込みでは Node がそのまま読むので、読む先は相対の import を持たない)
import { codeRuntimeHeaderRules, withAssetsCache } from '@typedcode/code-runtime/delivery-headers';
import { CLANG_ASSETS_ORIGIN, CROSS_ORIGIN_ISOLATION_HEADERS } from '@typedcode/code-runtime/origins';

// `_headers` の書式の汎用部分は verify・author と共有する (#857 / #858)。相対パスで読むので、vite.config.ts の読み込みではこのファイルと一緒に束ねられる
import {
  type CspDirectives,
  effectiveHeaders,
  type HeaderRule,
  serializeCsp,
  versionFileHeaderRule,
} from '../../../../scripts/pages-headers.mjs';
import { SEB_ENTRY_PREFIX } from '../core/entryPrefix.js';

// 実行系の配信元とヘッダの正本は code-runtime の `origins.ts`。vite.config.ts と既存の呼び出し元はここから読む
export { CLANG_ASSETS_ORIGIN, CROSS_ORIGIN_ISOLATION_HEADERS };
// 既存の呼び出し元 (vite.config.ts・e2e の production-build.spec.ts / deployed.spec.ts・ユニットテスト) はここから読む
export {
  type CspDirectives,
  effectiveHeaders,
  type HeaderRule,
  headerPathMatches,
  parseCsp,
  parseHeadersFile,
  renderHeadersFile,
  serializeCsp,
} from '../../../../scripts/pages-headers.mjs';

/** editor の `build.assetsDir` (Vite の既定)。Wasmer の worker はその下の `wasm-runtime/` に出る (#897) */
export const EDITOR_ASSETS_DIR = 'assets';

/** Turnstile の配信元 (script と iframe)。`TurnstileService.ts` の script の URL もここから作る */
export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

/** Cloudflare Web Analytics の beacon の script と、その送信先 */
export const WEB_ANALYTICS_SCRIPT_ORIGIN = 'https://static.cloudflareinsights.com';
export const WEB_ANALYTICS_CONNECT_ORIGIN = 'https://cloudflareinsights.com';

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
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['font-src', ["'self'"]],
    ['img-src', ["'self'", 'data:', 'blob:']],
    ['connect-src', ["'self'", ...(apiOrigin ? [apiOrigin] : []), CLANG_ASSETS_ORIGIN, WEB_ANALYTICS_CONNECT_ORIGIN]],
    ['frame-src', ["'self'", TURNSTILE_ORIGIN]],
    ['worker-src', ["'self'", 'blob:']],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['frame-ancestors', ["'self'"]],
  ];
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

/** 部品の規則のパス。同じパスの規則は 1 つにまとめる (キャッシュは本番の規則だけが足す。dev サーバには付けない) */
const ASSETS_PATH = `/${EDITOR_ASSETS_DIR}/*`;

const COEP_HEADER = 'Cross-Origin-Embedder-Policy';

/** `/*` の COEP を外して `require-corp` を付ける規則。Pages は同じ名前を重ねると値をつなぐので、必ず外してから付ける */
function requireCorp(path: string, extra: Readonly<Record<string, string>> = {}): HeaderRule {
  return { path, detach: [COEP_HEADER], headers: { [COEP_HEADER]: 'require-corp', ...extra } };
}

/** 入口が共有する部品の規則。`require-corp` に加えて、別 origin の文書からも読めるようにする */
function sharedPart(path: string): HeaderRule {
  return requireCorp(path, { 'Cross-Origin-Resource-Policy': 'cross-origin' });
}

/**
 * COEP / CORP の規則 (ADR-0064 の Decision 6 / #1049)。WebKit は COEP `credentialless` を実装していないので、Safe Exam
 * Browser (SEB) の中で cross-origin isolation を得るには `require-corp` が要る。
 *
 * - **文書**: SEB 用の入口 (`/seb` と `/seb/*`) だけ `require-corp`。ほかの文書は `/*` の `credentialless` のまま
 *   (`require-corp` の文書は、CORS も CORP も返さない別 origin の部品を読めない)
 * - **部品** (`/assets/*` と `/runner/*`): 通常の入口と同じ URL を使うので、入口では分けられない。`require-corp` の文書が
 *   読む Worker の script は自分の応答にも `require-corp` が要り、runner のページは opaque origin の sandbox iframe に
 *   なるので、ページとその script の両方に CORP `cross-origin` が要る。`credentialless` の文書からも今までどおり読める
 *
 * どのパスにも COEP を付け直す規則は 1 つしか当たらない (CSP を差し替える `codeRuntimeHeaderRules` は COEP に触れない)。
 */
function crossOriginHeaderRules(): HeaderRule[] {
  return [
    requireCorp(SEB_ENTRY_PREFIX),
    requireCorp(`${SEB_ENTRY_PREFIX}/*`),
    sharedPart(ASSETS_PATH),
    sharedPart('/runner/*'),
  ];
}

/** 配信の規則。上から順に当てる (`/*` を先頭に置き、後ろの規則が COEP と CSP を差し替える) */
export function deliveryHeaderRules(apiUrl: string | undefined): HeaderRule[] {
  return [
    { path: '/*', detach: [], headers: deliveryHeaders(apiUrl) },
    ...crossOriginHeaderRules().map((rule) => (rule.path === ASSETS_PATH ? withAssetsCache(rule) : rule)),
    ...codeRuntimeHeaderRules({ assetsDir: EDITOR_ASSETS_DIR, appCsp: contentSecurityPolicyDirectives(apiUrl) }),
    versionFileHeaderRule(),
  ];
}

/**
 * dev サーバが、ビルド前の部品を返すパス (Vite の内部の `/@vite/…`・`/@fs/…`・`/@id/…`、アプリのソース、依存の事前バンドル)。
 * 本番の `/assets/*` に当たる。WebKit は、`require-corp` の文書が起こした module Worker から COEP の無い応答を import すると
 * Worker ごと止めるので、Worker が読む可能性のあるものを全部含める
 */
const DEV_PART_PATHS: readonly string[] = ['/@*', '/src/*', '/node_modules/*'];

/** dev サーバの要求のパス (クエリを除く) に付ける COOP / COEP / CORP。文書と部品の分け方は本番と同じ。CSP は付けない */
export function devServerCrossOriginHeaders(pathname: string): Record<string, string> {
  const rules = [
    { path: '/*', detach: [], headers: CROSS_ORIGIN_ISOLATION_HEADERS },
    ...crossOriginHeaderRules(),
    ...DEV_PART_PATHS.map(sharedPart),
  ];
  return effectiveHeaders(rules, pathname);
}
