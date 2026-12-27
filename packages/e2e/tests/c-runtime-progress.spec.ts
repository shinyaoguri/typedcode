import { test, expect, type Page } from '@playwright/test';
import { CLANG_ASSETS_ORIGIN, CLANG_BUNDLE_SIZE, CLANG_BUNDLE_URL } from '../../code-runtime/src/origins.js';
import { EditorApp } from './helpers/app.js';
import { execState, FIRST_RUN_TIMEOUT_MS, startRun, terminalText, waitOutcome } from './helpers/cExecution.js';
import { ClangDelivery } from './helpers/clangDelivery.js';
import { findTranslationKeyLeaks, watchI18nWarnings } from './helpers/uiInvariants.js';
import { runVerifyCli } from './helpers/verifyCli.js';

/**
 * C / C++ のコンパイラ (clang の bundle) の取得の進み具合と、取得に失敗したときの再試行・編集に戻る (#1069)。
 *
 * 読み込みの表示 `#clang-loading-overlay` の状態は状態契約 (`data-clang-phase` / `data-clang-received` /
 * `data-clang-total` / `data-clang-percent` / `data-clang-failure` / `data-clang-http-status`。editor の
 * docs/state-contract.md) で読み、翻訳テキストに依存しない。clang の配信は `helpers/clangDelivery.ts` が route で
 * 差し替えるので、外部の配信に依存しない (PR ゲート)。本文はゼロ埋めで bundle として読めないので、取得の後の読み込みは
 * 失敗する (取得の失敗にはならない)。実物の clang で再試行が成功まで進むこと、取得済みなら取り直さず取得の表示を
 * 出さないことは `@nightly` の 2 本が外部の配信で見る。
 *
 * 確かめること: 遅く届く本文と途中切断はテストの中の HTTP サーバへ 307 で回し、503 と通信断は route で返す。
 * 受信量が完了を待たずに増え、半分で 50%、総量を超えたら割合なし。待っても失敗にしない。ターミナルと読み上げは段階ごとに 1 回。
 * 取得後は読み込みの段階に移る。取得の失敗 3 種と Tab の巡回。再試行 (連打で 1 回・前の試行を持ち越さない・選び直せる)。
 * 編集に戻る (通信も実行もせず記録が残り、通常の実行で取り直す。export は verify-cli fast)。ja / en でキーが漏れない。
 * 実物の clang で 503 → 再試行で成功すること (取得 2 回・実行 1 回) も `@nightly`。
 */

const OVERLAY = '#clang-loading-overlay';
const RETRY = `${OVERLAY} [data-action="retry"]`;
const BACK = `${OVERLAY} [data-action="back"]`;

/** 割合が k% に上がる最初のバイト数 (送った量がちょうどここで終われば、表示の量もこの値になる) */
const percentBoundary = (k: number): number => Math.ceil((k * CLANG_BUNDLE_SIZE) / 100);

/** 並べた段階 (取得と展開・読み込み・動作確認。#1531) の印 */
async function stepStates(page: Page): Promise<(string | null)[]> {
  return page.locator('#clang-steps > li').evaluateAll((steps) => steps.map((s) => s.getAttribute('data-step-state')));
}

/** 読み込みの表示の状態契約 (無い属性は null) */
async function overlayState(page: Page) {
  return page.locator(OVERLAY).evaluate((el) => ({
    phase: el.getAttribute('data-clang-phase'),
    received: el.getAttribute('data-clang-received'),
    total: el.getAttribute('data-clang-total'),
    percent: el.getAttribute('data-clang-percent'),
    failure: el.getAttribute('data-clang-failure'),
    httpStatus: el.getAttribute('data-clang-http-status'),
  }));
}

interface OverlayHistory {
  /** 通った段階 (続けて同じ段階は 1 つ) */
  phases: string[];
  /** 読み上げ (`#clang-announce`) に書いた文言 (空は除く) */
  announcements: string[];
  /** 取得の量 (`data-clang-received`) を書き換えた回数 */
  receivedUpdates: number;
}

/** 読み込みの表示の移り変わりを記録し始める (属性の記録は、まとめて届いても 1 つずつ旧値から復元する) */
async function watchOverlay(page: Page): Promise<void> {
  await page.evaluate(() => {
    const root = document.getElementById('clang-loading-overlay')!;
    const announce = document.getElementById('clang-announce')!;
    const history: OverlayHistory = { phases: [], announcements: [], receivedUpdates: 0 };
    (window as unknown as { __clangOverlayHistory: OverlayHistory }).__clangOverlayHistory = history;
    new MutationObserver((records) => {
      const phaseRecords = records.filter((r) => r.attributeName === 'data-clang-phase');
      phaseRecords.forEach((_, i) => {
        const value =
          i + 1 < phaseRecords.length ? phaseRecords[i + 1]!.oldValue : root.getAttribute('data-clang-phase');
        if (value && value !== history.phases.at(-1)) history.phases.push(value);
      });
      history.receivedUpdates += records.filter((r) => r.attributeName === 'data-clang-received').length;
    }).observe(root, {
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ['data-clang-phase', 'data-clang-received'],
    });
    new MutationObserver((records) => {
      for (const r of records) {
        for (const node of r.addedNodes) {
          if (node.textContent) history.announcements.push(node.textContent);
        }
      }
    }).observe(announce, { childList: true, characterData: true, subtree: true });
  });
}

function overlayHistory(page: Page): Promise<OverlayHistory> {
  return page.evaluate(() => (window as unknown as { __clangOverlayHistory: OverlayHistory }).__clangOverlayHistory);
}

/** タブの proof に記録された実行のイベント ([phase, outcome])。IndexedDB の events から読む */
function storedExecutions(page: Page, tabId: string): Promise<Array<[string, string | null]>> {
  return page.evaluate(
    (tabId) =>
      new Promise<Array<[string, string | null]>>((resolve, reject) => {
        const open = indexedDB.open('typedcode-session');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const req = db.transaction(['events'], 'readonly').objectStore('events').index('tabId').getAll(tabId);
          req.onsuccess = () => {
            db.close();
            const rows = req.result as Array<{
              eventIndex: number;
              eventData: { type: string; data?: { phase: string; outcome?: string } };
            }>;
            resolve(
              rows
                .sort((a, b) => a.eventIndex - b.eventIndex)
                .filter((r) => r.eventData.type === 'codeExecution')
                .map((r) => [r.eventData.data!.phase, r.eventData.data!.outcome ?? null])
            );
          };
          req.onerror = () => reject(req.error);
        };
      }),
    tabId
  );
}

async function activeTabId(app: EditorApp): Promise<string> {
  const tab = (await app.tabs()).find((t) => t.active);
  if (!tab) throw new Error('no active tab');
  return tab.id;
}

/** C のタブにコードを置いて保存まで待つ (clang はまだ取りに行かない) */
async function openCTab(page: Page, language: 'c' | 'cpp' = 'c'): Promise<EditorApp> {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage(language);
  await app.typeCode('int main(void) { return 0; }');
  await app.waitForSynced();
  return app;
}

/** 取得に失敗した run が error で終わり、表示が失敗の選択 (再試行にフォーカス) になるまで待つ */
async function expectFetchFailed(page: Page, run: number, kind: string): Promise<void> {
  expect(await waitOutcome(page, run, 60_000)).toBe('error');
  await expect(page.locator(OVERLAY)).toHaveAttribute('data-clang-phase', 'failed');
  await expect(page.locator(OVERLAY)).toHaveAttribute('data-clang-failure', kind);
  await expect(page.locator(RETRY)).toBeVisible();
  await expect(page.locator(BACK)).toBeVisible();
  await expect(page.locator(RETRY)).toBeFocused();
}

test.describe('取得中と取得後の読み込み (#1069)', () => {
  test('C++ を選んで打っただけでは取得せず、実行すると遅く届く本文の受信量が完了を待たずに増え、半分で 50% を示す。総量を超えたら割合を出さず、取得の後は読み込みの段階に移る', async ({
    page,
  }) => {
    const delivery = await ClangDelivery.start(page);
    await openCTab(page, 'cpp');
    // 言語の選択と打鍵だけでは取りに行かない (C は c-runtime-lazy.spec.ts の #617 が見る)
    expect(delivery.requests).toBe(0);
    await watchOverlay(page);

    const overlay = page.locator(OVERLAY);
    const progressbar = page.locator('#clang-progress');
    const run = await startRun(page);
    await delivery.waitForStream();
    await expect(overlay).toHaveAttribute('data-clang-phase', 'downloading');

    // 10% ちょうどまで送る: 完了を待たずに量と割合が出る (総量は展開後の大きさ)
    await delivery.sendUntil(percentBoundary(10));
    await expect(overlay).toHaveAttribute('data-clang-received', String(percentBoundary(10)));
    expect(await overlayState(page)).toMatchObject({
      phase: 'downloading',
      total: String(CLANG_BUNDLE_SIZE),
      percent: '10',
      failure: null,
    });

    // 本文が止まって待っても失敗にしない (経過時間で打ち切らない。#717)
    await page.waitForTimeout(5_000);
    expect(await overlayState(page)).toMatchObject({ phase: 'downloading', percent: '10', failure: null });
    expect((await execState(page)).state).toBe('running');

    // 展開後の総量のちょうど半分で 50%。バーの幅と progressbar の値もそれに合わせる
    await delivery.sendUntil(CLANG_BUNDLE_SIZE / 2);
    await expect(overlay).toHaveAttribute('data-clang-percent', '50');
    expect(await overlayState(page)).toMatchObject({
      received: String(CLANG_BUNDLE_SIZE / 2),
      total: String(CLANG_BUNDLE_SIZE),
    });
    await expect(progressbar).toHaveAttribute('aria-valuenow', '50');
    expect(await page.locator('#clang-progress-bar').evaluate((el) => el.style.width)).toBe('50%');
    await expect(page.locator('#clang-steps')).toBeVisible();
    expect(await stepStates(page)).toEqual(['active', 'pending', 'pending']);

    // 総量の見込みを超えたら、受信量だけを出し、推測の割合を出さない
    await delivery.sendUntil(CLANG_BUNDLE_SIZE + 1);
    await expect(overlay).toHaveAttribute('data-clang-received', String(CLANG_BUNDLE_SIZE + 1));
    expect(await overlayState(page)).toMatchObject({ phase: 'downloading', total: null, percent: null });
    expect(await progressbar.getAttribute('aria-valuenow')).toBeNull();

    // 取り終えたら読み込みの段階に移る。ゼロ埋めの本文は読めないので run は error で終わるが、取得の失敗にはしない
    await delivery.end();
    expect(await waitOutcome(page, run, 60_000)).toBe('error');
    await expect(overlay).toBeHidden();
    const history = await overlayHistory(page);
    expect(history.phases).toEqual(['preparing', 'downloading', 'loading']);
    expect(await overlayState(page)).toMatchObject({ phase: null, failure: null });

    // 量の更新のたびにはターミナルにも読み上げにも出さない (段階ごとに 1 回)
    expect(history.receivedUpdates).toBeGreaterThanOrEqual(4);
    expect(history.announcements).toHaveLength(history.phases.length);
    expect((await terminalText(page)).match(/Downloading C compiler/g)).toHaveLength(1);
    expect(delivery.requests).toBe(1);
  });
});

test.describe('取得の失敗 (#1069)', () => {
  interface FailureCase {
    name: string;
    kind: string;
    httpStatus: string | null;
    /** run の前に配信の応答を決める */
    arrange: (delivery: ClangDelivery) => void;
    /** run を始めた後に失敗させる */
    fail: (delivery: ClangDelivery) => Promise<void>;
  }
  const FAILURES: FailureCase[] = [
    {
      name: 'HTTP 503',
      kind: 'http',
      httpStatus: '503',
      arrange: (d) => d.respondWith({ status: 503 }),
      fail: async () => {},
    },
    {
      name: '通信断',
      kind: 'network',
      httpStatus: null,
      arrange: (d) => d.respondWith('network-error'),
      fail: async () => {},
    },
    {
      name: '本文の途中切断',
      kind: 'interrupted',
      httpStatus: null,
      arrange: () => {},
      fail: async (d) => {
        await d.waitForStream();
        await d.sendUntil(percentBoundary(3));
        d.cut();
      },
    },
  ];

  for (const failure of FAILURES) {
    test(`${failure.name}では取得の失敗と次の操作 (再試行・編集に戻る) を示し、キーボードで選べる`, async ({
      page,
    }) => {
      const delivery = await ClangDelivery.start(page);
      failure.arrange(delivery);
      const app = await openCTab(page);
      const tabId = await activeTabId(app);

      const run = await startRun(page);
      await failure.fail(delivery);
      await expectFetchFailed(page, run, failure.kind);
      expect((await overlayState(page)).httpStatus).toBe(failure.httpStatus);
      await expect(page.locator('#runtime-state-indicator')).toHaveAttribute('data-runtime-state', 'not-ready');
      // 取得に失敗した run も、元のタブに start と result を 1 回ずつ記録する
      await expect
        .poll(() => storedExecutions(page, tabId))
        .toEqual([
          ['start', null],
          ['result', 'error'],
        ]);

      // フォーカスはダイアログの中を巡る (再試行 → 編集に戻る → 再試行)
      await page.keyboard.press('Tab');
      await expect(page.locator(BACK)).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(page.locator(RETRY)).toBeFocused();
      expect(delivery.requests).toBe(1);
    });
  }
});

test.describe('再試行と編集に戻る (#1069)', () => {
  test('再試行は同じタブのコードで新しい run を始め、連打しても取得は 1 回。前の試行の量や失敗は残らず、再び失敗しても選び直せる', async ({
    page,
  }) => {
    const delivery = await ClangDelivery.start(page);
    delivery.respondWith({ status: 503 });
    const app = await openCTab(page);
    const tabId = await activeTabId(app);
    const code = await app.editorValue();

    const run1 = await startRun(page);
    await expectFetchFailed(page, run1, 'http');

    // 連打: 1 回目で失敗の選択が外れ、2 回目は何も始めない。ボタンが隠れる前に 2 回目が届いても同じ (2 回の click を
    // 同じタスクで続けて送る。画面の上の 2 回目の click は隠れたボタンに当たらないので、それだけでは連打を試せない)
    delivery.respondWith('stream');
    await page.locator(RETRY).evaluate((button: HTMLElement) => {
      button.click();
      button.click();
    });
    await delivery.waitForStream(1);
    await expect(page.locator('#xterm-container')).toHaveAttribute('data-exec-run', String(run1 + 1));
    await page.waitForTimeout(1_000);
    expect(delivery.requests).toBe(2);
    expect((await execState(page)).run).toBe(run1 + 1);
    // 新しい試行は前の失敗と量を持ち越さない
    await expect(page.locator(OVERLAY)).toHaveAttribute('data-clang-phase', 'downloading');
    expect(await overlayState(page)).toMatchObject({ failure: null, httpStatus: null, received: '0' });

    await delivery.sendUntil(percentBoundary(7));
    await expect(page.locator(OVERLAY)).toHaveAttribute('data-clang-percent', '7');
    delivery.cut();
    await expectFetchFailed(page, run1 + 1, 'interrupted');
    expect((await overlayState(page)).httpStatus).toBeNull();

    // 選び直せる: フォーカスのある再試行を Enter で押す。途中まで受け取った本文は使わず、最初から取り直す
    await page.keyboard.press('Enter');
    await delivery.waitForStream(2);
    await expect(page.locator(OVERLAY)).toHaveAttribute('data-clang-phase', 'downloading');
    expect(await overlayState(page)).toMatchObject({ failure: null, received: '0', percent: '0' });
    delivery.cut();
    await expectFetchFailed(page, run1 + 2, 'interrupted');

    // 並行取得をしていない (試行ごとに 1 回) し、run は試行の数だけ。どれも元のタブに start / result を 1 回ずつ
    expect(delivery.requests).toBe(3);
    expect(delivery.streams).toBe(2);
    expect((await execState(page)).run).toBe(run1 + 2);
    await expect
      .poll(() => storedExecutions(page, tabId))
      .toEqual([
        ['start', null],
        ['result', 'error'],
        ['start', null],
        ['result', 'error'],
        ['start', null],
        ['result', 'error'],
      ]);
    expect(await app.editorValue()).toBe(code);
  });

  test('編集に戻ると通信も実行も始めず、コードと記録が残る。後の通常の「実行」でも取り直し、export は verify-cli を通る', async ({
    page,
  }) => {
    const delivery = await ClangDelivery.start(page);
    delivery.respondWith({ status: 503 });
    const app = await openCTab(page);
    const tabId = await activeTabId(app);
    const code = await app.editorValue();

    const run1 = await startRun(page);
    await expectFetchFailed(page, run1, 'http');

    // Escape は「編集に戻る」
    await page.keyboard.press('Escape');
    await expect(page.locator(OVERLAY)).toBeHidden();
    expect(await overlayState(page)).toMatchObject({ phase: null, failure: null, httpStatus: null });
    const events = await app.eventCount();
    await page.waitForTimeout(2_000);
    expect(delivery.requests).toBe(1);
    expect(await execState(page)).toMatchObject({ run: run1, state: 'idle', outcome: 'error' });
    expect(await app.editorValue()).toBe(code);
    // 記録は消えない (エディタに戻ったフォーカスなどで増えることはある)
    expect(await app.eventCount()).toBeGreaterThanOrEqual(events);

    // 通常の「実行」で取り直す。また失敗したら、今度は「編集に戻る」のボタンで戻る
    const run2 = await startRun(page);
    expect(run2).toBe(run1 + 1);
    await expectFetchFailed(page, run2, 'http');
    expect(delivery.requests).toBe(2);
    await page.locator(BACK).click();
    await expect(page.locator(OVERLAY)).toBeHidden();
    await page.waitForTimeout(1_000);
    expect(delivery.requests).toBe(2);

    await expect
      .poll(() => storedExecutions(page, tabId))
      .toEqual([
        ['start', null],
        ['result', 'error'],
        ['start', null],
        ['result', 'error'],
      ]);
    await app.waitForSynced();
    const zipPath = await app.exportAllTabs();
    const result = runVerifyCli(zipPath, ['--mode', 'fast']);
    expect(result.passed, result.stdout + result.stderr).toBe(true);
  });
});

for (const { locale, lang } of [
  { locale: 'ja-JP', lang: 'ja' },
  { locale: 'en-US', lang: 'en' },
] as const) {
  test.describe(`読み込みの表示の文言 (${lang}。#1069)`, () => {
    test.use({ locale });

    test(`取得中と取得の失敗の表示に翻訳キーの名前が出ない (${lang})`, async ({ page }) => {
      const warnings = watchI18nWarnings(page);
      const delivery = await ClangDelivery.start(page);
      await openCTab(page);
      await expect(page.locator('html')).toHaveAttribute('lang', lang);

      const run = await startRun(page);
      await delivery.waitForStream();
      await delivery.sendUntil(percentBoundary(12));
      await expect(page.locator(OVERLAY)).toHaveAttribute('data-clang-percent', '12');
      expect(await findTranslationKeyLeaks(page), 'downloading').toEqual([]);

      delivery.cut();
      await expectFetchFailed(page, run, 'interrupted');
      expect(await findTranslationKeyLeaks(page), 'failed').toEqual([]);
      expect(warnings(), 'I18nService could not resolve these keys').toEqual([]);
    });
  });
}

/** `ClangWorkerExecutor.ts` の `ClangTraceRun` の一部 (dev 限定のトレース) */
interface ClangTrace {
  runs: Array<{ programStarted: boolean }>;
}

async function installClangTrace(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __tcClangTrace: unknown }).__tcClangTrace = { workers: [], runs: [] };
  });
}

function startedPrograms(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      (window as unknown as { __tcClangTrace: ClangTrace }).__tcClangTrace.runs.filter((r) => r.programStarted).length
  );
}

test.describe('実物の clang (#1069)', () => {
  test.describe.configure({ timeout: 360_000 });

  test('@nightly 初回の 503 の後に回線が戻り、再試行で再読込なしに同じタブのコードが実行される。取得は計 2 回、プログラムの実行は 1 回', async ({
    page,
  }) => {
    let clangFetches = 0;
    await page.route(`${CLANG_ASSETS_ORIGIN}/**`, (route) => {
      clangFetches++;
      return clangFetches === 1 ? route.fulfill({ status: 503, body: 'unavailable' }) : route.continue();
    });
    const app = new EditorApp(page);
    await app.openCasualFresh();
    await app.setLanguage('c');
    await app.typeCode('int printf(const char *, ...);int main(void){printf("retry-ok-%d\\n", 6 * 7);return 0;}');
    await app.waitForSynced();
    const tabId = await activeTabId(app);
    await installClangTrace(page);
    await watchOverlay(page);

    const run1 = await startRun(page);
    await expectFetchFailed(page, run1, 'http');
    expect(await startedPrograms(page)).toBe(0);

    await page.locator(RETRY).click();
    expect(await waitOutcome(page, run1 + 1, FIRST_RUN_TIMEOUT_MS)).toBe('success');
    await expect(page.locator(OVERLAY)).toBeHidden();
    expect((await terminalText(page)).match(/retry-ok-42/g)).toHaveLength(1);
    expect(clangFetches).toBe(2);
    expect(await startedPrograms(page)).toBe(1);
    // 取得の後の読み込みと動作確認 (#1531) の段階を通ってから実行した
    expect((await overlayHistory(page)).phases).toEqual([
      'preparing',
      'downloading',
      'failed',
      'preparing',
      'downloading',
      'loading',
      'checking',
    ]);
    await expect
      .poll(() => storedExecutions(page, tabId))
      .toEqual([
        ['start', null],
        ['result', 'error'],
        ['start', null],
        ['result', 'success'],
      ]);
  });

  test('@nightly 取得済みなら C++ の初回も C の 2 回目も取り直さず、取得の進み具合を出さない', async ({ page }) => {
    const clangFetches: string[] = [];
    page.on('request', (req) => {
      if (req.url().startsWith(`${CLANG_ASSETS_ORIGIN}/`)) clangFetches.push(req.url());
    });
    const app = await openCTab(page);
    expect(await waitOutcome(page, await startRun(page), FIRST_RUN_TIMEOUT_MS)).toBe('success');
    expect(clangFetches).toEqual([CLANG_BUNDLE_URL]);

    await watchOverlay(page);
    expect(await waitOutcome(page, await startRun(page), 60_000)).toBe('success');
    await app.setLanguage('cpp');
    expect(await waitOutcome(page, await startRun(page), FIRST_RUN_TIMEOUT_MS)).toBe('success');

    expect(clangFetches).toEqual([CLANG_BUNDLE_URL]);
    const history = await overlayHistory(page);
    expect(history.phases).not.toContain('downloading');
    expect(history.phases).not.toContain('checking');
    expect(history.receivedUpdates).toBe(0);
  });
});
