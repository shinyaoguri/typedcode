import type { APIRequestContext } from '@playwright/test';

/** Wasmer を動かす C / C++ の Worker。名前は hash 付きなので、配信物の中から探す */
export const CLANG_WORKER_PATH = /^\/assets\/wasm-runtime\/clangWorker-[\w-]+\.js$/;

/**
 * 配信物の JS の chunk を `/` の HTML から import と URL の参照でたどり、`pattern` に合う最初のパスを返す。
 *
 * 参照の文字列を囲む記号は圧縮の道具で変わる。oxc は `"…"` を `` `…` `` にも書き換えるので、どれも読む (#1378)。
 */
export async function findDeliveredAsset(request: APIRequestContext, pattern: RegExp): Promise<string> {
  const html = await (await request.get('/')).text();
  const queue = [...html.matchAll(/(?:src|href)="(\/assets\/[\w.-]+\.js)"/g)].map((m) => m[1] as string);
  const seen = new Set<string>(queue);
  while (queue.length > 0 && seen.size < 400) {
    const path = queue.shift() as string;
    const body = await (await request.get(path)).text();
    for (const m of body.matchAll(/["'`(](\.\/|\/assets\/)([\w./-]+\.js)["'`)]/g)) {
      const next = m[1] === './' ? new URL(m[2] as string, new URL(path, 'http://x')).pathname : `/assets/${m[2]}`;
      if (pattern.test(next)) return next;
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  throw new Error(`配信物の chunk から ${pattern} が見つからない (${seen.size} 個を見た)`);
}
