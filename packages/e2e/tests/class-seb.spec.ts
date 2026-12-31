import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { devices, expect, test, type Page } from '@playwright/test';
import { EditorApp, installTermsAccepted, type ProofEvent, readAllProofEvents } from './helpers/app.js';
import { examField, openAuthorFolder, openExamSettings, openExportView, saveAllDocuments } from './helpers/author.js';
import { openClosedTabsUntilListed, reopenClosedTab } from './helpers/closedTabs.js';
import { SEB_FILE } from './helpers/examAuthoring.js';
import { deleteFile } from './helpers/explorer.js';
import { expectOnBar, notice } from './helpers/noticeBar.js';
import {
  CLASS_POLICIES,
  classPackageFile,
  contractOf,
  capabilityContract,
  loadClassPackage,
  sampleClassPackage,
  waitDialogOpen,
} from './helpers/scenario.js';
import { installSebWithConfigKey, SEB_TOKENS, waitSebAttested, watchSebApi } from './helpers/seb.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * 授業・課題の配布物 (`.tcclass`) に Safe Exam Browser (SEB) を指定する (#1051 / ADR-1051)。
 *
 * - `/author` で選んだ `.seb` の Config Key が `tcclass/4` に入り、その配布物は `-seb` の付いた作業スペースで開く
 * - SEB の外では、止めずに警告を出し、能力は指定が無いときと同じで、どのタブにも `sebAbsent` が付く
 * - SEB の中では、画面共有・撮影・フルスクリーンを求めず、どのタブにも署名つきの記録が付く
 * - 授業は試験と違ってタブが増えるので、後から足したタブと、開き直した「削除したファイル」にも記録が付く
 *
 * どちらの答案も、verify-cli に配布物を渡すと、記録と Config Key の照合の結果が付く (#1639。4 つの結果と検証 Web は
 * seb-evidence.spec.ts)。
 *
 * SEB の中は、Chromium に SEB の UA のトークンと JS API を足して再現する (helpers/seb.ts)。
 */

const CONFIG_KEY = 'a'.repeat(64);

const eventsOfType = (events: readonly ProofEvent[], type: string): ProofEvent[] =>
  events.filter((event) => event.type === type);

/** 書き出した ZIP の proof を、verify-cli が受け入れ、SEB の記録をどれも `sebCode` と照合することを確かめてから返す */
async function exportedProofs(
  app: EditorApp,
  packagePath: string,
  sebCode: string
): Promise<Map<string, ProofEvent[]>> {
  await app.waitForSynced();
  const zipPath = await app.exportViaLogButton();
  const cli = runVerifyCliWithResult(zipPath, ['--mode', 'fast', '--class-package', packagePath]);
  expect(cli.exitCode, cli.stdout + cli.stderr).toBe(0);
  expect(cli.results.map((result) => result.classMaterials?.seb?.code)).toEqual(cli.results.map(() => sebCode));
  return readAllProofEvents(zipPath);
}

async function openEntry(page: Page, path: string): Promise<EditorApp> {
  const app = new EditorApp(page);
  await installTermsAccepted(page);
  await page.goto(path);
  await waitDialogOpen(app, 'welcome');
  return app;
}

test('/author で .seb を選んだ授業を SEB の外で開くと、止めずに警告を出し、後から足したタブと開き直したタブにも sebAbsent が付く', async ({
  page,
}) => {
  await openAuthorFolder(page, 'class-seb-1051', {
    'quiz.seb': readFileSync(SEB_FILE.path, 'utf8'),
    'max.problem.yaml': 'format: tc-problem/1\nid: max\nstatement: max.md\n',
    'max.md': '# max\n',
    '授業.exam.yaml':
      'format: tc-exam/1\nexamId: week-7\nkind: class\nlanguages: [c, python]\nproblems: [max.problem.yaml]\n',
  });
  await openExamSettings(page, '授業.exam.yaml');
  await examField(page, 'class-policy').selectOption('classroom');
  await examField(page, 'seb').selectOption('quiz.seb');
  await expect(page.locator('[data-seb-summary]')).toHaveAttribute('data-config-key', SEB_FILE.configKey.slice(0, 8));
  await saveAllDocuments(page);
  await openExportView(page);
  await expect(page.locator('[data-export-seb-warnings]')).toHaveAttribute('data-export-seb-warnings', '1');
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#author-build-btn').click()]);
  const packagePath = test.info().outputPath('week-7.tcclass');
  await download.saveAs(packagePath);
  const pkg = JSON.parse(readFileSync(packagePath, 'utf8')) as Record<string, unknown>;
  expect([pkg.schema, pkg.seb]).toEqual(['tcclass/4', { configKeys: [SEB_FILE.configKey] }]);

  const api = watchSebApi(page);
  const app = await openEntry(page, '/assignment');
  const { askedScreenShare } = await loadClassPackage(app, classPackageFile(pkg));
  await expect(page).toHaveURL(/\/w\/class\/week-7\/classroom-seb$/);
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-seb-mode', 'outside');
  expect([askedScreenShare, await capabilityContract(page)]).toEqual([true, contractOf(CLASS_POLICIES.classroom)]);
  await expectOnBar(page, 'seb-outside');
  await app.typeCode('int max;');
  const [problemTab] = (await app.snapshot()).tabs;
  await app.addTab();
  await app.typeCode('int other;');

  await app.waitForSynced();
  await deleteFile(app, problemTab!.id);
  await openClosedTabsUntilListed(app, problemTab!.id);
  await reopenClosedTab(app, problemTab!.id);

  const proofs = [...(await exportedProofs(app, packagePath, 'seb-opened-outside')).entries()];
  // 開き直したタブには、開いたときと開き直したときの 2 件が付く
  const counts = proofs.map(([, events]) => eventsOfType(events, 'sebAbsent').length).sort();
  expect(counts).toEqual([1, 2]);
  expect(api.requests).toEqual([]);
});

test.describe('SEB の中で開いた、SEB 指定の授業', () => {
  test.use({ userAgent: `${devices['Desktop Chrome'].userAgent}${SEB_TOKENS}` });
  test.beforeEach(({ page }) => installSebWithConfigKey(page, CONFIG_KEY));

  test('画面共有と全画面の記録を省き、問題のタブと後から足したタブに、Config Key と合う署名つきの記録が付く', async ({
    page,
  }) => {
    const pkg = {
      ...sampleClassPackage(),
      schema: 'tcclass/4',
      policy: CLASS_POLICIES.classroom,
      seb: { configKeys: [CONFIG_KEY] },
    };
    const packagePath = test.info().outputPath('week3.tcclass');
    writeFileSync(packagePath, JSON.stringify(pkg));
    const api = watchSebApi(page);
    const app = await openEntry(page, '/seb/assignment');
    const { askedScreenShare } = await loadClassPackage(app, classPackageFile(pkg));
    // この時点の URL には、記録の途中の nonce が載っていることがある。クエリを含む比較は、記録がそろった後にする
    const { origin, pathname } = new URL(page.url());
    expect(pathname).toBe('/seb/w/class/2026-algo-week3/classroom-seb');
    await expect(page.locator('html')).toHaveAttribute('data-seb-mode', 'inside');
    expect([askedScreenShare, await capabilityContract(page)]).toEqual([
      false,
      contractOf({ screenshots: false, fullscreenTracking: false, preExportBestEffort: true }),
    ]);
    await expect(notice(page, 'seb-outside')).toHaveCount(0);

    await waitSebAttested(page, api, 2);
    await app.addTab();
    await app.typeCode('int other;');
    await waitSebAttested(page, api, 3);
    expect(page.url()).toBe(`${origin}${pathname}`);

    const proofs = [...(await exportedProofs(app, packagePath, 'seb-match')).values()];
    expect(proofs).toHaveLength(3);
    for (const events of proofs) {
      const records = eventsOfType(events, 'sebAttestation').map(
        ({ data }) => (data as { payload: { url: string; configKeyHash: string } }).payload
      );
      expect(records).toHaveLength(1);
      const { url: signedUrl, configKeyHash } = records[0]!;
      expect(configKeyHash).toBe(createHash('sha256').update(`${signedUrl}${CONFIG_KEY}`).digest('hex'));
      const types = new Set(events.map(({ type }) => type));
      for (const type of [
        'sebAbsent',
        'screenShareStart',
        'screenShareOptOut',
        'screenshotCapture',
        'fullscreenChange',
      ])
        expect(types.has(type), type).toBe(false);
    }
  });
});
