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
 * - `style-src 'unsafe-inline'`: チャート・差分表示の style 属性
 * - `font-src 'self'`: アイコン (Codicons) の CSS と font は自分の配信物から読む (#1413 / #1446。`@typedcode/app-ui` の `styles/icons/`)
 * - `img-src data: blob:`: スクリーンショットの表示 (`URL.createObjectURL`) とインラインの画像
 * - `connect-src`: 自分の origin と Web Analytics の送信先だけ。**API の origin・Turnstile・clang の配信元は入れない**:
 *   verify は Workers の `/api` を一切呼ばない (AGENTS.md の不変条件 3)。コードも実行しない
 * - `frame-src 'none'`・`object-src 'none'`: iframe も plugin も使わない
 *
 * 例外は開発者向けの状況ページ (`/status/*`。#1506) だけで、`connect-src` をほかの環境のアプリ・Worker・GitHub の公開 API に
 * 広げる。開発版のビルドにだけ含めるページなので、含めないビルドではこの規則も出さない。検証画面の CSP は変わらない。
 *
 * 許可を足す・外すときは、ここと `__tests__/deliveryHeaders.test.ts` を同じ変更で直す。
 */

import { APP_ORIGINS } from '../../../../scripts/app-origins.mjs';
import {
  type CspDirectives,
  type HeaderRule,
  serializeCsp,
  versionFileHeaderRule,
} from '../../../../scripts/pages-headers.mjs';

/** cross-origin isolation (editor と同じ値)。verify は SharedArrayBuffer を使わないが、editor と同じ隔離の下で配る */
export const CROSS_ORIGIN_ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
} as const;

/** Cloudflare Web Analytics の beacon の script と、その送信先 */
export const WEB_ANALYTICS_SCRIPT_ORIGIN = 'https://static.cloudflareinsights.com';
export const WEB_ANALYTICS_CONNECT_ORIGIN = 'https://cloudflareinsights.com';

/** verify の CSP の directive */
export function contentSecurityPolicyDirectives(): CspDirectives {
  return [
    ['default-src', ["'self'"]],
    // 'unsafe-inline' と 'unsafe-eval' は入れない (理由はモジュールの doc)
    ['script-src', ["'self'", WEB_ANALYTICS_SCRIPT_ORIGIN]],
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['font-src', ["'self'"]],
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

/** 状況ページが読む、開発版の editor と author の origin (verify は自分の origin) */
export interface StatusPageOrigins {
  readonly editor: string;
  readonly author: string;
}

/**
 * 状況ページの CSP。検証画面の CSP の `connect-src` だけを広げる。Worker の origin は環境ごとの secret にあり、
 * ビルドのときには分からないので、`workers.dev` と `typedcode.dev` のサブドメインで許す
 */
export function statusPageCspDirectives(dev: StatusPageOrigins): CspDirectives {
  const origins = [
    dev.editor,
    dev.author,
    ...(['beta', 'production'] as const).flatMap((channel) => [
      APP_ORIGINS.editor[channel],
      APP_ORIGINS.verify[channel],
      APP_ORIGINS.author[channel],
    ]),
  ];
  const connect = [
    "'self'",
    ...origins,
    'https://*.workers.dev',
    'https://*.typedcode.dev',
    // 途中のコミットの時点のアプリ (#1585)
    ...Object.values(APP_ORIGINS).map(({ pagesHost }) => `https://*.${pagesHost}`),
    'https://api.github.com',
    WEB_ANALYTICS_CONNECT_ORIGIN,
  ];
  return contentSecurityPolicyDirectives().map(([name, sources]) =>
    name === 'connect-src' ? ([name, connect] as const) : ([name, sources] as const)
  );
}

/** 配信の規則。`statusPage` は、状況ページを含めるビルドでだけ渡す */
export function deliveryHeaderRules({ statusPage }: { statusPage?: StatusPageOrigins | null } = {}): HeaderRule[] {
  const csp = 'Content-Security-Policy';
  return [
    { path: '/*', detach: [], headers: deliveryHeaders() },
    // Pages は同じ名前のヘッダを重ねて両方送るので、外してから付ける
    ...(statusPage
      ? [{ path: '/status/*', detach: [csp], headers: { [csp]: serializeCsp(statusPageCspDirectives(statusPage)) } }]
      : []),
    versionFileHeaderRule(),
  ];
}
