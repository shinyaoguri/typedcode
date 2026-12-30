/**
 * 名前の付いていないファイルを 1 つ作って開く。タブの列の「+」(`#add-tab-btn`) と、エクスプローラーの「新規ファイル」
 * (`#new-file-btn`。#1513) が使う。
 */

import type { AppContext } from '../core/AppContext.js';
import { t } from '../i18n/index.js';
import { isTurnstileConfigured } from '../services/TurnstileService.js';
import { showNotification } from './AppHelpers.js';
import { handleWelcomeNewFile } from './WelcomeScreenHandler.js';

export async function createUntitledFile(ctx: AppContext): Promise<void> {
  if (ctx.capabilities.tabLock) return; // タブ固定モード (試験) では新規ファイル不可 (ADR-0010/0011)
  if (!ctx.tabManager) return;

  // ファイルが 1 つも無い画面からは、その画面を閉じてエディタとキャプチャを戻す
  if (ctx.welcomeScreen) return handleWelcomeNewFile(ctx);

  if (isTurnstileConfigured()) {
    showNotification(t('notifications.authRunning'));
  }

  const num = ctx.tabUIController?.getNextUntitledNumber() ?? 1;
  const newTab = await ctx.tabManager.createTab(`Untitled-${num}`, ctx.defaultLanguage, '');

  if (!newTab) {
    showNotification(t('notifications.authFailed'));
    return;
  }

  await ctx.tabManager.switchTab(newTab.id);
  showNotification(t('notifications.newTabCreated'));
}
