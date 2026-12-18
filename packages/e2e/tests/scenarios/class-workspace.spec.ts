import { test, expect, type Page } from '@playwright/test';
import { EditorApp, NEUTRAL_PATH, installTermsAccepted, readProofJson } from '../helpers/app.js';
import { runVerifyCli } from '../helpers/verifyCli.js';
import {
  CLASS_POLICIES,
  capabilityContract,
  classPackageFile,
  confirmResetAndWaitReload,
  contractOf,
  loadClassPackage,
  openClassLoader,
  panelOpen,
  submitClassPackage,
  typeIntoEveryTab,
  waitDialogOpen,
  waitResumed,
  clickSettingsItem,
} from '../helpers/scenario.js';

/**
 * #646 / ADR-0062: 授業・課題の配布物 (`.tcclass`) は、classId と方針の組ごとの作業スペース
 * (`/w/class/<classId>/<方針>`) で開く。練習や別の配布物のタブとは混ざらず、それぞれの URL に戻ると続きから書ける。
 * 同じ配布物の改訂版は、書いたものを残して問題文だけを差し替える。作業スペースより前からあるセッション
 * (`typedcode-session` と `-class` / `-assignment` / `-exam`) は書き換えも削除もしない。
 *
 * 練習で書いている途中からの移動 (/ に戻ると練習のタブが残る)・classId ごとの分離・mode の束縛 (配布物の方針の mode が root に束縛される)・
 * 保存できないときに作業スペースへ移らないこと・作業スペースのリセット (その配布物のデータだけを消す)・
 * 多重起動 (同じ作業スペースの 2 つ目だけが止まる) も見る。
 */

type Policy =
  | (typeof CLASS_POLICIES)[keyof typeof CLASS_POLICIES]
  | { [K in keyof typeof CLASS_POLICIES.classroom]: boolean };

interface PackageOptions {
  classId: string;
  policy?: Policy;
  /** problemId → 問題文 */
  problems: Record<string, string>;
}

function packageFile({ classId, policy = CLASS_POLICIES.takeHome, problems }: PackageOptions) {
  return classPackageFile({
    schema: 'tcclass/1',
    classId,
    allowed: { languages: ['c'] },
    policy,
    bundle: {
      schema: 'tcexam-exam/1',
      problems: Object.entries(problems).map(([problemId, statement]) => ({ problemId, statement })),
    },
  });
}

/** 内容のあるタブの控え (id・ファイル名・中身) */
async function tabState(app: EditorApp) {
  return (await app.snapshot()).tabs.map((t) => ({ id: t.id, filename: t.filename, content: t.content }));
}

/** 同じブラウザのタブで `path` を開き、前の作業が復元されるまで待つ */
async function reopen(app: EditorApp, path: string): Promise<void> {
  await app.waitForSynced();
  await app.page.goto(path);
  await waitResumed(app);
}

const problemText = (page: Page) => page.locator('#problem-body').textContent();

test('練習で書いている途中に .tcclass を読み込むと配布物の作業スペースで問題が開き、/ に戻ると練習のタブが残っている', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await installTermsAccepted(page);
  await page.goto('/');
  await app.waitReady();
  await app.typeCode('int practice;');
  const practice = await tabState(app);
  // 練習には問題パネルを出さない (読み込むボタンだけ)
  expect(await panelOpen(page, 'problem-panel')).not.toBe('true');
  await expect(page.locator('#toggle-problem-btn')).toBeHidden();

  // 記録の計算を待たずに読み込む (移る前に待つのは製品の側)
  await loadClassPackage(app, packageFile({ classId: 'week-1', problems: { p1: '# 問題1', p2: '# 問題2' } }));
  await expect(page).toHaveURL(/\/w\/class\/week-1\/take-home$/);
  expect((await tabState(app)).map((t) => t.filename)).toEqual(['p1.c', 'p2.c']);
  await typeIntoEveryTab(app, 'int answer;');
  const answers = await tabState(app);

  await reopen(app, '/');
  expect(await tabState(app)).toEqual(practice);
  await app.typeCode('int more;');
  await app.waitForSynced();
  await app.expectConsistent();
  const result = runVerifyCli(await app.exportAllTabs(), ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);

  // 作業スペースの URL に戻ると、問題のタブと問題文が続きから出る (配布物を読み直さない)
  await reopen(app, '/w/class/week-1/take-home');
  expect(await tabState(app)).toEqual(answers);
  expect(await panelOpen(page, 'problem-panel')).toBe('true');
  await app.expectConsistent();
});

test('classId の違う 2 つの .tcclass を順に開いてもタブが混ざらず、戻るとそれぞれの続きがある', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openModeFresh('assignment', { waitReady: false });
  await waitDialogOpen(app, 'welcome');

  await loadClassPackage(app, packageFile({ classId: '第1回/A', problems: { p1: '# 第1回' } }));
  await app.typeCode('int first;');
  const first = await tabState(app);
  const firstUrl = page.url();

  // 1 つ目の作業スペースの中から 2 つ目を開く。問題のファイル名が同じでも、1 つ目のタブは出ない
  await loadClassPackage(app, packageFile({ classId: '第2回/A', problems: { p1: '# 第2回' } }));
  expect((await tabState(app)).map((t) => [t.filename, t.content])).toEqual([['p1.c', '']]);
  expect(await problemText(page)).toContain('第2回');
  await app.typeCode('int second;');
  const second = await tabState(app);
  const secondUrl = page.url();

  await reopen(app, firstUrl);
  expect(await tabState(app)).toEqual(first);
  expect(await problemText(page)).toContain('第1回');
  await reopen(app, secondUrl);
  expect(await tabState(app)).toEqual(second);
  await app.expectConsistent();
});

test('同じ classId の改訂版を読み込むと、書いていたタブを残したまま問題文が変わり、足された問題だけタブが増える', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openModeFresh('assignment', { waitReady: false });
  await waitDialogOpen(app, 'welcome');
  await loadClassPackage(app, packageFile({ classId: 'week-1', problems: { p1: '# 初版' } }));
  await app.typeCode('int kept;');
  const before = await tabState(app);

  // 作業スペースの中で読み込む: ページは移らない
  const revised = packageFile({ classId: 'week-1', problems: { p1: '# 改訂版', p2: '# 追加' } });
  await loadClassPackage(app, revised, { stays: true });
  await expect.poll(async () => (await tabState(app)).map((t) => t.filename)).toEqual(['p1.c', 'p2.c']);
  expect((await tabState(app))[0]).toEqual(before[0]);
  await expect.poll(() => problemText(page)).toContain('改訂版');

  // 入口からもう一度読み込んでも、同じ作業スペースに着いてタブは増えない
  await app.waitForSynced();
  await page.goto('/assignment');
  await waitDialogOpen(app, 'welcome');
  const again = packageFile({ classId: 'week-1', problems: { p1: '# 再改訂版', p2: '# 追加' } });
  await loadClassPackage(app, again);
  expect((await tabState(app)).map((t) => t.filename)).toEqual(['p1.c', 'p2.c']);
  expect((await tabState(app))[0]).toEqual(before[0]);
  await expect.poll(() => problemText(page)).toContain('再改訂版');

  await app.typeCode('int more;');
  await app.waitForSynced();
  const result = runVerifyCli(await app.exportViaLogButton(), ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  await app.expectConsistent();
});

/** IndexedDB の中身 (全ストアの鍵と値) と、その名前空間のキーを、比べられる文字列にする */
function dumpStorage(page: Page, suffixes: readonly string[]): Promise<Record<string, string>> {
  return page.evaluate(async (names) => {
    const done = <T>(req: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    const readable = (_key: string, value: unknown) => (value instanceof Blob ? `Blob(${value.size})` : value);
    const existing = (await indexedDB.databases()).map((db) => db.name);
    const dump: Record<string, string> = {};
    for (const suffix of names) {
      const name = `typedcode-session${suffix}`;
      if (!existing.includes(name)) continue;
      const db = await done(indexedDB.open(name));
      for (const store of [...db.objectStoreNames]) {
        const objects = db.transaction(store).objectStore(store);
        const [keys, values] = await Promise.all([done(objects.getAllKeys()), done(objects.getAll())]);
        dump[`${name}/${store}`] = JSON.stringify([keys, values], readable);
      }
      db.close();
      for (const key of ['typedcode-class-problems', 'typedcode-class-policy', 'typedcode-run-args']) {
        dump[`${key}${suffix}`] = String(localStorage.getItem(`${key}${suffix}`));
      }
      dump[`typedcode-tabs${suffix}`] = String(sessionStorage.getItem(`typedcode-tabs${suffix}`));
    }
    return dump;
  }, suffixes);
}

test('作業スペースを使っても、以前からあるモード別のセッションは変わらず、従来の URL で続きから開ける', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await installTermsAccepted(page);
  const entries = [
    { path: '/', suffix: '', code: 'int casual;' },
    { path: '/class', suffix: '-class', code: 'int lecture;' },
    { path: '/assignment', suffix: '-assignment', code: 'int homework;' },
  ];
  const saved: Array<Awaited<ReturnType<typeof tabState>>> = [];
  for (const { path, suffix, code } of entries) {
    await page.goto(path);
    if (path === '/class') await page.locator('.screen-share-choice-dialog [data-choice="share"]').click();
    if (path !== '/') {
      await waitDialogOpen(app, 'welcome');
      await page.locator('#welcome-new-file').click();
    }
    await app.waitReady();
    await app.typeCode(code);
    await app.waitForSynced();
    saved.push(await tabState(app));
    if (path === '/') continue;
    // 以前の版は、入口のページで読み込んだ問題文と方針をモード別のキーに覚えていた (問題文の鍵は、拡張子を足す前のタブの名前)
    await page.evaluate(
      (key) =>
        localStorage.setItem(key, JSON.stringify({ 'Untitled-1': { problemId: 'old', statement: '# 以前の問題' } })),
      `typedcode-class-problems${suffix}`
    );
  }
  await page.evaluate(
    (policy) => localStorage.setItem('typedcode-class-policy-class', JSON.stringify(policy)),
    CLASS_POLICIES.takeHome
  );
  // 試験のセッションは解錠が要るので、同じ名前の DB を代わりに置く
  await page.goto(NEUTRAL_PATH);
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('typedcode-session-exam', 1);
        req.onupgradeneeded = () => void req.result.createObjectStore('tabs').put('exam-marker', 'tab-1');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          req.result.close();
          resolve();
        };
      })
  );

  const suffixes = ['', '-class', '-assignment', '-exam'];
  const before = await dumpStorage(page, suffixes);
  expect(Object.keys(before).filter((key) => key.endsWith('/tabs'))).toHaveLength(suffixes.length);

  // 作業スペースを直接開いて読み込み (改訂の経路)、そこから別の配布物へも移る
  await page.goto('/w/class/week-1/take-home');
  await waitDialogOpen(app, 'welcome');
  await loadClassPackage(app, packageFile({ classId: 'week-1', problems: { p1: '# 第1回' } }), { stays: true });
  await app.waitReady();
  await app.typeCode('int x;');
  await loadClassPackage(app, packageFile({ classId: 'week-2', problems: { p1: '# 第2回' } }));
  await app.waitForSynced();
  await page.goto(NEUTRAL_PATH);
  expect(await dumpStorage(page, suffixes)).toEqual(before);

  for (const [index, { path }] of entries.entries()) {
    await page.goto(path);
    await waitResumed(app);
    expect(await tabState(app), path).toEqual(saved[index]);
    if (path === '/') continue;
    await expect.poll(() => problemText(page), path).toContain('以前の問題');
    // /class に残っていた「持ち帰り」の方針も、そのまま効く (画面共有を聞かれずに復元された)
    expect(await capabilityContract(page)).toEqual(contractOf(CLASS_POLICIES.takeHome));
  }
  await app.expectConsistent();
});

for (const { name, policy, mode, path } of [
  { name: '教室で実施', policy: CLASS_POLICIES.classroom, mode: 'class', path: 'classroom' },
  { name: '持ち帰り', policy: CLASS_POLICIES.takeHome, mode: 'assignment', path: 'take-home' },
  {
    name: 'プリセットに無い組み合わせ (スクリーンショットだけ)',
    policy: { screenshots: true, fullscreenTracking: false, preExportBestEffort: false },
    mode: 'class',
    path: 'custom-100',
  },
]) {
  test(`練習から開いた「${name}」の proof は、配布物の方針の mode (${mode}) を root に束縛して verify (fast) で pass する`, async ({
    page,
  }) => {
    const app = new EditorApp(page);
    await installTermsAccepted(page);
    await page.goto('/');
    await app.waitReady();
    const loaded = await loadClassPackage(app, packageFile({ classId: 'week-1', policy, problems: { p1: '# 問題1' } }));
    expect(loaded.askedScreenShare).toBe(policy.screenshots);
    await expect(page).toHaveURL(new RegExp(`/w/class/week-1/${path}$`));
    await expect(page.locator('html')).toHaveAttribute('data-mode', mode);
    expect(await capabilityContract(page)).toEqual(contractOf(policy));

    await app.typeCode('int x;');
    await app.waitForSynced();
    const zipPath = await app.exportViaLogButton();
    // mode は root の入力なので、書き換わっていれば verify-cli の root の再計算が合わない
    expect((await readProofJson(zipPath)).mode).toBe(mode);
    const result = runVerifyCli(zipPath, ['--mode', 'fast']);
    expect(result.passed, result.stdout + result.stderr).toBe(true);
    await app.expectConsistent();
  });
}

test('いまの作業を保存できないときは作業スペースへ移らず、書いていたタブが残って編集を続けられる', async ({ page }) => {
  const app = new EditorApp(page);
  await installTermsAccepted(page);
  await page.goto('/');
  await app.waitReady();
  await app.typeCode('int keep;');
  await app.waitForSynced();
  const before = await tabState(app);

  // タブの控え (sessionStorage) だけ書けなくする。配布物は書けるので、その後片付けも見る
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (this: Storage, key: string, value: string): void {
      if (key === 'typedcode-tabs') throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    };
  });
  await openClassLoader(app);
  await submitClassPackage(app, packageFile({ classId: 'week-1', problems: { p1: '# 問題1' } }));
  await expect(page.locator('#block-notification')).toHaveAttribute('data-notice', 'workspace-move-failed');

  expect(new URL(page.url()).pathname).toBe('/');
  expect(await tabState(app)).toEqual(before);
  expect(await page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.includes('pending')))).toEqual([]);
  const count = await app.eventCount();
  await app.typeCode('int more;');
  await expect.poll(() => app.eventCount()).toBeGreaterThan(count);
  await app.expectConsistent();
});

test('作業スペースのリセットはその配布物のデータだけを消し、別の配布物と練習の続きは残る', async ({ page }) => {
  const app = new EditorApp(page);
  await installTermsAccepted(page);
  await page.goto('/');
  await app.waitReady();
  await app.typeCode('int practice;');
  const practice = await tabState(app);
  await loadClassPackage(app, packageFile({ classId: 'week-1', problems: { p1: '# 第1回' } }));
  await app.typeCode('int first;');
  const first = await tabState(app);
  await loadClassPackage(app, packageFile({ classId: 'week-2', problems: { p1: '# 第2回' } }));
  await app.typeCode('int second;');
  await app.waitForSynced();

  await clickSettingsItem(page, 'reset-btn');
  await waitDialogOpen(app, 'reset');
  await expect(page.locator('#reset-scope')).toContainText('week-2');
  await confirmResetAndWaitReload(app, /\/w\/class\/week-2\/take-home$/);
  await waitDialogOpen(app, 'welcome');
  expect(await app.tabs()).toEqual([]);

  await page.goto('/w/class/week-1/take-home');
  await waitResumed(app);
  expect(await tabState(app)).toEqual(first);
  await reopen(app, '/');
  expect(await tabState(app)).toEqual(practice);
});

test('別の作業スペースは同時に開けて、同じ作業スペースの 2 つ目だけが duplicate-instance で止まる', async ({
  page,
  context,
}) => {
  const first = new EditorApp(page);
  await installTermsAccepted(page);
  await page.goto('/w/class/week-1/take-home');
  await waitDialogOpen(first, 'welcome');

  const other = new EditorApp(await context.newPage());
  await other.page.goto('/w/class/week-2/take-home');
  await waitDialogOpen(other, 'welcome');
  expect(await other.openDialogs()).not.toContain('duplicate-instance');

  const same = new EditorApp(await context.newPage());
  await same.page.goto('/w/class/week-1/take-home');
  await waitDialogOpen(same, 'duplicate-instance');
});
