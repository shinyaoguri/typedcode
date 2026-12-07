import { test, expect } from '@playwright/test';
import { authorRoot, authorUrl } from './helpers/author.js';

/**
 * editor の dev サーバの `/author` から作問画面に入れる (#807)。
 *
 * 作問画面 (`packages/author`) は editor とは別の dev サーバ (別のポート) で動く。利用者から見た URL (`/author`) を
 * 保つため、editor の dev サーバは `/author` を author の dev サーバへ 302 でリダイレクトする (scripts/dev-redirect.mjs。
 * 転送にすると author の HTML の `/src/main.ts` が editor のオリジンで解決されて壊れる。#829 の verify と同じ)。
 *
 * オラクルは「着いた先が author の dev サーバ」「起動画面の状態契約 (`data-workspace-state`) が出る」「pageerror が 0 件」の 3 点。
 */
test('editor の /author から作問画面の起動画面に着き、エラーなく起動する', async ({ page, baseURL }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto(new URL('/author?lang=en', baseURL).toString());

  expect(new URL(page.url()).origin, 'author の dev サーバへ移っている').toBe(new URL(authorUrl()).origin);
  expect(new URL(page.url()).searchParams.get('lang'), 'クエリがリダイレクトで落ちない').toBe('en');
  await expect(authorRoot(page)).toHaveAttribute('data-workspace-state', 'welcome');
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});
