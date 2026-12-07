import { test, expect } from '@playwright/test';
import { EditorApp, readProofEvents, readProofJson } from './helpers/app.js';
import type { ProofCheckpoint } from './helpers/app.js';
import { openClosedTabsUntilListed, reopenClosedTab } from './helpers/closedTabs.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * #935: editor が typing-proof@1 で記録・export できる (既定は legacy のまま)。
 *
 * 新仕様への切り替えは dev ビルド限定 (localStorage `typedcode.dev.proofSpec`)。本番には切り替えを残さない
 * (production-build.spec が見る)。ここでは切り替えた /casual で打鍵 → 言語の切り替え → リロード → タブを閉じて
 * 開き直し → export し、verify-cli を既定の full モード (PoSW 全再計算) で通す。
 *
 * - 全イベントの PoSW は 1000 反復 (typing-proof@1 の固定値。legacy は 10,000)
 * - 署名 cp は signed-checkpoint@1 (token の仕様で決まる。legacy の cp が混ざらない)
 * - 言語の切り替えは verify-cli の `languageHistory` に順番どおり出る
 * - リロードと閉じたタブの開き直しを経ても同じ仕様で続く (復元が legacy に戻らない)
 */
test.describe('dev で typing-proof@1 に切り替えた /casual', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('typedcode.dev.proofSpec', 'typing-proof@1');
    });
  });

  test('typing-proof@1: 打鍵・言語の切り替え・リロード・閉じたタブの開き直しを経た export が verify-cli (full) で pass する', async ({
    page,
  }) => {
    // 記録に失敗したイベント (チェーンに載らず捨てられた) があれば、editor は console.error を出す
    const recordingErrors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error' && message.text().includes('Event recording error')) {
        recordingErrors.push(message.text());
      }
    });
    const app = new EditorApp(page);
    await app.openCasualFresh();

    await app.typeCode('int a = 1;\n');
    await app.setLanguage('python');
    await app.typeCode('b = 2\n');
    await app.waitForSynced();

    // リロードしても新仕様のまま続く
    await app.reloadAndResume();
    await app.typeCode('c = 3\n');

    // 2 本目のタブを作って閉じ、閉じたタブから開き直しても新仕様のまま続く
    await app.addTab();
    const second = (await app.tabs())[1]!;
    await app.typeCode('d = 4\n');
    await app.waitForSynced();
    await app.requestCloseTab(second.id);
    await app.answerCloseTab('confirm');
    await openClosedTabsUntilListed(app, second.id);
    await reopenClosedTab(app, second.id);
    await app.typeCode('e = 5\n');
    await app.waitForSynced();

    const zipPath = await app.exportAllTabs();
    const result = runVerifyCliWithResult(zipPath);

    expect(recordingErrors, 'no event was dropped while recording').toEqual([]);
    expect(result.passed, result.stdout + result.stderr).toBe(true);
    expect(result.results.length).toBeGreaterThan(0);
    for (const entry of result.results) {
      expect(entry.valid, `${entry.filename}: ${entry.errorMessage ?? ''}`).toBe(true);
      expect(entry.spec).toBe('typing-proof@1');
    }

    // 言語の切り替えの履歴: 最初のタブは c で始まり python に切り替えた
    const first = result.results.find((entry) => (entry.languageHistory ?? []).some((h) => h.language === 'python'));
    expect(first, 'a proof whose language history shows the switch').toBeDefined();
    expect(first!.languageHistory!.map((h) => h.language)).toEqual(['c', 'python']);

    // 最初のタブの proof: 全イベントが 1000 反復で、署名 cp は signed-checkpoint@1
    const events = await readProofEvents(zipPath);
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect((event.posw as { iterations?: number } | undefined)?.iterations, `event ${String(event.type)}`).toBe(1000);
    }
    const proof = (await readProofJson(zipPath)) as { checkpoints?: ProofCheckpoint[] };
    const signed = (proof.checkpoints ?? []).filter((cp) => cp.signature);
    expect(signed.length, 'at least one signed checkpoint').toBeGreaterThan(0);
    for (const cp of signed) {
      expect(cp.signature!.payload).toMatchObject({ kind: 'signed-checkpoint', proofSpec: 'typing-proof@1' });
    }
  });
});

test('既定 (切り替えなし) の /casual は legacy のまま記録する', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int a = 1;\n');
  await app.waitForSynced();

  const zipPath = await app.exportAllTabs();
  const result = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);

  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(result.results[0]!.spec).toBe('legacy-typing-proof@1.2.0');
});
