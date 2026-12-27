/** 状況ページ (#1506) の通信。失敗は例外にせず、理由つきの値で返す */

import type { Failure } from './model.js';

export const GITHUB_API = 'https://api.github.com/repos/shinyaoguri/typedcode';

export const TIMEOUT_MS = 10_000;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export type JsonResult =
  { readonly ok: true; readonly body: unknown } | { readonly ok: false; readonly failure: Failure };

/** JSON を読む関数。`accept` は、成功のほかに本文を読んでよいステータス */
export type ReadJson = (url: string, accept?: number) => Promise<JsonResult>;

export const failure = (reason: Failure['reason'], httpStatus?: number): Failure => ({
  kind: 'unavailable',
  reason,
  ...(httpStatus === undefined ? {} : { httpStatus }),
});

/** 1 つの要求を `timeoutMs` で打ち切る `ReadJson` を作る */
export function jsonReader({
  fetch: fetchImpl = (url, init) => fetch(url, init),
  timeoutMs = TIMEOUT_MS,
}: {
  readonly fetch?: Fetch;
  readonly timeoutMs?: number;
} = {}): ReadJson {
  return async (url, accept) => {
    const signal = AbortSignal.timeout(timeoutMs);
    let text: string;
    try {
      const response = await fetchImpl(url, { cache: 'no-store', credentials: 'omit', signal });
      if (!response.ok && response.status !== accept) {
        return { ok: false, failure: failure('http', response.status) };
      }
      text = await response.text();
    } catch {
      return { ok: false, failure: failure(signal.aborted ? 'timeout' : 'network') };
    }
    try {
      return { ok: true, body: JSON.parse(text) };
    } catch {
      return { ok: false, failure: failure('format') };
    }
  };
}
