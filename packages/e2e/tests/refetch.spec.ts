import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, expect } from '@playwright/test';
import { refetch } from './helpers/refetch.js';

/**
 * 応答を書き換えるテストが使う `refetch` (helpers/refetch.ts) が、接続の切断 1 回では落ちず、HTTP のエラー応答は取り直さずに
 * 返すこと (#1404)。editor は開かず、最初の接続だけを切る手元のサーバを相手にする。
 */
test('#1404: 応答の取り直しは、接続が切れたときだけやり直す', async ({ page }) => {
  let requests = 0;
  const server = createServer((_req, res) => {
    requests++;
    if (requests === 1) {
      res.socket!.resetAndDestroy();
      return;
    }
    res.writeHead(503, { 'content-type': 'text/html' }).end('second');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  let failure: unknown = null;
  await page.route(url, async (route) => {
    try {
      const response = await refetch(route);
      await route.fulfill({ response, body: `${await response.text()} (rewritten)` });
    } catch (err) {
      failure = err;
      await route.abort();
    }
  });

  const response = await page.goto(url).catch(() => null);
  const body = await response?.text();
  // keep-alive の接続が残っていると、close だけでは終わらない
  server.closeAllConnections();
  server.close();

  expect(failure).toBeNull();
  expect({ status: response?.status(), body, requests }).toEqual({
    status: 503,
    body: 'second (rewritten)',
    requests: 2,
  });
});
