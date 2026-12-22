import { expect, type Page } from '@playwright/test';
import type { EditorApp } from './app.js';
import { startRun } from './cExecution.js';
import { ClangDelivery } from './clangDelivery.js';
import { injectQuotaExceeded } from './faults.js';
import { showTerminal } from './runArgs.js';

/**
 * ステータスバーの保存と実行環境の状態 (状態契約 `#sync-status-item[data-state]` / `#runtime-state-indicator[data-runtime-state]`)
 * を順に作る (#971。a11y-axe.spec.ts が文字のコントラストを測る)。画面の巡回 (uiTour.ts) は `synced` と `not-ready` しか通らない。
 *
 * 止めておける状態は実際の操作で作る: `not-ready` (実行する前の C)・`degraded` (IndexedDB だけの容量切れ)・`loading`
 * (コンパイラの取得を途中で止めた実行)。`syncing`・`pending` は一瞬で過ぎて測れず、`failed`・`ready` は同じ画面で上の 3 つと
 * 続けて作れないので、editor (main.ts の `updateSyncStatusUI` と `RuntimeManager.updateIndicator`) が付けるのと同じクラスと
 * 属性を付けて作る。
 */

export interface StatusbarState {
  /** 状態契約の値 */
  name: string;
  /** 文字の色が決まる要素の id */
  textId: 'sync-status' | 'runtime-state-indicator';
  enter: () => Promise<void>;
  /** いまもこの状態か。付けた属性は、アプリが保存や記録をすると書き戻される */
  holds: () => Promise<boolean>;
}

/** `app` (編集できる C のタブ) で作る状態を、作る順に返す。`degraded` と `loading` は後戻りしないので最後に置く。 */
export function statusbarStates(app: EditorApp): StatusbarState[] {
  const { page } = app;
  const sync = page.locator('#sync-status-item');
  const runtime = page.locator('#runtime-state-indicator');

  const syncState = (name: string, enter: () => Promise<void>): StatusbarState => ({
    name,
    textId: 'sync-status',
    enter: async () => {
      await enter();
      await expect(sync).toHaveAttribute('data-state', name);
    },
    holds: async () => (await sync.getAttribute('data-state')) === name,
  });
  const runtimeState = (name: string, enter: () => Promise<void>): StatusbarState => ({
    name,
    textId: 'runtime-state-indicator',
    enter: async () => {
      await enter();
      await expect(runtime).toHaveAttribute('data-runtime-state', name);
    },
    holds: async () => (await runtime.getAttribute('data-runtime-state')) === name,
  });

  return [
    // ターミナルを閉じたままだと、axe はステータスバーの地の色を決められない (ほかの要素と重なるとみなす)
    runtimeState('not-ready', () => showTerminal(page)),
    syncState('syncing', () => markSync(page, 'syncing', 'Syncing...')),
    syncState('pending', () => markSync(page, 'pending', 'Pending')),
    syncState('failed', () => markSync(page, 'failed', 'Not saved')),
    runtimeState('ready', () => markRuntime(page, 'ready', 'Clang ✓')),
    syncState('degraded', async () => {
      await injectQuotaExceeded(page, 'idb');
      await app.typeCode(' ');
    }),
    runtimeState('loading', async () => {
      const delivery = await ClangDelivery.start(page);
      await startRun(page);
      await delivery.waitForStream();
    }),
  ];
}

async function markSync(page: Page, state: string, text: string): Promise<void> {
  await page.locator('#sync-status-item').evaluate(
    (item, { state, text }) => {
      item.setAttribute('class', `status-item sync-status ${state}`);
      item.setAttribute('data-state', state);
      item.querySelector('#sync-status')!.textContent = text;
    },
    { state, text }
  );
}

async function markRuntime(page: Page, state: string, text: string): Promise<void> {
  await page.locator('#runtime-state-indicator').evaluate(
    (indicator, { state, text }) => {
      indicator.setAttribute('class', `runtime-state-indicator ${state}`);
      indicator.setAttribute('data-runtime-state', state);
      indicator.textContent = text;
    },
    { state, text }
  );
}
