import type { APIResponse, Route } from '@playwright/test';

/**
 * `page.route` の中で、書き換える元の応答を取り直す。開発サーバとの接続が切れた (ECONNRESET) ときだけ取り直し、HTTP の
 * エラー応答はそのまま返す。素の `route.fetch()` は、切断 1 回でテストを落とす (#1404)。
 */
export function refetch(route: Route): Promise<APIResponse> {
  return route.fetch({ maxRetries: 3 });
}
