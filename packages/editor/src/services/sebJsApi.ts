/**
 * Safe Exam Browser (SEB) の JS API (`window.SafeExamBrowser`) を、形を信用せずに読む関数。SEB の記録
 * (`SebAttestationRecorder.ts`。#1052) と、dev の調査ページ (`dev/sebProbe.ts`。#1043) が使う。
 *
 * `SafeExamBrowser.security.configKey` / `browserExamKey` は、SEB が表示中のページの URL (fragment を除く) と鍵から
 * 計算した SHA-256 で、鍵そのものではない (docs/seb-probe.md)。
 */

/** URL から fragment (`#` 以降) を外す。SEB はハッシュの計算に fragment を含めない */
export function stripFragment(url: string): string {
  const i = url.indexOf('#');
  return i === -1 ? url : url.slice(0, i);
}

/** `window.SafeExamBrowser` から読み取った値 */
export interface SebJsApiInfo {
  present: boolean;
  version: string | null;
  configKey: string | null;
  browserExamKey: string | null;
  appVersion: string | null;
  hasUpdateKeys: boolean;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** `window.SafeExamBrowser` の値を、形を信用せずに読む (無い・形が違うときは null で埋める) */
export function readSebJsApi(seb: unknown): SebJsApiInfo {
  if (seb === null || (typeof seb !== 'object' && typeof seb !== 'function')) {
    return {
      present: false,
      version: null,
      configKey: null,
      browserExamKey: null,
      appVersion: null,
      hasUpdateKeys: false,
    };
  }
  const obj = seb as { version?: unknown; security?: unknown };
  const security =
    obj.security !== null && typeof obj.security === 'object'
      ? (obj.security as { configKey?: unknown; browserExamKey?: unknown; appVersion?: unknown; updateKeys?: unknown })
      : {};
  return {
    present: true,
    version: stringOrNull(obj.version),
    configKey: stringOrNull(security.configKey),
    browserExamKey: stringOrNull(security.browserExamKey),
    appVersion: stringOrNull(security.appVersion),
    hasUpdateKeys: typeof security.updateKeys === 'function',
  };
}

/** `updateKeys` を呼んだ結果 */
export type UpdateKeysOutcome = 'updated' | 'timeout' | 'unavailable' | 'error';

/**
 * `SafeExamBrowser.security.updateKeys(callback)` を呼び、callback が来るか `timeoutMs` が過ぎるまで待つ。
 * SEB は URL が変わった後 (pushState など) に JS API の値を計算し直すためにこれを用意している。
 * 時計は `schedule` で差し替えられる (テスト用)。
 */
export function callUpdateKeys(
  seb: unknown,
  timeoutMs: number,
  schedule: (fn: () => void, ms: number) => unknown = setTimeout
): Promise<UpdateKeysOutcome> {
  const security = (seb as { security?: { updateKeys?: unknown } } | null | undefined)?.security;
  const updateKeys = security?.updateKeys;
  if (typeof updateKeys !== 'function') return Promise.resolve('unavailable');
  return new Promise((resolve) => {
    let settled = false;
    const settle = (outcome: UpdateKeysOutcome): void => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };
    schedule(() => settle('timeout'), timeoutMs);
    try {
      (updateKeys as (cb: () => void) => unknown).call(security, () => settle('updated'));
    } catch {
      settle('error');
    }
  });
}
