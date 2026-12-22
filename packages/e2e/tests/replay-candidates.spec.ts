import { test, expect } from '@playwright/test';
import { EditorApp, readProofEvents } from './helpers/app.js';
import { runVerifyCliWithAnalysis } from './helpers/verifyCli.js';
import { VerifyWebApp, coverageIntervalsFromCli, proofNames } from './helpers/verifyWeb.js';

/**
 * 途中だけ打鍵の無い挿入が入った答案で、その場所が「再生して見る場所の候補」になり、verify-cli と検証 Web が同じ位置を
 * 指す (#1019)。
 *
 * editor で 打鍵 → 1 行の投入 → 打鍵 と記録して export し、verify-cli の `--analysis-json` の `coverageIntervals` のイベントの番号が
 * proof に記録された投入の位置であることを見る。同じ ZIP を検証 Web に入れて、候補の状態契約が CLI と同じ値になり、候補の
 * ボタンを押すと再生がその挿入の直後へ移ることを、日本語と英語の表示の両方で見る。区切り方と数え方の場合分けは shared の
 * `coverageIntervals.test.ts` が持つ。
 */

const INJECTED = 'int injected = 42;';

test('途中だけ投入した答案で、候補の位置が verify-cli と検証 Web の再生で一致する (日英)', async ({
  page,
  browser,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int before = 1;\n');
  await app.waitForSynced();
  await app.injectCodeBlock(INJECTED);
  await app.typeCode('\nint after = 2;\n');
  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();

  const events = await readProofEvents(zipPath);
  const injectedAt = events.findIndex(({ type, data }) => type === 'contentChange' && data === INJECTED);
  expect(injectedAt).toBeGreaterThan(0);

  const cli = runVerifyCliWithAnalysis(zipPath, ['--mode', 'fast']);
  expect(cli.passed, cli.stdout + cli.stderr).toBe(true);
  const { coverageIntervals, analysis } = cli.analysis[0]!;
  if (coverageIntervals?.status !== 'available') throw new Error('verify-cli did not count the intervals');
  const { intervals } = coverageIntervals;
  // 打鍵だけの区間は候補にならず、投入の入った区間だけが、投入のイベントを指す
  expect(intervals.length, 'the record is split at the signed checkpoints').toBeGreaterThan(1);
  expect(coverageIntervalsFromCli(coverageIntervals).shown).toMatchObject([
    { unattributedChars: INJECTED.length, eventIndex: injectedAt },
  ]);
  const inserted = intervals.reduce((sum, { editEvidence }) => sum + editEvidence.insertedChars, 0);
  expect(inserted, 'the intervals add up to the total').toBe(analysis.coverage?.editEvidence.insertedChars);

  const [filename] = await proofNames(zipPath);
  const shownTexts: string[] = [];
  for (const [locale, lang] of [
    ['ja-JP', 'ja'],
    ['en-US', 'en'],
  ] as const) {
    const context = await browser.newContext({ locale });
    const webPage = await context.newPage();
    const web = new VerifyWebApp(webPage);
    await web.open('fast');
    await web.load([zipPath]);
    await web.readVerdict(filename!);
    await expect(webPage.locator('html')).toHaveAttribute('lang', lang);
    expect(await web.coverageIntervals(), lang).toEqual(coverageIntervalsFromCli(coverageIntervals));

    await webPage.locator('#card-process-summary > .result-card-header').click();
    const candidate = webPage.locator('.replay-candidate');
    // 根拠: 打鍵の文字数と、区切りの署名の時刻が読める
    const target = intervals.find(({ firstUnattributedEventIndex }) => firstUnattributedEventIndex !== null)!;
    const signedAt = (target.startCheckpoint ?? target.endCheckpoint)!.serverTimestamp;
    await expect(candidate).toContainText(signedAt);
    shownTexts.push(((await webPage.locator('.coverage-intervals').textContent()) ?? '').replace(/\s+/g, ' '));

    await candidate.locator('.process-moment-jump').click();
    await expect(webPage.locator('#seekbar-slider')).toHaveValue(String(injectedAt + 1));
    expect(await web.previewContent(), lang).toContain(INJECTED);
    // 1 つ前へ戻すと、投入の前になる
    await webPage.locator('#seekbar-prev').click();
    await expect.poll(() => web.previewContent()).not.toContain(INJECTED);
    await context.close();
  }
  expect(shownTexts[0], 'the two languages have their own words').not.toBe(shownTexts[1]);
  for (const text of shownTexts) expect(text).not.toMatch(/process\.intervals|\$\{/);
});
