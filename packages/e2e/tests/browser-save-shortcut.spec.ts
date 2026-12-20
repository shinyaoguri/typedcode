import { expect, test, type Page } from '@playwright/test';
import { EditorApp, readProofEvents } from './helpers/app.js';

/**
 * Cmd+S / Ctrl+S でブラウザの「ページを保存」を開かせない (#1203)。
 *
 * 開くとエディタがフォーカスを失い、保存の手癖が離脱 (`focusChange`) として証明に残る。headless では保存の画面が
 * 出ないので、keydown の既定の動作が止まったか (`defaultPrevented`) を見る。組み合わせの細かい場合分けは editor の
 * `browserSaveShortcut.test.ts` が固定している。実際に画面が開かないことは macOS の Chrome で手動で確かめる。
 */

type SeenKey = { combo: string; prevented: boolean };

/** 修飾でないキーの keydown を、ページの処理が全部済んだ後 (window のバブリング) に見て残す */
async function watchKeydowns(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen: SeenKey[] = [];
    (window as unknown as { seenKeydowns: SeenKey[] }).seenKeydowns = seen;
    window.addEventListener('keydown', (e) => {
      if (['Control', 'Meta', 'Shift', 'Alt'].includes(e.key)) return;
      const held = [e.ctrlKey && 'Control', e.metaKey && 'Meta', e.shiftKey && 'Shift'].filter(Boolean);
      seen.push({ combo: [...held, e.key.toLowerCase()].join('+'), prevented: e.defaultPrevented });
    });
  });
}

/** 押した組み合わせごとに、既定の動作が止まったかを返す */
async function pressAll(page: Page, combos: string[]): Promise<SeenKey[]> {
  await page.evaluate(() => {
    (window as unknown as { seenKeydowns: SeenKey[] }).seenKeydowns.length = 0;
  });
  for (const combo of combos) await page.keyboard.press(combo);
  return page.evaluate(() => (window as unknown as { seenKeydowns: SeenKey[] }).seenKeydowns);
}

const SAVE_COMBOS = ['Control+s', 'Meta+s', 'Control+Shift+s', 'Meta+Shift+s'];
const ALL_PREVENTED = SAVE_COMBOS.map((combo) => ({ combo, prevented: true }));

test('Cmd+S / Ctrl+S はコードの欄でも外でもブラウザに渡らず、打鍵の記録には残る (#1203)', async ({ page }) => {
  await watchKeydowns(page);
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('a');

  expect(await pressAll(page, SAVE_COMBOS), 'in the code').toEqual(ALL_PREVENTED);
  await page.locator('#run-code-btn').focus();
  expect(await pressAll(page, SAVE_COMBOS), 'outside the code').toEqual(ALL_PREVENTED);

  await app.focusEditor();
  await app.waitForSynced();
  const events = await readProofEvents(await app.exportAllTabs());
  const recorded = events.flatMap((e) => {
    const data = e.data as { key?: string; modifiers?: { ctrl?: boolean; meta?: boolean; shift?: boolean } } | null;
    if (e.type !== 'keyDown' || data?.key?.toLowerCase() !== 's') return [];
    const { ctrl, meta, shift } = data.modifiers ?? {};
    return [[ctrl && 'Control', meta && 'Meta', shift && 'Shift', 's'].filter(Boolean).join('+')];
  });
  expect(recorded, 'the keystrokes in the code stay in the proof').toEqual(SAVE_COMBOS);
});

test('試験の開始画面でも、Cmd+S / Ctrl+S はブラウザに渡らない (#1203)', async ({ page }) => {
  await watchKeydowns(page);
  await new EditorApp(page).openExamEntry();
  expect(await pressAll(page, SAVE_COMBOS)).toEqual(ALL_PREVENTED);
});
