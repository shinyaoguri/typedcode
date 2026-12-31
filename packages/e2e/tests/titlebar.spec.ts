import { expect, type Page, test } from '@playwright/test';
import { EditorApp } from './helpers/app.js';
import { openAuthorFolder, TWO_PROBLEMS } from './helpers/author.js';
import { scanA11y } from './helpers/a11y.js';
import { writeSubmissionZips } from './helpers/submissionSet.js';
import { settle } from './helpers/uiTour.js';
import { allPassed, runVerifyCliWithResult } from './helpers/verifyCli.js';
import { VerifyWebApp } from './helpers/verifyWeb.js';

/**
 * 画面の上端のタイトルバーと、ファイル名で開く (Ctrl+P) (#1636)。
 *
 * - 3 つのアプリで、高さ・色・探す欄・開閉のボタンの見た目と位置が同じ。480px でも重ならず、はみ出さない
 * - エディタと検証 Web で、欄か Ctrl+P から一覧を出して開ける。エディタでは閉じたファイルも開き直せる
 * - エディタの欄に打った文字は記録に入らず、書き出した証明が検証に通る
 * - ダイアログと試験の開始画面の後ろでは一覧を出さず、ブラウザの印刷も出さない
 *
 * 開閉のボタンが動かないことと印は workbench-look.spec.ts、/author の一覧は author-keyboard.spec.ts、beta の帯との
 * 並びは beta-notice.spec.ts が見る。
 */

const quick = (page: Page) => page.locator('#quick-open');
const quickPaths = (page: Page) =>
  quick(page)
    .locator('[data-quick-path]')
    .evaluateAll((rows) => rows.map((row) => row.dataset.quickPath));

const activeTabId = async (app: EditorApp) => (await app.snapshot()).activeTabId!;

/** Ctrl+P を押し、ブラウザの既定の動作 (印刷) が止められたかを返す */
async function pressCtrlP(page: Page): Promise<boolean> {
  await page.evaluate(() => {
    const w = window as unknown as { __printPrevented: Promise<boolean> };
    w.__printPrevented = new Promise((resolve) => {
      // 全部のリスナーが終わってから読む
      const read = (e: KeyboardEvent) => {
        if (e.key.toLowerCase() !== 'p') return;
        document.removeEventListener('keydown', read, true);
        setTimeout(() => resolve(e.defaultPrevented));
      };
      document.addEventListener('keydown', read, true);
    });
  });
  await page.keyboard.press('Control+p');
  return page.evaluate(() => (window as unknown as { __printPrevented: Promise<boolean> }).__printPrevented);
}

/** タイトルバーの見た目と、中の部品の位置 (縦は、バーの上端から) */
async function readTitlebar(page: Page) {
  return page.locator('.titlebar').evaluate((bar) => {
    const styles = (element: Element, names: string[]) => {
      const style = getComputedStyle(element);
      return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name)]));
    };
    const start = bar.getBoundingClientRect().top;
    const box = (element: Element) => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      return [left, top - start, right, bottom - start].map(Math.round);
    };
    const search = bar.querySelector('.command-center')!;
    const toggles = [...bar.querySelectorAll('.titlebar-actions .layout-toggle')];
    return {
      bar: { box: box(bar), style: styles(bar, ['background-color', 'border-bottom-color']) },
      search: {
        box: box(search),
        ...styles(search, ['background-color', 'color', 'border-top-color', 'border-top-left-radius', 'font-size']),
      },
      // 右端から数えた並び (/author には右のサイドバーが無いので 2 つ)
      toggles: toggles.reverse().map((toggle) => ({ box: box(toggle), ...styles(toggle, ['color']) })),
      scrolls: bar.scrollWidth > bar.clientWidth,
    };
  });
}

for (const width of [1280, 480]) {
  test(`the title bar looks the same in the three apps and nothing in it overlaps, at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const read = async () => {
      await page.mouse.move(width / 2, 400);
      const themes = [];
      for (const theme of ['dark', 'light']) {
        await page.evaluate((value) => document.documentElement.setAttribute('data-theme', value), theme);
        await settle(page);
        themes.push(await readTitlebar(page));
      }
      return themes;
    };
    await new EditorApp(page).openCasualFresh();
    // 規約の通知と続いている知らせの帯は、タイトルバーの上に重ならずに並ぶ。一覧は、帯の分だけ下がった欄の上に出る
    await expect(page.locator('#notice-bar')).toBeVisible();
    const stacked = ['[data-banner="terms"]', '#notice-bar', '.titlebar', '.main-layout'];
    const boxes = await Promise.all(stacked.map(async (part) => (await page.locator(part).boundingBox())!));
    expect(boxes[0]!.y).toBe(0);
    for (const [i, box] of boxes.slice(1).entries()) expect(box.y).toBeCloseTo(boxes[i]!.y + boxes[i]!.height, 0);
    await page.locator('#quick-open-btn').click();
    const list = (await quick(page).boundingBox())!;
    expect(list.y - boxes[2]!.y).toBeCloseTo(6, 0);
    await page.keyboard.press('Escape');
    const both = await read();
    const editor = both[0]!;
    await openAuthorFolder(page, 'titlebar', TWO_PROBLEMS);
    const author = await read();
    await new VerifyWebApp(page).open('fast');
    const verify = await read();

    expect(editor.bar.box).toEqual([0, 0, width, 35]);
    expect(editor.toggles).toHaveLength(3);
    expect(both[1]!.bar.style['background-color']).not.toBe(editor.bar.style['background-color']);
    expect(verify).toEqual(both);
    expect(author).toEqual(both.map((bar) => ({ ...bar, toggles: bar.toggles.slice(0, 2) })));

    expect(editor.scrolls).toBe(false);
    const [searchLeft, , searchRight] = editor.search.box as [number, number, number, number];
    const leftmost = editor.toggles.at(-1)!.box[0]!;
    expect(searchRight).toBeLessThan(leftmost);
    // 欄は画面の中央にあり、案内の文字が読める幅が残る
    expect(Math.abs(searchLeft + searchRight - width)).toBeLessThanOrEqual(2);
    expect(searchRight - searchLeft).toBeGreaterThan(140);
  });
}

test('editor: Ctrl+P and the field open a file by its name, also a closed one, and the typed name is not recorded', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int first;\n');
  await app.addTab();
  const second = await activeTabId(app);
  await app.renameTab(second, 'answer');
  await app.typeCode('int second;\n');
  await app.addTab();
  await app.closeTab(second);
  await expect(page.locator(`.editor-tab[data-tab-id="${second}"]`)).toHaveCount(0);
  await app.focusEditor();
  await app.waitForSynced();

  expect(await pressCtrlP(page)).toBe(true);
  await expect(quick(page).locator('input')).toBeFocused();
  expect(await quickPaths(page)).toHaveLength(3);
  expect(await scanA11y(page)).toEqual([]);
  // コードの欄で押した Ctrl+P のキーは、ほかのショートカットと同じく記録に入る。一覧で打った分は入らない
  await app.waitForSynced();
  const before = await app.eventCount();
  await page.keyboard.type('answ');
  await expect(quick(page)).toHaveAttribute('data-count', '1');
  await app.waitForSynced();
  expect(await app.eventCount()).toBe(before);
  await page.keyboard.press('Escape');
  await expect(quick(page)).toBeHidden();
  expect(await app.editorValue()).toBe('');

  await page.locator('#quick-open-btn').click();
  await page.keyboard.type('answ');
  await page.keyboard.press('Enter');
  await expect(quick(page)).toBeHidden();
  await expect.poll(() => activeTabId(app)).toBe(second);
  expect(await app.editorValue()).toContain('int second;');
  // 開いたファイルに、そのまま続けて打てる
  await page.keyboard.type('x');
  await expect.poll(() => app.editorValue()).toContain('x');

  // 開いてすぐ Enter で、1 つ前に開いていたファイルに戻る
  await page.keyboard.press('Control+p');
  await page.keyboard.press('Enter');
  await expect.poll(() => activeTabId(app)).not.toBe(second);

  const result = runVerifyCliWithResult(await app.exportAllTabs(), ['--mode', 'fast']);
  expect(allPassed(result.results), result.stdout + result.stderr).toBe(true);
});

test('editor: Ctrl+P shows no list behind a dialog or the start screen of an exam, and no print dialog either', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await page.locator('#settings-btn').click();
  await page.locator('#reset-btn').click();
  await expect(page.locator('#reset-dialog')).toBeVisible();
  expect(await pressCtrlP(page)).toBe(true);
  await expect(quick(page)).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.locator('#reset-dialog')).toBeHidden();
  expect(await pressCtrlP(page)).toBe(true);
  await expect(quick(page)).toBeVisible();

  await app.openExamEntry();
  await pressCtrlP(page);
  await expect(quick(page).and(page.locator(':visible'))).toHaveCount(0);
});

test('verify: Ctrl+P and the field open a file of a submission by its name or its folder', async ({ page }) => {
  const zips = await writeSubmissionZips(test.info().outputPath('zips'), {
    alice: { max: 'practice' },
    bob: { max: 'practice' },
  });
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await page.locator('#quick-open-btn').click();
  await expect(quick(page)).toHaveAttribute('data-count', '0');
  await page.keyboard.press('Escape');

  await web.load(zips);
  expect(await pressCtrlP(page)).toBe(true);
  expect(await scanA11y(page)).toEqual([]);
  const paths = await quickPaths(page);
  const target = paths.find((path) => path?.startsWith('bob'));
  expect(target).toBeTruthy();
  await page.keyboard.type('bob');
  await page.keyboard.press('Enter');
  await expect(quick(page)).toBeHidden();
  await expect(page.locator('.file-item.active')).toHaveAttribute('data-filename', target!.split('/').at(-1)!);
  await expect(page.locator('#content-area')).toBeFocused();
});
