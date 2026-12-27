/**
 * author (作問画面) の配信ヘッダ (COOP / COEP / CSP) の正本 (#858)。
 *
 * author は editor と別の Pages プロジェクト・別の origin で配る (ADR-0052)。以前は editor の dist に `author.html` として
 * 重ねられ、editor の `_headers` の CSP (#411) を借りていたが、分けたので自分の CSP を持つ。本番の `_headers` は
 * `vite.config.ts` のプラグインがビルドでこの規則から dist の直下に出し、`vite preview` も同じ規則を要求のパスごとに当てる
 * (書式と当て方は `scripts/pages-headers.mjs`。editor・verify と共有)。e2e の `production-build.spec.ts` が生成物と配信の
 * 一致と、CSP の下でコードの試行が動くことを見る。
 *
 * 規則 (`deliveryHeaderRules`。Pages は合う規則を上から全部当てる):
 * - `/*`: COOP / COEP と、アプリのページの CSP (`contentSecurityPolicyDirectives`)
 * - 実行系の配信物 (runner のページと、Wasmer の worker `/assets/wasm-runtime/*`): editor と同じ規則を code-runtime の
 *   `codeRuntimeHeaderRules` が作る (`/*` の CSP を外して、runner の CSP / アプリの CSP に `'unsafe-eval'` を足したものを付ける)
 * - `/version.json`: 別の origin の状況ページから読ませ、キャッシュさせない (#1506。`versionFileHeaderRule`)
 *
 * 許可は author が実際に使う配信元だけにする。
 * - **`script-src` に `'unsafe-inline'` と `'unsafe-eval'` を入れない** (editor と同じ。#897)。`'unsafe-eval'` が要る Wasmer の
 *   worker は上の規則で自分の CSP を受け、JS / TS と Python は runner のページで動く
 * - `'wasm-unsafe-eval'`: C / C++ の実行系 (Wasmer)。作問画面のコードの試行と一括検証が使う
 * - `blob:` (script-src / worker-src): Monaco が Worker を Blob で包む経路と、Wasmer が Blob の worker を作る経路
 * - `worker-src 'self'`: Monaco と C / C++ の実行系の Worker
 * - `frame-src 'self'`: runner のページ (同じ origin。sandbox で opaque origin になる)
 * - `connect-src`: 自分の origin・clang の配信元 (`CLANG_ASSETS_ORIGIN`)・Web Analytics の送信先。**API の origin と Turnstile は
 *   入れない**: author は Workers の `/api` も Turnstile も使わない (出題者の鍵は画面の中だけで使う。ADR-0051 D7)
 * - `style-src 'unsafe-inline'`: Monaco・xterm の style 属性
 * - `font-src 'self'`: アイコン (Codicons) の CSS と font は自分の配信物から読む (#1413 / #1446。`@typedcode/app-ui` の `styles/icons/`)
 * - `img-src data: blob:`: Monaco の波線の SVG と xterm
 * - Cloudflare Web Analytics: Pages が配信のときに beacon を差し込む (#655)
 *
 * 許可を足す・外すときは、ここと `__tests__/deliveryHeaders.test.ts` を同じ変更で直す。
 */

// code-runtime はパッケージ名で読む (vite.config.ts の読み込みでは Node がそのまま読むので、読む先は相対の import を持たない)
import { codeRuntimeHeaderRules, withAssetsCache } from '@typedcode/code-runtime/delivery-headers';
import { CLANG_ASSETS_ORIGIN, CROSS_ORIGIN_ISOLATION_HEADERS } from '@typedcode/code-runtime/origins';
// `_headers` の書式の汎用部分は editor・verify と共有する。相対パスで読むので、vite.config.ts の読み込みではこのファイルと一緒に束ねられる
import {
  type CspDirectives,
  type HeaderRule,
  serializeCsp,
  versionFileHeaderRule,
} from '../../../../scripts/pages-headers.mjs';

export { CROSS_ORIGIN_ISOLATION_HEADERS };

/** author の `build.assetsDir` (Vite の既定)。Wasmer の worker はその下の `wasm-runtime/` に出る */
export const AUTHOR_ASSETS_DIR = 'assets';

/** Cloudflare Web Analytics の beacon の script と、その送信先 */
export const WEB_ANALYTICS_SCRIPT_ORIGIN = 'https://static.cloudflareinsights.com';
export const WEB_ANALYTICS_CONNECT_ORIGIN = 'https://cloudflareinsights.com';

/** author のページの CSP の directive */
export function contentSecurityPolicyDirectives(): CspDirectives {
  return [
    ['default-src', ["'self'"]],
    // 'unsafe-inline' と 'unsafe-eval' は入れない (理由はモジュールの doc)
    ['script-src', ["'self'", "'wasm-unsafe-eval'", 'blob:', WEB_ANALYTICS_SCRIPT_ORIGIN]],
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['font-src', ["'self'"]],
    ['img-src', ["'self'", 'data:', 'blob:']],
    ['connect-src', ["'self'", CLANG_ASSETS_ORIGIN, WEB_ANALYTICS_CONNECT_ORIGIN]],
    ['frame-src', ["'self'"]],
    ['worker-src', ["'self'", 'blob:']],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['frame-ancestors', ["'self'"]],
  ];
}

/** author のページの配信ヘッダ (`_headers` の `/*` の規則) */
export function deliveryHeaders(): Record<string, string> {
  return {
    ...CROSS_ORIGIN_ISOLATION_HEADERS,
    'Content-Security-Policy': serializeCsp(contentSecurityPolicyDirectives()),
  };
}

/** 配信の規則。上から順に当てる (`/*` を先頭に置き、後ろの実行系の規則が CSP を差し替える) */
export function deliveryHeaderRules(): HeaderRule[] {
  return [
    { path: '/*', detach: [], headers: deliveryHeaders() },
    withAssetsCache({ path: `/${AUTHOR_ASSETS_DIR}/*`, detach: [], headers: {} }),
    ...codeRuntimeHeaderRules({ assetsDir: AUTHOR_ASSETS_DIR, appCsp: contentSecurityPolicyDirectives() }),
    versionFileHeaderRule(),
  ];
}
