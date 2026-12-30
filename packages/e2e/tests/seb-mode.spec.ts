import { devices, expect, test, type Locator, type Page } from '@playwright/test';
import { scanContrast } from './helpers/a11y.js';
import { type EditorApp, readProofEvents } from './helpers/app.js';
import { EXAM_STRICT_FLAGS } from './helpers/examFixture.js';
import { sealExam, START_TOKEN } from './helpers/sealedExam.js';
import { expectOnBar, notice } from './helpers/noticeBar.js';
import { chooseSebExamFile, SEB_TOKENS } from './helpers/seb.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * Safe Exam Browser (SEB) を指定した試験の editor の振る舞い (#1054 / ADR-0064 の Decision 4・5)。
 *
 * - SEB の中 (UA の `SEB/<版>` と `window.SafeExamBrowser` の両方): 撮影・画面共有・フルスクリーンを求めず、記録もしない。
 *   フォーカスと可視性の記録は残る。別のページへ移る導線 (検証アプリ・GitHub・問題文のリンク) を出さない。
 *   上端の線と下のバーは、試験の赤ではなく SEB のロゴの色になる (#1625)
 * - SEB の外: 締め出さず、常時の警告を出す。能力は SEB の指定が無いときと同じで、`sebAbsent` を記録し、verify-cli の
 *   `--require-seb` が `seb-opened-outside` で落とす
 *
 * SEB の中で受けた記録 (`sebAttestation`) が付くことは seb-attestation.spec.ts が見る。
 * 作問画面はまだ SEB を指定したパッケージを書き出せないので、使い捨ての出題者鍵でその場で封印する (helpers/sealedExam.ts)。
 * SEB の中は Chromium に SEB の UA のトークンと JS API を足して再現する (判定はエンジンを見ない)。
 */

const EXAM_ID = 'seb-1054';
/** 問題文の中の、別のページへ移るリンク */
const STATEMENT_LINK = 'https://example.com/seb-1054';

interface MonitoringRequests {
  displayMedia: number;
  fullscreen: number;
}

/** 画面共有 (`getDisplayMedia`) とフルスクリーン (`requestFullscreen`) を求めた回数を数える */
async function countMonitoringRequests(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const log = { displayMedia: 0, fullscreen: 0 };
    (window as unknown as { __seb1054: typeof log }).__seb1054 = log;
    const getDisplayMedia = MediaDevices.prototype.getDisplayMedia;
    MediaDevices.prototype.getDisplayMedia = function (this: MediaDevices, options?: DisplayMediaStreamOptions) {
      log.displayMedia += 1;
      return getDisplayMedia.call(this, options);
    };
    const requestFullscreen = Element.prototype.requestFullscreen;
    Element.prototype.requestFullscreen = function (this: Element, options?: FullscreenOptions) {
      log.fullscreen += 1;
      return requestFullscreen.call(this, options);
    };
  });
}

function monitoringRequests(page: Page): Promise<MonitoringRequests> {
  return page.evaluate(() => (window as unknown as { __seb1054: MonitoringRequests }).__seb1054);
}

/**
 * SEB の modern WebView が置く JS API (seb-webkit.spec.ts と同じ形)。値が URL で変わらないので、SEB の中で受けた記録は付かない
 * (付くことは seb-attestation.spec.ts)
 */
async function installFakeSeb(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { SafeExamBrowser: unknown }).SafeExamBrowser = {
      version: '3.7.2',
      security: { configKey: 'ab'.repeat(32), browserExamKey: 'cd'.repeat(32), updateKeys: () => {} },
    };
  });
}

/** 入口 (`entry`) で SEB を指定したパッケージを選び、その試験の作業スペースへ移るまで進める */
async function chooseSebExam(
  page: Page,
  entry: '/seb/exam' | '/exam'
): Promise<{ app: EditorApp; keysModule: string }> {
  const exam = await sealExam(page, {
    examId: EXAM_ID,
    seb: { configKeys: ['a'.repeat(64)] },
    input: null,
    problems: [{ problemId: 'p1', statement: `# Problem 1\n\n[参考資料](${STATEMENT_LINK})\n` }],
  });
  await countMonitoringRequests(page);
  const app = await chooseSebExamFile(page, entry, { examId: EXAM_ID, path: exam.path });
  return { app, keysModule: exam.keysModule };
}

/** 試験の印の見た目 (#1625): 上端の線・下のバー・左端の名前 */
interface ExamLook {
  line: string;
  bar: string;
  name: string;
  nameBackground: string;
  nameColor: string;
}
const RED = 'rgb(207, 34, 46)';
const WHITE = 'rgb(255, 255, 255)';
const ORANGE = 'rgb(245, 134, 54)';
const EXAM_LOOK: ExamLook = {
  line: RED,
  bar: RED,
  name: 'TypedCode Exam',
  nameBackground: WHITE,
  nameColor: RED,
};
const SEB_LOOK: ExamLook = {
  line: ORANGE,
  bar: 'rgb(25, 105, 179)',
  name: 'TypedCode Exam (SEB)',
  nameBackground: ORANGE,
  nameColor: 'rgb(31, 31, 31)',
};

async function expectExamLook(page: Page, look: ExamLook): Promise<void> {
  const statusbar = page.locator('.statusbar');
  const badge = statusbar.locator('.mode-badge');
  await expect(statusbar).toHaveCSS('background-color', look.bar);
  await expect(badge).toHaveText(look.name);
  await expect(badge).toHaveCSS('background-color', look.nameBackground);
  await expect(badge).toHaveCSS('color', look.nameColor);
  const line = await page.evaluate(() => getComputedStyle(document.body, '::before').backgroundColor);
  expect(line).toBe(look.line);
}

/** 押しても既定の動作 (別のページへ移る) が止められるか */
function clickIsBlocked(link: Locator): Promise<boolean> {
  return link.evaluate((a) => {
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    a.dispatchEvent(click);
    return click.defaultPrevented;
  });
}

test.describe('SEB の中で開いた SEB 指定の試験', () => {
  test.use({ userAgent: `${devices['Desktop Chrome'].userAgent}${SEB_TOKENS}` });
  test.beforeEach(({ page }) => installFakeSeb(page));

  test('画面共有・撮影・フルスクリーンを求めず記録もしないが、フォーカスの記録は残る', async ({ page }) => {
    const { app } = await chooseSebExam(page, '/seb/exam');
    // 画面共有を尋ねずに、監督コードを入れる段になる
    await app.waitExamGateStep('unlock');
    await expect(page.locator('.screen-share-choice-dialog')).toHaveCount(0);
    const html = page.locator('html');
    await expect(html).toHaveAttribute('data-seb-mode', 'inside');
    await expect(html).toHaveAttribute('data-cap-screenshots', 'false');
    await expect(html).toHaveAttribute('data-cap-fullscreen-tracking', 'false');

    await app.unlockExam(START_TOKEN);
    await expect(notice(page, 'fullscreen-warning')).toHaveCount(0);
    await expect(notice(page, 'seb-outside')).toHaveCount(0);
    await app.typeCode('int a;\n');
    // headless では本物の blur / focus が出ないので window に投げる (focus-capture.spec.ts と同じ)
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await app.waitForSynced();
    expect(await monitoringRequests(page)).toEqual({ displayMedia: 0, fullscreen: 0 });

    const types = new Set((await readProofEvents(await app.exportViaLogButton())).map((e) => e.type));
    expect(types.has('focusChange'), 'フォーカスの記録').toBe(true);
    for (const type of [
      'screenShareStart',
      'screenShareOptOut',
      'screenshotCapture',
      'fullscreenChange',
      'sebAbsent',
    ]) {
      expect(types.has(type), type).toBe(false);
    }
  });

  test('下のバーと上端の線が SEB のロゴの色になり、名前に (SEB) が付き、狭い画面でも項目が折り返さない (#1625)', async ({
    page,
  }) => {
    const { app } = await chooseSebExam(page, '/seb/exam');
    // 監督コードを入れる前から、SEB の中だと分かる
    await app.waitExamGateStep('unlock');
    await expectExamLook(page, SEB_LOOK);

    await app.unlockExam(START_TOKEN);
    await app.typeCode('int a;\n');
    await app.waitForSynced();
    await expectExamLook(page, SEB_LOOK);
    expect((await scanContrast(page, '.statusbar')).violations, '下のバーの文字の読みやすさ').toEqual([]);
    await page.setViewportSize({ width: 1000, height: 700 });
    // 時計は右端で切れず、折り返した項目 (バーの 22px より高くなる) も無い
    const clockRight = await page.locator('#statusbar-clock').evaluate((clock) => clock.getBoundingClientRect().right);
    expect(clockRight).toBeLessThanOrEqual(1000);
    const tall = await page
      .locator('.statusbar .status-item > span:visible')
      .evaluateAll((spans) =>
        spans.filter((span) => span.getBoundingClientRect().height > 22).map((s) => s.textContent)
      );
    expect(tall).toEqual([]);
  });

  test('別のページへ移る導線を出さず、問題文のリンクを押しても移らない', async ({ page }) => {
    const { app } = await chooseSebExam(page, '/seb/exam');
    await app.unlockExam(START_TOKEN);
    await expect(page.locator('html')).toHaveAttribute('data-page-exits', 'hidden');

    // 設定メニュー: 検証アプリと GitHub へのリンクが無い (言語などの項目は残る)
    await page.locator('#settings-btn').click();
    await expect(page.locator('#language-toggle-btn')).toBeVisible();
    await expect(page.locator('#settings-dropdown a[href]:visible')).toHaveCount(0);

    // About: 作者・GitHub・ライセンスの一覧 (#1415) へのリンクが無い
    await page.locator('#about-btn').click();
    const about = page.locator('.modal-about');
    await expect(about).toBeVisible();
    await expect(about.locator('[data-page-exit]')).toHaveCount(2);
    await expect(about.locator('[data-page-exit]:visible')).toHaveCount(0);
    await about.locator('.modal-close-btn').click();

    // 問題文のリンクは文字として残り、押しても移らない
    const link = page.locator(`#problem-panel a[href="${STATEMENT_LINK}"]`);
    await expect(link).toHaveCount(1);
    expect(await link.evaluate((a) => getComputedStyle(a).pointerEvents)).toBe('none');
    expect(await clickIsBlocked(link)).toBe(true);
    expect(await app.appState()).toBe('ready');
  });
});

test('SEB の外で開いた SEB 指定の試験は、締め出さずに警告を出し続け、記録した sebAbsent を verify-cli が --require-seb で落とす', async ({
  page,
}) => {
  const { app, keysModule } = await chooseSebExam(page, '/exam');
  // 能力は SEB の指定が無い試験と同じ: 画面共有を尋ね、フルスクリーンを追う
  await app.answerScreenShareChoice('share');
  await app.waitExamGateStep('unlock');
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-seb-mode', 'outside');
  await expect(html).toHaveAttribute('data-cap-screenshots', 'true');
  await expect(html).toHaveAttribute('data-cap-fullscreen-tracking', 'true');
  await expect(html).toHaveAttribute('data-cap-pre-export-best-effort', 'true');
  await expectOnBar(page, 'seb-outside');
  // SEB の外では、ふつうの試験と同じ赤のまま (#1625)
  await expectExamLook(page, EXAM_LOOK);

  await app.waitExamAttestation();
  await app.unlockExam(START_TOKEN);
  await expectOnBar(page, 'seb-outside');
  await expect(notice(page, 'fullscreen-warning')).toHaveCount(1);
  expect((await monitoringRequests(page)).displayMedia).toBe(1);
  // 別のページへ移る導線はそのまま (SEB の外には戻る手段がある)
  await expect(html).toHaveAttribute('data-page-exits', 'shown');
  const link = page.locator(`#problem-panel a[href="${STATEMENT_LINK}"]`);
  expect(await link.evaluate((a) => getComputedStyle(a).pointerEvents)).toBe('auto');
  await page.locator('#settings-btn').click();
  await expect(page.locator('#settings-dropdown a[href]:visible')).toHaveCount(2);

  // エディタを押すとメニューは閉じる
  await app.typeCode('int a;\n');
  await app.waitForSynced();
  const zipPath = await app.exportViaLogButton();
  expect((await readProofEvents(zipPath)).filter((e) => e.type === 'sebAbsent')).toHaveLength(1);

  const packagePath = test.info().outputPath(`${EXAM_ID}.tcexam`);
  const trust = { examAuthorityKeys: true, examAuthorityKeysModule: keysModule } as const;
  const bound = [...EXAM_STRICT_FLAGS, '--exam-package', packagePath];
  const plain = runVerifyCliWithResult(zipPath, bound, trust);
  expect(plain.exitCode, plain.stdout + plain.stderr).toBe(0);

  const required = runVerifyCliWithResult(zipPath, [...bound, '--require-seb'], trust);
  expect(required.exitCode, required.stdout + required.stderr).toBe(1);
  expect(required.results[0]?.seb?.code).toBe('seb-opened-outside');
  expect(required.results[0]).toMatchObject({ failedCheck: 'policy', policyViolations: ['seb-opened-outside'] });
});
