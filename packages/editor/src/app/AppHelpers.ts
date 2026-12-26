/**
 * AppHelpers - アプリケーション共通ヘルパー関数
 */

import type { AppContext } from '../core/AppContext.js';
import { LogViewer } from '../ui/components/LogViewer.js';
import { t } from '../i18n/index.js';
import { NOTIFICATION_ANNOUNCE_DELAY_MS } from '../config/timeouts.js';
import { notificationDurationMs } from './notificationDuration.js';

/** いま出ている通知を隠すタイマー */
let hideNotificationTimer: ReturnType<typeof setTimeout> | undefined;

/** 読み上げの領域に文を入れるタイマー */
let announceTimer: ReturnType<typeof setTimeout> | undefined;

/** 読み上げソフトに伝える領域の文を入れ替える (#1232)。`message` が空なら、空にするだけ */
export function announceNotification(message: string): void {
  const announceEl = document.getElementById('notification-announce');
  clearTimeout(announceTimer);
  if (!announceEl) return;
  announceEl.textContent = '';
  if (!message) return;
  announceTimer = setTimeout(() => {
    announceEl.textContent = message;
  }, NOTIFICATION_ANNOUNCE_DELAY_MS);
}

/**
 * 通知メッセージを表示する。出しておく時間は文の長さで決まる。次の通知を出すと置き換わり、時間は数え直す (#1229)
 *
 * `notice` を渡すと `#block-notification[data-notice]` にその id を書く (状態契約。E2E が翻訳文ではなく
 * どの通知かで読むため。#626)。渡さなければ空文字にする (前の通知の id を残さない)。
 */
export function showNotification(message: string, notice?: string): void {
  const blockNotificationEl = document.getElementById('block-notification');
  const blockMessageEl = document.getElementById('block-message');
  if (blockMessageEl) blockMessageEl.textContent = message;
  blockNotificationEl?.setAttribute('data-notice', notice ?? '');
  blockNotificationEl?.classList.remove('hidden');
  announceNotification(message);
  scheduleHideNotification(message);
}

function scheduleHideNotification(message: string): void {
  clearTimeout(hideNotificationTimer);
  hideNotificationTimer = setTimeout(() => {
    document.getElementById('block-notification')?.classList.add('hidden');
    announceNotification('');
  }, notificationDurationMs(message));
}

/**
 * 続けて何度も出しうる通知を、1 つにまとめて出す (#1322)。同じ `notice` が出ている間は、出しておく時間を数え直すだけで、
 * 読み上げ直さない
 */
export function showMergedNotification(message: string, notice: string): void {
  const el = document.getElementById('block-notification');
  if (el?.dataset.notice === notice && !el.classList.contains('hidden')) scheduleHideNotification(message);
  else showNotification(message, notice);
}

/**
 * LogViewerを初期化
 */
export function initializeLogViewer(ctx: AppContext): void {
  // すでに初期化済みの場合はスキップ
  if (ctx.logViewer) return;

  const logEntriesContainer = document.getElementById('log-entries');
  if (!logEntriesContainer) {
    console.error('[TypedCode] log-entries not found!');
    return;
  }

  const initialProof = ctx.tabManager?.getActiveProof();
  if (initialProof) {
    ctx.logViewer = new LogViewer(logEntriesContainer, initialProof);

    // スクリーンショットストレージを設定（プレビュー表示用）
    if (ctx.trackers.screenshot) {
      ctx.logViewer.setScreenshotStorage(ctx.trackers.screenshot.getStorageService());
    }
  }
}

/**
 * 証明ステータスを更新
 */
export function updateProofStatus(ctx: AppContext): void {
  ctx.proofStatusDisplay.update();
}

/**
 * テンプレートインポート処理（ファイル選択ダイアログから）
 */
export async function handleTemplateImport(ctx: AppContext): Promise<void> {
  const { templateImportDialog } = await import('../template/TemplateImportDialog.js');

  if (!ctx.tabManager) return;

  // 1. ファイル選択
  const file = await templateImportDialog.selectFile();
  if (!file) return;

  // 2. ファイル内容を読み取り
  let content: string;
  try {
    content = await file.text();
  } catch {
    showNotification(t('template.readError'));
    return;
  }

  // 3. インポート処理
  const { importTemplateContent } = await import('./TemplateHandler.js');
  await importTemplateContent(ctx, content);
}
