import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { EditorApp, readProofEvents } from './helpers/app.js';
import { writeFrozenProof } from './helpers/frozenProofs.js';
import { VerifyWebApp, proofNames, type ChartCanvasSize, type VerifyFolderFile } from './helpers/verifyWeb.js';

/**
 * 検証 Web の結果パネルのチャート (統合グラフ / タイムライン / マウス軌跡) を、表示したときに表示中の答案で
 * 描くこと (#1073 / #1077)。
 *
 * 非選択のパネルは `display: none` なので、そこで canvas を初期化すると描画バッファが 0×0 になる (#1073)。
 * 非表示のパネルは描かずに、タブを初めて表示した時点 (寸法が決まった後) に表示中の答案で描く (#1077)。
 * 描いたかどうかは `.chart-panel[data-drawn-events]` (そのパネルを描いた答案のイベント数。まだ描いていなければ
 * 属性なし) で、描画バッファは canvas の `width` / `height` と CSS 寸法で見る (verify の docs/state-contract.md)。
 * 読めるイベントの無い答案では、チャートの区画ごと隠して前の答案のグラフ・統計・シークバーを残さない (#1098)。
 * 画素は比べない。検証は fast (不変条件 4)。
 *
 * 凍結 proof で見る: タイムラインを初めて選ぶと描画バッファが CSS 寸法 × 画素比になり正 (以前は非表示の 0×0 のまま)。
 * タイムラインを選んだまま答案を切り替えると、表示中のパネルだけが新しい答案で描かれ、非表示の統合グラフ・マウス軌跡は
 * 表示するまで描かれず、シークバーと共通統計 (`#chart-stats`) はすぐ出る。統合グラフの表示設定を描く前に変えても
 * 表示時に描け、シークが動く。ほかに、editor でマウスを動かした記録でマウス軌跡の初回選択を見る 1 本と、フォルダ監視の
 * 上書き (同じタブへの取り込み直し。#695) で選択中のグラフが描き直される 1 本。読めるイベントの無い答案 (凍結 proof の
 * 1 件の `sequence` を文字列にしたもの) を開くと、共通統計の属性・シークバーの範囲・`data-drawn-events` が前の答案のまま
 * 残らず、区画が `#chart-section[data-state="no-readable-events"]` で隠れ、読める答案に戻すと区画が出て選択中の
 * タイムラインがその答案で描かれる (#1098)。
 */

test.use({ viewport: { width: 1280, height: 800 } });

/** ページの未処理例外を集める (描画を後回しにした経路で例外が出ていないことを最後に見る)。 */
function collectPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

/** 描画バッファが CSS 寸法 × 画素比に合い (小数の切り捨ての 1 画素は許す)、幅・高さとも正であること。 */
function expectBufferMatchesCss(size: ChartCanvasSize, what: string): void {
  const ctx = `${what}: ${JSON.stringify(size)}`;
  expect(size.width, ctx).toBeGreaterThan(0);
  expect(size.height, ctx).toBeGreaterThan(0);
  expect(Math.abs(size.width - size.clientWidth * size.dpr), ctx).toBeLessThanOrEqual(Math.ceil(size.dpr));
  expect(Math.abs(size.height - size.clientHeight * size.dpr), ctx).toBeLessThanOrEqual(Math.ceil(size.dpr));
}

/** 凍結 proof のイベント数 (= 描いたパネルの `data-drawn-events`・シークバーの max)。 */
function eventCountOf(proofPath: string): number {
  return (JSON.parse(readFileSync(proofPath, 'utf-8')) as { proof: { events: unknown[] } }).proof.events.length;
}

// #1073: 結果を表示した直後のタイムラインは非表示で、そこで描いた canvas の描画バッファが 0×0 のまま残り、
// タイムラインを選んでも線が出なかった。
test('#1073: タイムラインを初めて選ぶと、描画バッファが CSS 寸法 × 画素比で描かれる', async ({ page }) => {
  const errors = collectPageErrors(page);
  const proof = writeFrozenProof('casual', test.info().outputPath('frozen'), 'demo_proof.json');
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([proof]);
  await web.readVerdict('demo_proof.json');
  expect(await web.activeChartTab(), '初期は帯の図').toBe('lanes');

  await web.clickChartTab('timeline');
  await expect.poll(() => web.activeChartPanel()).toBe('timeline');

  expectBufferMatchesCss(await web.chartCanvasSize('timeline'), 'timeline');
  expect(await web.chartDrawnEvents('timeline')).toBe(eventCountOf(proof));
  expect(errors).toEqual([]);
});

// #1073 / #1077: タイムラインを選んだまま答案を切り替えると、選択中のタイムラインはすぐ新しい答案で描かれ、
// 非表示の統合グラフ・マウス軌跡は表示するまで描かない。シークバーと共通統計は選択中のパネルに関わらずすぐ出る。
test('#1077: タイムラインを選んだまま答案を切り替えると、表示中のパネルだけ新しい答案で描き、隠れたパネルは表示したときに描く', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  const outDir = test.info().outputPath('frozen');
  const casual = writeFrozenProof('casual', outDir, 'casual_proof.json');
  const exam = writeFrozenProof('exam', outDir, 'exam_proof.json');
  const examEvents = eventCountOf(exam);
  expect(examEvents, '2 つの答案はイベント数で見分けられる').not.toBe(eventCountOf(casual));

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([casual, exam]);
  await web.readVerdict('casual_proof.json');
  await web.clickChartTab('timeline');
  await expect.poll(() => web.chartDrawnEvents('timeline')).toBe(eventCountOf(casual));

  await web.readVerdict('exam_proof.json');

  expect(await web.activeChartTab(), '答案を切り替えてもチャートタブの選択は残る').toBe('timeline');
  expect(await web.chartDrawnEvents('timeline'), '表示中のパネルは新しい答案で描く').toBe(examEvents);
  expectBufferMatchesCss(await web.chartCanvasSize('timeline'), 'timeline');
  expect(await web.chartDrawnEvents('integrated'), '非表示の統合グラフは表示するまで描かない').toBeNull();
  expect(await web.chartDrawnEvents('mouse'), '非表示のマウス軌跡は表示するまで描かない').toBeNull();
  expect(await web.seekbarRange(), 'シークバーは新しい答案の末尾にある').toEqual({
    max: examEvents,
    value: examEvents,
  });
  expect(await web.chartStats(), '共通統計はすぐ出る').toEqual({ keydown: 0, mouse: 0 });

  // 統合グラフの表示設定 (イベントの絞り込み) を、統合グラフが描かれていない間に変える。
  await page.locator('#chart-event-selector-btn').click();
  await page.locator('#chart-event-selector-dropdown .event-category-checkbox').first().click();
  await page.locator('#chart-event-selector-btn').click();

  await web.clickChartTab('integrated');
  await expect.poll(() => web.chartDrawnEvents('integrated')).toBe(examEvents);
  expectBufferMatchesCss(await web.chartCanvasSize('integrated'), 'integrated');

  // シーク (先頭へ) は描き直した統合グラフと並んで動く。
  await page.locator('#seekbar-start').click();
  expect(await web.seekbarRange()).toEqual({ max: examEvents, value: 0 });
  expect(await web.chartDrawnEvents('timeline'), '描いたパネルは同じ答案の間は描いたまま').toBe(examEvents);
  expect(errors).toEqual([]);
});

// #1073: マウス軌跡も同じ初期化を通る。位置データのある記録 (editor でマウスを動かして export) で、
// マウス軌跡を初めて選んだときに描画バッファが CSS 寸法 × 画素比になる。
test('#1073: マウス軌跡を初めて選ぶと、位置データのある記録の軌跡が CSS 寸法 × 画素比で描かれる', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  const box = await page.locator('#editor').boundingBox();
  if (!box) throw new Error('#editor has no bounding box');
  // MouseTracker は 100 ms 間隔に間引くので、間を空けて動かす。
  for (let i = 0; i < 5; i++) {
    await page.mouse.move(box.x + 40 + i * 30, box.y + 40 + i * 20);
    await page.waitForTimeout(150);
  }
  await app.typeCode('int x;\n');
  const zipPath = await app.exportAllTabs();
  const events = await readProofEvents(zipPath);
  const mouseEvents = events.filter((e) => e.type === 'mousePositionChange').length;
  const keyDowns = events.filter((e) => e.type === 'keyDown').length;
  expect(mouseEvents, '記録にマウスの位置データがある').toBeGreaterThan(0);

  const errors = collectPageErrors(page);
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([zipPath]);
  const [proofName] = await proofNames(zipPath);
  await web.readVerdict(proofName!);

  expect(await web.chartStats(), '共通統計はマウス軌跡を描く前から出る').toEqual({
    keydown: keyDowns,
    mouse: mouseEvents,
  });
  expect(await web.chartDrawnEvents('mouse')).toBeNull();

  await web.clickChartTab('mouse');
  await expect.poll(() => web.activeChartPanel()).toBe('mouse');

  expectBufferMatchesCss(await web.chartCanvasSize('mouse'), 'mouse');
  expect(await web.chartDrawnEvents('mouse')).toBe(events.length);
  await expect(page.locator('#mouse-none')).toBeHidden();
  expect(errors).toEqual([]);
});

// #1077: 同じタブへの再取り込み (フォルダ監視の外部更新 = #695) でも、選択中のパネルは新しい内容で描き直し、
// 非表示のパネルは表示するまで描かない。
test('#1077: 監視中のフォルダで表示中の proof を上書きすると、選択中のグラフが新しい内容で描き直される', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  const outDir = test.info().outputPath('frozen');
  const name = 'submission_proof.json';
  const before = writeFrozenProof('casual', `${outDir}/before`, name);
  const after = writeFrozenProof('exam', `${outDir}/after`, name);
  const folder = 'watched-charts';

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.openFolder(folder, [before]);
  await web.waitSettled(1);
  await web.readVerdict(name);
  await web.clickChartTab('timeline');
  await expect.poll(() => web.chartDrawnEvents('timeline')).toBe(eventCountOf(before));

  // 監視の基準を取る前の書き込みは拾われないので、拾われるまで書き直す (verify-web-folder-update.spec.ts と同じ)。
  const file: VerifyFolderFile = { path: name, from: after };
  await expect(async () => {
    await web.overwriteFolderFile(folder, file);
    await expect.poll(() => web.chartDrawnEvents('timeline'), { timeout: 10_000 }).toBe(eventCountOf(after));
  }).toPass({ timeout: 60_000 });

  expect(await web.displayedFilename()).toBe(name);
  expectBufferMatchesCss(await web.chartCanvasSize('timeline'), 'timeline');
  expect(await web.chartDrawnEvents('integrated'), '非表示の統合グラフは表示するまで描かない').toBeNull();
  expect(await web.seekbarRange()).toEqual({ max: eventCountOf(after), value: eventCountOf(after) });
  expect(errors).toEqual([]);
});

// #1098: イベント列を読めない答案 (verifyEventArrayStructure が invalid を返す proof) を開いても、グラフ・共通統計・
// シークバーが前の答案のまま残っていた。区画ごと隠して前の答案の値を捨て、読める答案に戻すとその答案で描き直す。
// 選択中のパネルはタイムラインにする (統合グラフと違い寸法の変化を追わないので、区画を出す前に描くと 0×0 のまま残る)。
test('#1098: イベント列を読めない答案を開くと前の答案のグラフ・統計・シークバーを残さず、読める答案に戻すとその答案で描く', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  const outDir = test.info().outputPath('frozen');
  const casual = writeFrozenProof('casual', outDir, 'casual_proof.json');
  // 1 件の sequence を文字列にする (Issue の例。読める events は 0 件になる)
  const broken = writeFrozenProof('casual', outDir, 'broken_proof.json', (proof) => {
    proof.proof.events[1]!.sequence = '1';
  });
  const casualEvents = eventCountOf(casual);

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([casual, broken]);
  await web.readVerdict('casual_proof.json');
  await web.clickChartTab('timeline');
  await expect.poll(() => web.chartDrawnEvents('timeline')).toBe(casualEvents);
  const casualStats = await web.chartStats();
  expect(casualStats, '読める答案では共通統計が出る').not.toBeNull();
  expect(await web.chartSectionState()).toBeNull();

  const verdict = await web.readVerdict('broken_proof.json');
  expect(verdict.integrity, '構造の壊れた proof は検査していない (#995)').toBe('not-evaluated');
  expect(await web.chartStats(), '共通統計は前の答案の値を残さない').toBeNull();
  expect(await web.seekbarRange(), 'シークバーは前の答案の範囲・位置を残さない').toEqual({ max: 0, value: 0 });
  for (const name of ['lanes', 'integrated', 'timeline', 'mouse'] as const) {
    expect(await web.chartDrawnEvents(name), `${name} は前の答案で描いたままにしない`).toBeNull();
  }
  expect(await web.chartSectionState()).toBe('no-readable-events');
  await expect(page.locator('#chart-section')).toBeHidden();

  await web.readVerdict('casual_proof.json');
  expect(await web.chartSectionState()).toBeNull();
  await expect(page.locator('#chart-section')).toBeVisible();
  expect(await web.activeChartTab(), '区画を隠してもチャートタブの選択は残る').toBe('timeline');
  expect(await web.chartDrawnEvents('timeline'), '選択中のパネルは戻した答案で描く').toBe(casualEvents);
  expectBufferMatchesCss(await web.chartCanvasSize('timeline'), 'timeline');
  expect(await web.chartDrawnEvents('integrated'), '非表示のパネルは表示するまで描かない').toBeNull();
  expect(await web.chartStats()).toEqual(casualStats);
  expect(await web.seekbarRange()).toEqual({ max: casualEvents, value: casualEvents });
  await expect(page.locator('#chart-seekbar')).toBeVisible();
  expect(errors).toEqual([]);
});
