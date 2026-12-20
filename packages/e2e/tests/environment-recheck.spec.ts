import { test, expect, type Page } from '@playwright/test';
import { EditorApp, readAllProofEvents, readProofEvents, type ProofEvent } from './helpers/app.js';
import { allPassed, runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * typing-proof@2 のタブでは、環境の確認 (`environmentProbe`) が起動時の 1 回で終わらず、再開・タブへの復帰・後からの
 * タブの作成でも、そのとき測った値が残る (#1143、ADR-0069 の決定 6)。typing-proof@1 のタブは起動時の 1 件のまま
 * (startup-oneshot-later-tabs.spec.ts と happy-path.spec.ts)。
 *
 * headless では本物のタブの切り替えが起きないので、`document.visibilityState` を差し替えて `visibilitychange` を投げる。
 * 値が変わったことは、ページの中で自動化の痕跡のグローバルを足して作る。書き出した証明は verify-cli (fast) でも検証する。
 */

const V2_ENTRY = '/casual?tcProofSpec=typing-proof@2';
/** 自動化の痕跡として数えられる名前 (`cdc_` で始まる) */
const MARKER = 'cdc_e2e_marker';

interface Probe {
  trigger: string;
  status: string;
  automationGlobals: string[];
}

const probesOf = (events: ProofEvent[]): Probe[] =>
  events.filter((event) => event.type === 'environmentProbe').map((event) => event.data as Probe);

async function openV2(page: Page): Promise<EditorApp> {
  const app = new EditorApp(page);
  await page.goto(V2_ENTRY);
  await app.waitReady();
  return app;
}

async function setVisibility(page: Page, state: 'hidden' | 'visible'): Promise<void> {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => value === 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

const addMarker = (page: Page): Promise<void> =>
  page.evaluate((name) => {
    (window as unknown as Record<string, unknown>)[name] = true;
  }, MARKER);

test('再読み込みで再開すると、環境の確認が resume の 2 件目として残る', async ({ page }) => {
  const app = await openV2(page);
  await app.typeCode('int a = 1;\n');

  await app.reloadAndResume();
  await app.typeCode('int b = 2;\n');
  await app.waitForSynced();

  const zipPath = await app.exportAllTabs();
  expect(probesOf(await readProofEvents(zipPath)).map(({ trigger, status }) => [trigger, status])).toEqual([
    ['start', 'ok'],
    ['resume', 'ok'],
  ]);
  const result = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  expect(allPassed(result.results), result.stdout + result.stderr).toBe(true);
});

test('タブへの復帰と、後からのタブの作成では、そのとき測り直した値が残る', async ({ page }) => {
  const app = await openV2(page);
  await app.typeCode('int a = 1;\n');

  await setVisibility(page, 'hidden');
  await addMarker(page);
  await setVisibility(page, 'visible');
  await app.addTab();
  expect((await app.snapshot()).tabs.map((tab) => tab.proofSpec)).toEqual(['typing-proof@2', 'typing-proof@2']);
  await app.typeCode('int b = 2;\n');
  await app.waitForSynced();

  const zipPath = await app.exportAllTabs();
  const perTab = [...(await readAllProofEvents(zipPath)).values()]
    .map((events) => probesOf(events).map((probe) => [probe.trigger, probe.automationGlobals.includes(MARKER)]))
    .sort((a, b) => b.length - a.length);
  expect(perTab).toEqual([
    [
      ['start', false],
      ['visible', true],
    ],
    [['start', true]],
  ]);
  const result = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  expect(allPassed(result.results), result.stdout + result.stderr).toBe(true);
});
