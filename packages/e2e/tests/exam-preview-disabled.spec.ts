import { test, expect, type Page } from '@playwright/test';
import { EditorApp } from './helpers/app.js';
import { loadExamFixture } from './helpers/examFixture.js';

/**
 * 試験では HTML プレビューを無効にする (#723)。srcdoc に meta CSP を入れても Chromium は WebRTC (STUN の UDP) を
 * 止めないので、外部への通信を確実に止める手段として、試験ではプレビューに何も描かない。
 *
 * - html を許可言語に含む試験パッケージ (fixture の html.tcexam。`c,html`) で、タブを html にしてプレビューを開いても
 *   `#browser-preview[data-preview-state="disabled"]` で、`#preview-iframe` に srcdoc 属性が無い
 * - プレビューに書いた外部 URL への img / fetch の要求が一度も出ない
 *
 * 正の対照: casual で同じ HTML を書くとプレビューは `rendered` になり、同じ外部 URL への要求が出る
 * (dev サーバには CSP が無いので、プレビューが描かれれば要求はブラウザから出る。出ないなら上の負の対照は無意味)。
 */

const fixture = loadExamFixture();

/** プレビューの HTML が要求する外部 URL。page.route で捕まえて数え、実際のネットワークには出さない。 */
const EXTERNAL_ORIGIN = 'http://tc-e2e-external.invalid';
const PREVIEW_HTML = [
  '<p id="t">ok</p>',
  `<img src="${EXTERNAL_ORIGIN}/beacon.png">`,
  `<script>fetch("${EXTERNAL_ORIGIN}/fetch").catch(function () {});</script>`,
].join('\n');

/** 外部 URL への要求を捕まえて数える (要求の URL を返す配列)。 */
async function captureExternalRequests(page: Page): Promise<string[]> {
  const seen: string[] = [];
  await page.route(`${EXTERNAL_ORIGIN}/**`, async (route) => {
    seen.push(route.request().url());
    await route.fulfill({ status: 204, body: '' });
  });
  return seen;
}

test('exam: html を許可した試験でも HTML プレビューは無効で、srcdoc を入れず外部への要求も出さない', async ({
  page,
}) => {
  if (!fixture) {
    if (process.env.CI)
      throw new Error('exam fixture is missing: `npm run setup -w @typedcode/e2e` did not generate it');
    test.skip(true, 'exam fixture 未生成 (npm run setup -w @typedcode/e2e で作る)');
    return;
  }
  const seen = await captureExternalRequests(page);

  const app = new EditorApp(page);
  await app.openModeFresh('exam', { screenShare: 'share', waitReady: false });
  await expect.poll(() => app.appState()).toBe('gate');
  await app.unlockExam(fixture.htmlPackagePath, fixture.code);

  const selector = page.locator('#language-selector');
  // html は許可言語なので選べる (無効にしているのはプレビューだけ)
  await expect(selector.locator('option[value="html"]')).toBeEnabled();
  await selector.selectOption('html');
  await expect.poll(async () => (await app.snapshot()).tabs.map((t) => t.language)).toEqual(['html']);
  await app.injectCodeBlock(PREVIEW_HTML);

  await page.locator('#toggle-preview-btn').click();
  await expect(page.locator('#browser-preview')).toHaveClass(/visible/);
  await expect(page.locator('#browser-preview')).toHaveAttribute('data-preview-state', 'disabled');
  await expect(page.locator('#preview-iframe')).not.toHaveAttribute('srcdoc', /.*/);

  // 更新ボタンでも描かない
  await page.locator('#refresh-preview-btn').click();
  await expect(page.locator('#browser-preview')).toHaveAttribute('data-preview-state', 'disabled');
  await expect(page.locator('#preview-iframe')).not.toHaveAttribute('srcdoc', /.*/);

  // 正の対照 (下の casual) では描いた直後に要求が出る。描かれていれば届く時間を置いてから、一度も出ていないことを見る
  await page.waitForTimeout(1_000);
  expect(seen).toEqual([]);
});

test('casual: 同じ HTML はプレビューに描かれ、外部 URL への要求が出る (#723 の負の対照の正の対照)', async ({
  page,
}) => {
  const seen = await captureExternalRequests(page);

  const app = new EditorApp(page);
  await app.openCasualFresh();
  await page.locator('#language-selector').selectOption('html');
  await app.injectCodeBlock(PREVIEW_HTML);

  await page.locator('#toggle-preview-btn').click();
  await expect(page.locator('#browser-preview')).toHaveAttribute('data-preview-state', 'rendered');
  await expect(page.frameLocator('#preview-iframe').locator('#t')).toHaveText('ok');
  await expect.poll(() => seen.map((url) => new URL(url).pathname).sort()).toEqual(['/beacon.png', '/fetch']);
});
