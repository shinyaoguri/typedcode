import { writeFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { moveSecondEditOutOfBounds, writeFrozenProof, writeRetiredProof } from './helpers/frozenProofs.js';
import { writeScreenshotSubmission } from './helpers/screenshotSubmission.js';
import { VerifyWebApp, type PanelViewName } from './helpers/verifyWeb.js';

/**
 * 検証 1 件の画面の枠 (#1442): 中央のコード・下のパネル・左のタイムライン・右のサイドバー。
 *
 * 見るのは枠の働きだけ: 1280×800 でコードと再生の操作が両方見えること、タイムラインと帯の図と画像の一覧から再生の位置が
 * 移ること、パネルと右のサイドバーをキーボードで開閉できて再読み込みの後も同じ状態であること、答案を切り替えたときに前の
 * 答案のものが残らないこと、対応していない版の答案を確かめたように見せないこと。中身の値はそれぞれの verify-web-* の spec が、明暗のコントラストと名前は a11y-axe.spec.ts が見る。
 */

const SIZE = { width: 1280, height: 800 };
test.use({ viewport: SIZE });

/** 要素の全体が画面に入っていて、別の要素に覆われていない (スクロールしなくても押せる) */
async function expectReachableWithoutScrolling(target: Locator, name: string): Promise<void> {
  const reached = await target.evaluate((el) => {
    const { left, right, top, bottom, width, height } = el.getBoundingClientRect();
    const inside = left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight && width > 0 && height > 0;
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    return { inside, hit: hit !== null && (el === hit || el.contains(hit)) };
  });
  expect.soft(reached, `${name}: スクロールせずに押せる`).toEqual({ inside: true, hit: true });
}

/** コードの欄のうち、画面に見えている高さに入る行の数 */
function visibleCodeLines(page: Page): Promise<number> {
  return page.locator('#code-preview').evaluate((el) => {
    let { top, bottom } = el.getBoundingClientRect();
    for (let box = el.parentElement; box; box = box.parentElement) {
      const rect = box.getBoundingClientRect();
      top = Math.max(top, rect.top);
      bottom = Math.min(bottom, rect.bottom);
    }
    return Math.floor((Math.min(bottom, innerHeight) - Math.max(top, 0)) / parseFloat(getComputedStyle(el).lineHeight));
  });
}

test('1280×800 で結果を開くと、再生の操作とコードが、スクロールせずに両方見える (#1442)', async ({ page }) => {
  const web = new VerifyWebApp(page);
  await web.open('fast');
  // 指摘の一覧が長い提出物でも、再生の操作が下へ押し出されない
  await web.load([
    await writeScreenshotSubmission('alice', 4),
    writeFrozenProof('exam', test.info().outputPath('exam'), 'exam_proof.json'),
  ]);
  for (const filename of ['alice_proof.json', 'exam_proof.json']) {
    await web.readVerdict(filename);
    for (const id of ['seekbar-play', 'seekbar-prev', 'seekbar-next', 'seekbar-slider']) {
      await expectReachableWithoutScrolling(page.locator(`#${id}`), `${filename} の #${id}`);
    }
    expect.soft(await visibleCodeLines(page), `${filename} のコードの行`).toBeGreaterThanOrEqual(8);
  }
});

/** 検証 Web を fast で開き、`paths` を入れて `filename` の結果を出す */
async function showResult(page: Page, paths: string[], filename: string): Promise<VerifyWebApp> {
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load(paths);
  await web.readVerdict(filename);
  return web;
}

test('タイムラインの節目を選ぶと、コードと再生の位置がその時点へ移る (#1442)', async ({ page }) => {
  const web = await showResult(
    page,
    [writeFrozenProof('casual', test.info().outputPath('v2'), 'v2_proof.json')],
    'v2_proof.json'
  );
  const submitted = await web.previewContent();
  const items = page.locator('#timeline .timeline-item');
  expect(await items.count()).toBeGreaterThan(0);

  const contents: string[] = [];
  for (const item of await items.all()) {
    const applied = Number(await item.getAttribute('data-event-index')) + 1;
    await page.locator('#seekbar-end').click();
    await item.click();
    expect((await web.seekbarRange()).value).toBe(applied);
    await expect(page.locator('#process-lanes')).toHaveAttribute('data-position', String(applied));
    const shown = await web.previewContent();
    contents.push(shown);

    // 同じ位置へスライダーで移したときと同じコード
    await page.locator('#seekbar-start').click();
    await page.locator('#seekbar-slider').fill(String(applied));
    expect(await web.previewContent()).toBe(shown);
  }
  expect(
    contents.some((content) => content !== submitted),
    '最後のコードのままではない'
  ).toBe(true);
});

test('帯の図を押すと、再生の位置がその時刻へ移り、位置の線がそこへ来る (#1442)', async ({ page }) => {
  const web = await showResult(
    page,
    [writeFrozenProof('casual', test.info().outputPath('frozen'), 'demo_proof.json')],
    'demo_proof.json'
  );
  const track = (await page.locator('.lanes-row[data-lane="text"] .lanes-track').boundingBox())!;
  const end = (await web.seekbarRange()).max;
  const playhead = async () => (await page.locator('.lanes-playhead').boundingBox())!.x;
  expect(Math.abs((await playhead()) - (track.x + track.width))).toBeLessThanOrEqual(2);

  await page.mouse.click(track.x + track.width / 2, track.y + track.height / 2);

  const { value } = await web.seekbarRange();
  expect(value).toBeGreaterThan(0);
  expect(value).toBeLessThan(end);
  await expect(page.locator('#process-lanes')).toHaveAttribute('data-position', String(value));
  expect(await playhead()).toBeLessThan(track.x + track.width - 2);
});

test('パネルと右のサイドバーをキーボードで開閉でき、フォーカスが迷子にならず、再読み込みの後も同じ状態になる (#1442)', async ({
  page,
}) => {
  const proof = writeFrozenProof('casual', test.info().outputPath('v2'), 'v2_proof.json');
  await showResult(page, [proof], 'v2_proof.json');
  const panel = page.locator('#result-panel');
  const side = page.locator('#result-side');
  await expect(panel).toBeVisible();
  await expect(side).toBeVisible();

  // パネルの中 (再生のスライダー) から閉じると、開閉のボタンへ戻る
  await page.locator('#seekbar-slider').focus();
  await page.keyboard.press('ControlOrMeta+j');
  await expect(panel).toBeHidden();
  await expect(panel).toHaveAttribute('data-open', 'false');
  await expect(page.locator('#result-panel-toggle')).toBeFocused();
  // ボタンはそのまま Enter でも開ける
  await page.keyboard.press('Enter');
  await expect(panel).toBeVisible();
  await page.keyboard.press('ControlOrMeta+j');
  await expect(panel).toBeHidden();

  await page.locator('#show-evidence-btn').focus();
  await page.keyboard.press('ControlOrMeta+Alt+b');
  await expect(side).toBeHidden();
  await expect(page.locator('#result-side-toggle')).toBeFocused();

  page.once('dialog', (dialog) => void dialog.accept());
  await page.reload();
  const web = new VerifyWebApp(page);
  await web.load([proof]);
  await web.readVerdict('v2_proof.json');
  await expect(page.locator('#code-preview')).toBeVisible();
  await expect(panel).toBeHidden();
  await expect(side).toBeHidden();

  await page.keyboard.press('ControlOrMeta+Alt+b');
  await page.keyboard.press('ControlOrMeta+j');
  await expect(side).toBeVisible();
  await expect(panel).toBeVisible();
  // 閉じたまま開いた答案の図も、開いたときに描く
  await expect(page.locator('#panel-lanes')).toHaveAttribute('data-drawn-events', /^[1-9]/);
});

test('パネルのタブを矢印キーで移れ、「根拠を見る」は閉じたパネルも開いて根拠のタブへフォーカスを移す (#1442)', async ({
  page,
}) => {
  await showResult(page, [writeFrozenProof('casual', test.info().outputPath('v2'), 'v2_proof.json')], 'v2_proof.json');
  const shown = async (view: PanelViewName) => {
    await expect(page.locator('#result-panel')).toHaveAttribute('data-view', view);
    await expect(page.locator('.panel-view:visible')).toHaveCount(1);
    await expect(page.locator(`#panel-view-${view}`)).toBeVisible();
    await expect(page.locator(`#panel-tab-${view}`)).toBeFocused();
  };

  await page.locator('#panel-tab-process').focus();
  for (const [key, view] of [
    ['ArrowRight', 'operations'],
    ['ArrowRight', 'evidence'],
    ['ArrowRight', 'screens'],
    ['ArrowRight', 'process'],
    ['ArrowLeft', 'screens'],
  ] as const) {
    await page.keyboard.press(key);
    await shown(view);
  }

  await page.locator('#result-panel-toggle').click();
  await expect(page.locator('#result-panel')).toBeHidden();
  await page.locator('#show-evidence-btn').click();
  await shown('evidence');
  await expect(page.locator('#card-chain')).toBeVisible();
});

test('「画面の記録」の画像を選ぶと拡大表示が開き、閉じると再生の位置はその画像の時刻にある (#1442)', async ({
  page,
}) => {
  const web = await showResult(page, [await writeScreenshotSubmission('alice', 4)], 'alice_proof.json');
  await web.openPanelView('screens');
  const records = page.locator('.screen-record');
  await expect(page.locator('#screen-records-count')).toHaveText(String(await records.count()));
  const end = (await web.seekbarRange()).value;

  await records.first().click();
  await expect(page.locator('.lightbox-overlay:not(.hidden) .lightbox-image')).toBeVisible();
  // 拡大表示の後ろの枠は、鍵で動かない
  await page.keyboard.press('ControlOrMeta+j');
  await page.keyboard.press('Escape');
  await expect(page.locator('.lightbox-overlay')).toBeHidden();

  await expect(page.locator('#result-panel')).toBeVisible();
  await expect(records.first()).toBeFocused();
  expect((await web.seekbarRange()).value).toBeLessThan(end);
});

test('結果の無い画面では枠を出さず、別の答案へ移ると前の答案の節目・画像を残さない (#1442)', async ({ page }) => {
  const source = test.info().outputPath('notes.py');
  writeFileSync(source, 'x = 1\n');
  const web = await showResult(
    page,
    [
      source,
      await writeScreenshotSubmission('alice', 4),
      writeFrozenProof('exam', test.info().outputPath('exam'), 'exam_proof.json'),
      writeFrozenProof('casual', test.info().outputPath('frozen'), 'broken_proof.json', (proof) => {
        proof.proof.events[1]!.sequence = '1';
      }),
    ],
    'alice_proof.json'
  );
  const timeline = page.locator('#timeline');
  const moments = () =>
    timeline.locator('.timeline-item').evaluateAll((els) => els.map((el) => el.getAttribute('title')));
  await web.openPanelView('screens');
  await expect(page.locator('.screen-record').first()).toBeVisible();
  await expect(page.locator('#result-breadcrumbs')).toContainText('alice');
  const before = await moments();
  expect(before.length).toBeGreaterThan(0);

  await web.readVerdict('exam_proof.json');
  await expect(page.locator('.screen-record')).toHaveCount(0);
  await expect(page.locator('#screen-records')).not.toBeEmpty();
  expect(await moments()).not.toEqual(before);
  await expect(page.locator('#result-breadcrumbs')).not.toContainText('alice');

  // イベントを読めない答案には、節目も図も無い
  await web.readVerdict('broken_proof.json');
  await expect(timeline).toBeHidden();
  await web.openPanelView('process');
  await expect(page.locator('#process-unreadable')).toBeVisible();

  // proof でないファイルは、本文だけを出す
  await web.readVerdict('alice_proof.json');
  await expect(timeline).toBeVisible();
  await web.selectFile('notes.py');
  await expect(timeline).toBeHidden();
  await expect(page.locator('#result-panel')).toBeHidden();
  await expect(page.locator('#result-side')).toBeHidden();
  await expect(page.locator('#result-panel-toggle')).toBeDisabled();
  await expect(page.locator('#result-side-toggle')).toBeDisabled();
});

test('対応していない版の答案では、画像・節目・書き方の数を、確かめたものに見せない (#1442)', async ({ page }) => {
  const web = await showResult(
    page,
    [
      await writeScreenshotSubmission('retired', 4, { writeProof: writeRetiredProof }),
      await writeScreenshotSubmission('alice', 4),
    ],
    'retired_proof.json'
  );
  const notes = page.locator(':is(#timeline, #result-side-writing) .unchecked-note:visible');
  const recordStates = () =>
    page
      .locator('.screen-record')
      .evaluateAll((els) => [...new Set(els.map((el) => (el as HTMLElement).dataset.state))]);
  const imageRow = page.locator('#screenshot-verification > span');

  await expect(page.locator('#seekbar-replay-state')).toHaveAttribute('data-state', 'unsupported');
  await expect(page.locator('#seekbar-replay-state')).toBeVisible();
  await expect(notes).toHaveCount(2);
  await web.openPanelView('screens');
  expect(await recordStates()).toEqual(['unverified']);
  await expect(imageRow).toHaveClass('muted');
  await page.locator('.screen-record').first().click();
  await expect(page.locator('#lb-verified')).toHaveClass(/\bunverified\b/);
  await page.keyboard.press('Escape');

  // 検査した答案へ移ると、注記は消え、照合の結果が出る
  await web.readVerdict('alice_proof.json');
  await expect(notes).toHaveCount(0);
  expect(await recordStates()).toEqual(['verified']);
  await expect(imageRow).toHaveClass('success');
});

test('再生の状態の知らせが出ていても、帯の図は目盛りまで収まり、マウスの記録が無い答案はそう書く (#1442)', async ({
  page,
}) => {
  const proof = writeFrozenProof(
    'casual',
    test.info().outputPath('frozen'),
    'range_proof.json',
    moveSecondEditOutOfBounds
  );
  const web = await showResult(page, [proof], 'range_proof.json');
  await expect(page.locator('#seekbar-replay-state')).toBeVisible();
  const chart = page.locator('#chart-content');
  expect(await chart.evaluate((el) => el.scrollHeight - el.clientHeight), '図の下に隠れた高さ').toBe(0);
  const ticks = (await page.locator('.lanes-row[data-lane="axis"]').boundingBox())!;
  const box = (await chart.boundingBox())!;
  expect(ticks.y + ticks.height).toBeLessThanOrEqual(box.y + box.height);

  await web.clickChartTab('mouse');
  await expect(page.locator('#mouse-none')).toBeVisible();
  await expect(page.locator('#mouse-trajectory-chart')).toBeHidden();
});
