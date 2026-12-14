/**
 * verify の配信ヘッダ (COOP / COEP / CSP) の正本 (#857)。
 *
 * verify は editor と別の Pages プロジェクト・別の origin で配る (ADR-0052)。以前は editor の dist の `verify/` に重ねられ、
 * editor の `_headers` の CSP を借りていたが、分けたので自分の CSP を持つ。本番の `_headers` は `vite.config.ts` のプラグインが
 * ビルドでこの規則から dist の直下に出し、`vite preview` も同じ規則を要求のパスごとに当てる (書式と当て方は
 * `scripts/pages-headers.mjs`。editor と共有)。e2e の `production-build.spec.ts` が生成物と配信の一致と、CSP の下で
 * 検証が動くことを見る。
 *
 * 許可は verify が実際に使う配信元だけにする。
 * - `script-src`: `'self'` と Cloudflare Web Analytics (Pages が配信のときに beacon を差し込む。#655)。
 *   `'wasm-unsafe-eval'` は入れない: verify も shared も WebAssembly を使わない (editor は Wasmer と PoSW で要る)。**`'unsafe-inline'` と `'unsafe-eval'` は入れない** (Vite の出力は外部の
 *   module script だけ)。`blob:` も入れない: 検証の Worker は同じ origin の URL (`new Worker(new URL(..., import.meta.url))`)
 * - `worker-src 'self'`: 検証の Worker (`workers/verificationWorker.ts`)。Blob の Worker は作らない
 * - `style-src 'unsafe-inline'` と Font Awesome: index.html の `<link>` と、チャート・差分表示の style 属性
 * - `img-src data: blob:`: スクリーンショットの表示 (`URL.createObjectURL`) とインラインの画像
 * - `connect-src`: 自分の origin と Web Analytics の送信先だけ。**API の origin・Turnstile・clang の配信元は入れない**:
 *   verify は Workers の `/api` を一切呼ばない (AGENTS.md の不変条件 3)。コードも実行しない
 * - `frame-src 'none'`・`object-src 'none'`: iframe も plugin も使わない
 *
 * 許可を足す・外すときは、ここと `__tests__/deliveryHeaders.test.ts` を同じ変更で直す。
 */

import { type CspDirectives, type HeaderRule, serializeCsp } from '../../../../scripts/pages-headers.mjs';

/** cross-origin isolation (editor と同じ値)。verify は SharedArrayBuffer を使わないが、editor と同じ隔離の下で配る */
export const CROSS_ORIGIN_ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
} as const;

/** Font Awesome の stylesheet と webfont の配信元 (`index.html` の `<link>`) */
export const FONT_AWESOME_ORIGIN = 'https://cdnjs.cloudflare.com';

/** Cloudflare Web Analytics の beacon の script と、その送信先 */
export const WEB_ANALYTICS_SCRIPT_ORIGIN = 'https://static.cloudflareinsights.com';
export const WEB_ANALYTICS_CONNECT_ORIGIN = 'https://cloudflareinsights.com';

/** verify の CSP の directive */
export function contentSecurityPolicyDirectives(): CspDirectives {
  return [
    ['default-src', ["'self'"]],
    // 'unsafe-inline' と 'unsafe-eval' は入れない (理由はモジュールの doc)
    ['script-src', ["'self'", WEB_ANALYTICS_SCRIPT_ORIGIN]],
    ['style-src', ["'self'", "'unsafe-inline'", FONT_AWESOME_ORIGIN]],
    ['font-src', ["'self'", FONT_AWESOME_ORIGIN]],
    ['img-src', ["'self'", 'data:', 'blob:']],
    ['connect-src', ["'self'", WEB_ANALYTICS_CONNECT_ORIGIN]],
    ['worker-src', ["'self'"]],
    ['frame-src', ["'none'"]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['frame-ancestors', ["'self'"]],
  ];
}

/** verify のページの配信ヘッダ */
export function deliveryHeaders(): Record<string, string> {
  return {
    ...CROSS_ORIGIN_ISOLATION_HEADERS,
    'Content-Security-Policy': serializeCsp(contentSecurityPolicyDirectives()),
  };
}

/** 配信の規則。verify はパスで CSP を差し替えないので `/*` の 1 つだけ */
export function deliveryHeaderRules(): HeaderRule[] {
  return [{ path: '/*', detach: [], headers: deliveryHeaders() }];
}
