import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { writeFrozenLegacyCasual } from './helpers/frozenProofs.js';
import { MIXED_SUBMISSIONS, submissionFiles, writeSubmissionZips } from './helpers/submissionSet.js';
import { VerifyWebApp, type VerifyFolderFile } from './helpers/verifyWeb.js';

/**
 * 検証 Web の「提出物の一覧」(#1443): 1 クラスぶんの提出物を 1 人 1 行で見渡し、行から 1 件の画面を開く。
 *
 * 提出物は凍結 proof から作る (`helpers/submissionSet.ts`)。どれにもソースと README が入っていて、行には数えない。editor の
 * export を要さない。値は `data-*` の状態契約で読み、1 件の画面 (結果パネル) の判定と同じことも見る (Web と CLI の一致は
 * verify-web-parity が見る)。
 *
 * - ZIP・フォルダ・フォルダの中の ZIP・単体の proof が、それぞれ 1 件 1 行になる
 * - 途切れた記録と、対応していない版・読めないファイルは、色を除いても形と文で見分けられる
 * - マウスでもキーボードだけでも、行から 1 件を開いて一覧へ戻れる。開いているものを一覧が奪わない
 * - 40 件の検証が続いている間も、絞り込みと行の選択が利く。行の要素は 1 件 1 回しか作らない
 */

const FILTER = '#submission-filter';
const LIST_TAB = '#tabbar .tab-submission-list';

const outDir = () => test.info().outputPath('submissions');
const activeTab = (page: Page) => page.locator('#tabbar .editor-tab[data-active="true"]');

/** 一覧に出ている検証がすべて終わるまで待つ */
async function waitChecked(web: VerifyWebApp, total: number): Promise<void> {
  await expect.poll(() => web.submissionCounts(), { timeout: 60_000 }).toMatchObject({ total, checking: 0 });
}

test.describe('verify Web list of submissions (#1443)', () => {
  test('dropping several submissions shows one row for each of them, and leaves out sources and README files', async ({
    page,
  }) => {
    const web = new VerifyWebApp(page);
    await web.open('fast');
    await web.addFiles(await writeSubmissionZips(outDir(), MIXED_SUBMISSIONS));
    await expect(page.locator('#submission-list')).toBeVisible();
    await waitChecked(web, 10);

    const rows = await web.submissionRows();
    expect(rows.map(({ name, files }) => [name, files])).toEqual(
      Object.entries(MIXED_SUBMISSIONS).map(([name, contents]) => [name, Object.keys(contents).length])
    );
    expect(await web.submissionCounts()).toEqual({ total: 10, checking: 0, intact: 6 });
    // 一覧を出している間は、どのファイルも選ばれていない。1 件のための欄も出さない
    expect(await web.activeFileItemFilename()).toBeNull();
    for (const id of ['#result-container', '#result-panel', '#result-side', '#timeline-section']) {
      await expect(page.locator(id)).toBeHidden();
    }
  });

  test('an opened folder shows one row for each folder of a student and for each ZIP file in it', async ({ page }) => {
    const web = new VerifyWebApp(page);
    await web.open('fast');
    const [zipPath] = await writeSubmissionZips(outDir(), { K24003: { max: 'practice' } });
    const files: VerifyFolderFile[] = [{ path: 'group-a/K24003.zip', from: zipPath! }];
    for (const [folder, contents] of [
      ['group-a/K24001', { ex1: 'practice', ex2: 'practice' }],
      ['group-a/K24002', { max: 'practice' }],
    ] as const) {
      files.push(...(await folderFiles(folder, submissionFiles(outDir(), contents))));
    }
    await web.openFolder('class-3', files);
    await waitChecked(web, 3);

    expect((await web.submissionRows()).map(({ name, files }) => [name, files])).toEqual([
      ['group-a/K24001', 2],
      ['group-a/K24002', 1],
      ['group-a/K24003', 1],
    ]);
  });

  test('broken and unchecked records differ from intact ones by sign and text, and agree with the screen of one proof', async ({
    page,
  }) => {
    const web = new VerifyWebApp(page);
    await web.open('fast');
    await web.addFiles(await writeSubmissionZips(outDir(), MIXED_SUBMISSIONS));
    await waitChecked(web, 10);

    const rows = await web.submissionRows();
    const rowOf = (name: string) => rows.find((row) => row.name === name)!;
    expect(rowOf('K24002')).toMatchObject({ record: 'intact', integrity: 'proven', brokenAt: null, attention: false });
    expect(rowOf('K24004')).toMatchObject({
      record: 'broken-chain',
      integrity: 'failed',
      brokenAt: 5,
      attention: true,
    });
    expect(rowOf('K24006')).toMatchObject({ record: 'unsupported', integrity: 'not-evaluated', temporal: null });
    expect(rowOf('K24009')).toMatchObject({ record: 'unreadable', integrity: null, attention: true });
    // 中の 5 件のうち 1 件だけが途切れている提出物も、途切れていると出す
    expect(rowOf('K24007')).toMatchObject({ files: 5, record: 'broken-chain', brokenAt: 5 });

    // 色を使わずに見分ける手がかり: 印の形 (アイコンの文字) と文がどれも違う
    const signs = await Promise.all(
      ['K24002', 'K24004', 'K24006'].map((name) =>
        web
          .submissionRow(name)
          .locator('[data-column="record"]')
          .evaluate((cell) => [
            getComputedStyle(cell.querySelector('i')!, '::before').content,
            cell.textContent!.trim(),
          ])
      )
    );
    expect(new Set(signs.map(([shape]) => shape)).size).toBe(3);
    expect(new Set(signs.map(([, text]) => text)).size).toBe(3);

    await page.locator('#submission-attention').click();
    await expect(page.locator('#submission-attention')).toHaveAttribute('aria-pressed', 'true');
    expect((await web.submissionRows()).map(({ name }) => name)).toEqual(
      rows.filter(({ attention }) => attention).map(({ name }) => name)
    );

    // 1 件の画面の判定と同じ値。行を開くと、途切れているファイルが開く
    for (const name of ['K24004', 'K24007', 'K24006']) {
      const { integrity, brokenAt, temporal } = rowOf(name);
      await web.submissionRow(name).click();
      await expect(page.locator('#assurance-strip')).toHaveAttribute('data-integrity', integrity!);
      expect(await web.headline()).toMatchObject({ brokenAt, time: temporal });
      await page.locator(LIST_TAB).click();
    }
  });

  test('a submission opens from the keyboard alone, and the list comes back to the same row', async ({ page }) => {
    const web = new VerifyWebApp(page);
    await web.open('fast');
    await web.addFiles(await writeSubmissionZips(outDir(), MIXED_SUBMISSIONS));
    await waitChecked(web, 10);

    await page.locator(FILTER).focus();
    await page.keyboard.type('k2400');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(web.submissionRow('K24003').locator('.submission-name')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#submission-list')).toBeHidden();
    expect(await web.activeFileItemFilename()).toBe('ex2_proof.json');
    expect(await web.displayedFilename()).toBe('ex2_proof.json');

    // 一覧のタブの名前は button なので、キーボードで戻れる。戻ると、開いた行にフォーカスがある
    await page.locator(`${LIST_TAB} .tab-filename`).focus();
    await page.keyboard.press('Enter');
    await expect(web.submissionRow('K24003').locator('.submission-name')).toBeFocused();
    expect(await web.activeFileItemFilename()).toBeNull();

    // 行の中のファイルへ左右で移って、そのファイルを開く
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    expect(await web.displayedFilename()).toBe('ex1_proof.json');
  });

  test('the list never takes the screen from an open file, and a closed list comes back from the sidebar', async ({
    page,
  }) => {
    const web = new VerifyWebApp(page);
    await web.open('fast');
    const [first, ...rest] = await writeSubmissionZips(outDir(), {
      K24001: { max: 'practice' },
      K24002: { min: 'practice' },
      K24003: { sum: 'practice' },
    });
    // 提出物が 1 件なら、一覧を挟まずに開く
    await web.addFiles([first!]);
    await expect.poll(() => web.activeTabFilename()).toBe('max_proof.json');
    await expect(page.locator(LIST_TAB)).toHaveCount(0);

    await web.addFiles(rest);
    await expect(page.locator(LIST_TAB)).toBeVisible();
    expect(await web.activeTabFilename()).toBe('max_proof.json');

    await page.locator(LIST_TAB).hover();
    await page.locator(`${LIST_TAB} .tab-close-btn`).click();
    await expect(page.locator(LIST_TAB)).toHaveCount(0);
    expect(await web.displayedFilename()).toBe('max_proof.json');
    await page.locator('#submission-list-btn').click();
    await expect(activeTab(page)).toHaveAttribute('data-id', 'submission-list');
    expect(await web.submissionRows()).toHaveLength(3);
  });

  test('with 40 submissions still being checked, filtering and opening a row respond', async ({ page }) => {
    const web = new VerifyWebApp(page);
    // PoSW を持つ以前の形式を full で検証する。1 件に時間がかかるので、操作の間は検証が終わらない
    await web.open('full');
    const names = Array.from({ length: 40 }, (_, i) => `s${String(i + 1).padStart(2, '0')}_proof.json`);
    await web.addFiles(names.map((name) => writeFrozenLegacyCasual(outDir(), name)));
    await expect.poll(async () => (await web.submissionRows()).length).toBe(40);

    await page.locator(FILTER).fill('s3', { timeout: 2_000 });
    expect((await web.submissionRows()).map(({ name }) => name)).toEqual(names.slice(29, 39));
    await web.submissionRow('s35_proof.json').click({ timeout: 2_000 });
    expect(await web.activeTabFilename()).toBe('s35_proof.json');
    await page.locator(LIST_TAB).click({ timeout: 2_000 });
    await expect(page.locator('#submission-list')).toBeVisible();

    expect((await web.submissionCounts()).checking, 'most of them are still being checked').toBeGreaterThan(20);
  });

  test('checking 40 submissions rewrites their rows in place', async ({ page }) => {
    const web = new VerifyWebApp(page);
    await web.open('fast');
    const zips = await writeSubmissionZips(
      outDir(),
      Object.fromEntries(
        Array.from({ length: 40 }, (_, i) => [`K24${String(i + 1).padStart(3, '0')}`, { max: 'practice' }])
      )
    );
    await page.evaluate(() => {
      const counts = { rows: 0 };
      (window as unknown as { __tcListRows: typeof counts }).__tcListRows = counts;
      new MutationObserver((records) => {
        for (const { addedNodes } of records) counts.rows += addedNodes.length;
      }).observe(document.getElementById('submission-rows')!, { childList: true });
    });
    await web.addFiles(zips);
    await waitChecked(web, 40);

    expect(await web.submissionCounts()).toMatchObject({ intact: 40 });
    expect(await page.evaluate(() => (window as unknown as { __tcListRows: { rows: number } }).__tcListRows.rows)).toBe(
      40
    );
  });
});

/** `submissionFiles` の中身をディスクに置き、フォルダ `folder` の中のファイルとして返す */
async function folderFiles(folder: string, contents: ReadonlyMap<string, string>): Promise<VerifyFolderFile[]> {
  const dir = join(outDir(), 'folders', folder);
  await mkdir(dir, { recursive: true });
  return Promise.all(
    [...contents].map(async ([name, content]) => {
      const from = join(dir, name);
      await writeFile(from, content);
      return { path: `${folder}/${name}`, from };
    })
  );
}
