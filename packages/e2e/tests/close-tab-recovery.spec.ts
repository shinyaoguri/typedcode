import { mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import {
  BOOT_TIMEOUT_MS,
  EditorApp,
  NEUTRAL_PATH,
  type ProofCheckpoint,
  appendToStoredTabContent,
  claimsRootAnchor,
  listZipEntries,
  readProofEvents,
  readProofJson,
  readUnprovenContents,
  readZipEntryText,
} from './helpers/app.js';
import { allPassed, runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * タブ閉じ復旧 (#130 回帰): ブラウザタブを閉じると sessionStorage は消えるが IndexedDB は
 * 残る。再訪時に SessionRecoveryDialog から「再開」した場合も sessionStartToken (ADR-0017)
 * が引き継がれ、アンカー済みセッションの proof が root 不一致にならず検証が pass する。
 * リロード復元 (sessionStorage 経路 = reload-recovery.spec) と対になる IndexedDB 経路のテスト。
 *
 * 検証は `--mode fast`: #130 の破綻は root (initial event chain hash) 不一致であり
 * PoSW 再計算とは無関係なので fast で検出できる (CI 時間の節約)。
 */
test('タブを閉じて復旧ダイアログから再開しても root アンカーが保持され検証が pass する', async ({ page, context }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();

  await app.typeCode('int a = 1;\n');
  await app.waitForSynced();

  // ブラウザタブを閉じる = sessionStorage 消滅・IndexedDB は残る。
  await page.close();

  // 再訪 (?reset なし)。sessionStorage が無いので SessionRecoveryDialog が出るはず。
  const page2 = await context.newPage();
  const app2 = new EditorApp(page2);
  await page2.goto('/casual');

  // この経路では復旧ダイアログの出現自体がテストの前提 (出なければ復旧経路を通っていない)。
  const resume = page2.locator('#session-resume-btn');
  await resume.waitFor({ state: 'visible', timeout: 15_000 });
  await resume.click();

  await page2.locator('.monaco-editor .view-lines').first().waitFor({ state: 'visible', timeout: BOOT_TIMEOUT_MS });
  await expect.poll(() => app2.eventCount(), { timeout: 30_000 }).toBeGreaterThan(0);

  // 復元されたエディタに前回の内容が残っている。
  expect(await app2.editorValue()).toContain('int a = 1;');

  // 復旧後にさらに打鍵してチェーンを伸ばし、export する。
  await app2.typeCode('int b = 2;\n');
  await app2.waitForSynced();
  const zipPath = await app2.exportAllTabs();

  // #130 の核心: アンカー済みセッションの token が IndexedDB 復旧をまたいで proof に残る。
  const proof = await readProofJson(zipPath);
  expect(claimsRootAnchor(proof), 'sessionStartToken must survive IndexedDB recovery').toBe(true);
  expect(proof.sessionStartToken, 'proof must carry the session start token').toBeTruthy();

  // チェーンは復旧をまたいでも valid (root 不一致なら fast でも即 fail する)。
  const result = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(allPassed(result.results)).toBe(true);

  // sessionResumed イベントが記録されている (復旧の痕跡)。
  const events = await readProofEvents(zipPath);
  expect(events.some((e) => e.type === 'sessionResumed')).toBe(true);
});

/**
 * #322: tabs レコードの currentHash が古い値に戻った状態 (定期保存と append の競合の産物) で
 * 再開しても、復元は events 末尾の hash からチェーンを続けるので検証が pass する。
 *
 * 書き換えは必ず**閉じた後**に、session DB を書かない入口 (`/`) の別ページから行う。閉じる前に
 * 書き換えると、閉じる時の visibility イベントの append が値を進めてしまい決定的にならない。
 */
test('tabs レコードの currentHash が古くても、再開後のチェーンは切れず検証が pass する (#322)', async ({
  page,
  context,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();

  await app.typeCode('int a = 1;\n');
  await app.waitForSynced();
  await page.close();

  // 同じ origin の、エディタを起動しないページから tabs レコードの currentHash を events 先頭の hash に巻き戻す。
  // append の位置は tabProgress にもあり (#627)、読み出しは同じ位置なら tabProgress を採るので、そちらも巻き戻す。
  const neutral = await context.newPage();
  await neutral.goto(NEUTRAL_PATH);
  const rewound = await neutral.evaluate(
    () =>
      new Promise<{ stale: string; last: string }>((resolve, reject) => {
        const open = indexedDB.open('typedcode-session');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(['tabs', 'tabProgress', 'events'], 'readwrite');
          const tabsReq = tx.objectStore('tabs').getAll();
          const progressReq = tx.objectStore('tabProgress').getAll();
          const eventsReq = tx.objectStore('events').getAll();
          tx.oncomplete = () => db.close();
          tx.onerror = () => reject(tx.error);
          let pending = 3;
          const done = () => {
            if (--pending > 0) return;
            const tab = (tabsReq.result as Array<{ currentHash: string }>)[0];
            const events = (eventsReq.result as Array<{ eventIndex: number; eventData: { hash: string } }>).sort(
              (a, b) => a.eventIndex - b.eventIndex
            );
            if (!tab || events.length < 2) {
              reject(new Error(`unexpected session DB: tabs=${tabsReq.result.length} events=${events.length}`));
              return;
            }
            const stale = events[0]!.eventData.hash;
            const last = events[events.length - 1]!.eventData.hash;
            tab.currentHash = stale;
            tx.objectStore('tabs').put(tab);
            for (const progress of progressReq.result as Array<{ currentHash: string }>) {
              progress.currentHash = stale;
              tx.objectStore('tabProgress').put(progress);
            }
            resolve({ stale, last });
          };
          tabsReq.onsuccess = done;
          progressReq.onsuccess = done;
          eventsReq.onsuccess = done;
        };
      })
  );
  expect(rewound.stale, 'precondition: the rewound hash must differ from the chain tail').not.toBe(rewound.last);
  await neutral.close();

  const page2 = await context.newPage();
  const app2 = new EditorApp(page2);
  await page2.goto('/casual');
  const resume = page2.locator('#session-resume-btn');
  await resume.waitFor({ state: 'visible', timeout: 15_000 });
  await resume.click();

  await page2.locator('.monaco-editor .view-lines').first().waitFor({ state: 'visible', timeout: BOOT_TIMEOUT_MS });
  await expect.poll(() => app2.eventCount(), { timeout: 30_000 }).toBeGreaterThan(0);
  expect(await app2.editorValue()).toContain('int a = 1;');

  await app2.typeCode('int b = 2;\n');
  await app2.waitForSynced();
  const zipPath = await app2.exportAllTabs();

  const result = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(allPassed(result.results)).toBe(true);
});

/**
 * #413: PoSW の処理待ちが残ったまま閉じた状態 (打鍵は tabs の content にだけ残り、チェーンに載っていない) を作る。
 * 打鍵して保存を待ってから閉じ、`/` の別ページから tabs の content の末尾に `PENDING_SUFFIX` を足す。
 * 返り値は書き換える前 (= チェーンの replay と一致する版) と後の content。
 */
const PENDING_SUFFIX = 'PENDING_EDIT();';

async function closeWithUnprovenEdit(page: Page, context: BrowserContext): Promise<{ before: string; after: string }> {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int a = 1;\n');
  await app.waitForSynced();
  await page.close();

  const neutral = await context.newPage();
  await neutral.goto(NEUTRAL_PATH);
  const rewritten = await appendToStoredTabContent(neutral, PENDING_SUFFIX);
  await neutral.close();
  return rewritten;
}

/** 新しいページで `/casual` を開き、復旧ダイアログから再開する */
async function resumeInNewPage(context: BrowserContext): Promise<EditorApp> {
  const page = await context.newPage();
  const app = new EditorApp(page);
  await page.goto('/casual');
  const resume = page.locator('#session-resume-btn');
  await resume.waitFor({ state: 'visible', timeout: 15_000 });
  await resume.click();
  await app.waitReady();
  return app;
}

const unprovenDialog = (page: Page) => page.locator('[data-dialog="unproven-content"]');

async function closeUnprovenDialog(page: Page): Promise<void> {
  await unprovenDialog(page).locator('.modal-footer .modal-btn-primary').click();
  await expect(unprovenDialog(page)).toHaveCount(0);
}

test('#413 処理待ちを残して閉じた後に再開すると、バッファは証明の版になり、元との差分を知らせ、そのまま export して検証が pass する', async ({
  page,
  context,
}) => {
  const { before, after } = await closeWithUnprovenEdit(page, context);
  const app = await resumeInNewPage(context);

  // バッファは replay 版 (書き換える前の content) で、足した末尾は入っていない
  const [tab] = (await app.snapshot()).tabs;
  expect(tab?.content).toBe(before);

  // 通知が出て、元 (after) と証明 (before) の文字数を出す。差 = 足した文字数
  const row = unprovenDialog(app.page).locator('.unproven-item');
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute('data-tab-id', tab!.id);
  await expect(row).toHaveAttribute('data-original-length', String(after.length));
  await expect(row).toHaveAttribute('data-chain-length', String(before.length));
  expect(after.length - before.length).toBe(PENDING_SUFFIX.length);

  await closeUnprovenDialog(app.page);

  // そのまま export すると verify-cli で PASS する (バッファが証明と一致している)
  const zipPath = await app.exportAllTabs();
  const result = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(allPassed(result.results)).toBe(true);
});

test('#413 通知から、元のコードとの差分を読み取り専用で開き、元のコードをダウンロードできる', async ({
  page,
  context,
}) => {
  const { after } = await closeWithUnprovenEdit(page, context);
  const app = await resumeInNewPage(context);
  const dialog = unprovenDialog(app.page);
  const [tab] = (await app.snapshot()).tabs;

  // 差分: 右 (modified) が元のコード。打っても内容が変わらない (読み取り専用)
  await dialog.locator('[data-action="show-diff"]').click();
  const diff = dialog.locator('.unproven-diff');
  await expect(diff).toHaveAttribute('data-diff-tab-id', tab!.id);
  // 削除行の view zone も .view-lines を持つので、本文の行 (line-delete でない方) を読む
  const modified = diff.locator('.monaco-diff-editor .editor.modified .view-lines:not(.line-delete)');
  await expect(modified).toContainText(PENDING_SUFFIX);
  await modified.click();
  await app.page.keyboard.type('ZZZ');
  await expect(modified).not.toContainText('ZZZ');
  // エディタの本体も変わっていない (差分の入力がバッファや記録に漏れない)
  expect((await app.snapshot()).tabs[0]?.content).toBe(tab!.content);

  // ダウンロード: 中身は書き換えた content (元のコード) と一致する
  const downloading = app.page.waitForEvent('download', { timeout: 30_000 });
  await dialog.locator('[data-action="download"]').click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/^UNPROVEN_/);
  const dest = join(mkdtempSync(join(tmpdir(), 'tc-e2e-unproven-')), download.suggestedFilename());
  await download.saveAs(dest);
  expect(await readFile(dest, 'utf8')).toBe(after);
});

test('#413 保全した元のコードは、打鍵を続けて保存しても、リロードしても上書きも削除もされず、救出 ZIP の src/ とは別の場所に入る', async ({
  page,
  context,
}) => {
  const { before, after } = await closeWithUnprovenEdit(page, context);
  const app = await resumeInNewPage(context);
  await closeUnprovenDialog(app.page);
  const [tab] = (await app.snapshot()).tabs;
  const preserved = [{ tabId: tab!.id, content: after, chainContentLength: before.length }];

  expect(await readUnprovenContents(app.page)).toEqual(preserved);

  // 打鍵を続けて保存する (tabs の content は新しい内容で put される)
  await app.typeCode('int b = 2;');
  await app.waitForSynced();
  expect(await readUnprovenContents(app.page)).toEqual(preserved);

  // リロード (sessionStorage からの復元)。replay は合うので通知は出し直さず、元のコードは残る
  await app.reloadAndResume();
  await expect(app.page.locator('html')).toHaveAttribute('data-app-state', 'ready');
  expect(await readUnprovenContents(app.page)).toEqual(preserved);
  expect(await app.openDialogs()).not.toContain('unproven-content');

  // 救出 ZIP: 元のコードは src/ とは別の場所 (unproven/) に入り、manifest に文字数が載る
  const downloading = app.page.waitForEvent('download', { timeout: 30_000 });
  await app.page.locator('#settings-btn').click();
  await app.page.locator('#rescue-download-btn').click();
  const rescue = await downloading;
  const zipPath = join(mkdtempSync(join(tmpdir(), 'tc-e2e-rescue-')), rescue.suggestedFilename());
  await rescue.saveAs(zipPath);

  const manifest = JSON.parse(await readZipEntryText(zipPath, 'rescue-manifest.json')) as {
    schema: string;
    tabs: {
      id: string;
      source: string;
      unprovenContents: { path: string; originalLength: number; chainContentLength: number }[];
    }[];
  };
  expect(manifest.schema).toBe('typedcode-rescue/2');
  const [rescuedTab] = manifest.tabs;
  expect(rescuedTab?.unprovenContents).toEqual([
    { path: expect.stringMatching(/^unproven\//), originalLength: after.length, chainContentLength: before.length },
  ]);
  const unprovenPath = rescuedTab!.unprovenContents[0]!.path;
  expect(await listZipEntries(zipPath)).toContain(unprovenPath);
  expect(await readZipEntryText(zipPath, unprovenPath)).toBe(after);
  expect(await readZipEntryText(zipPath, rescuedTab!.source)).toContain('int b = 2;');
});

/**
 * #654: export で作った最終 checkpoint とその署名は、イベントの記録を伴わないので以前は IndexedDB に
 * 届かなかった。export の後に打鍵せず閉じて再開すると署名前の checkpoints で復元され、次の
 * checkpoint をサーバ側の既存 index で送って 409 CHECKPOINT_CONFLICT になり、以後そのタブは
 * 署名されなかった。再開後の export でも 409 が出ず、最後の checkpoint が署名を持つことを見る。
 */
test('#654 export の後に打鍵せず閉じて再開しても、署名が 409 で衝突せず、次の export の最後の checkpoint が署名を持つ', async ({
  page,
  context,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();

  // 1 回目の export。最終 checkpoint の署名 (200) が返るのを待つ
  const signed = page.waitForResponse((res) => res.url().includes('/api/checkpoint/sign') && res.status() === 200, {
    timeout: 60_000,
  });
  await app.exportAllTabs();
  await signed;
  await app.waitForSynced();

  // 打鍵せずに閉じて、同じ context で開き直して再開する
  await page.close();
  const page2 = await context.newPage();
  const app2 = new EditorApp(page2);
  const signStatuses: number[] = [];
  page2.on('response', (res) => {
    if (res.url().includes('/api/checkpoint/sign')) signStatuses.push(res.status());
  });
  await page2.goto('/casual');
  const resume = page2.locator('#session-resume-btn');
  await resume.waitFor({ state: 'visible', timeout: 15_000 });
  await resume.click();
  await page2.locator('.monaco-editor .view-lines').first().waitFor({ state: 'visible', timeout: BOOT_TIMEOUT_MS });
  await expect.poll(() => app2.eventCount(), { timeout: 30_000 }).toBeGreaterThan(0);

  const zipPath = await app2.exportAllTabs();

  expect(signStatuses, 'no checkpoint signing conflicts after resume').not.toContain(409);
  const proof = (await readProofJson(zipPath)) as { checkpoints?: ProofCheckpoint[] };
  const last = (proof.checkpoints ?? []).at(-1);
  expect(last?.signature, 'the final checkpoint after resume carries a signature').toBeTruthy();

  const result = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(allPassed(result.results)).toBe(true);
});

/**
 * 閉じたセッションの session DB を、版 3 (tabProgress を足す前。#627) の形に作り直す。`page` は session DB を
 * 開かないページ。行は全部 (tabProgress を除く) そのまま書き戻し、tabs 行の currentHash は、版 3 の
 * appendEvent が書いたはずの位置ではなく events 先頭の hash に巻き戻す (#322: 末尾のイベントを正とするか)。
 * 返り値は作り直した後の版と、巻き戻した hash・events 末尾の hash。
 */
function rebuildSessionDbAsVersion3(page: Page): Promise<{ version: number; stale: string; last: string }> {
  return page.evaluate(
    () =>
      new Promise<{ version: number; stale: string; last: string }>((resolve, reject) => {
        const DB = 'typedcode-session';
        const fail = (message: string) => reject(new Error(message));
        const open = indexedDB.open(DB);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const current = open.result;
          const names = Array.from(current.objectStoreNames).filter((n) => n !== 'tabProgress');
          const tx = current.transaction(names, 'readonly');
          const rows: Record<string, unknown[]> = {};
          for (const name of names) {
            const req = tx.objectStore(name).getAll();
            req.onsuccess = () => {
              rows[name] = req.result;
            };
          }
          tx.onerror = () => reject(tx.error);
          tx.oncomplete = () => {
            current.close();
            type Ev = { tabId: string; eventIndex: number; eventData: { hash: string } };
            const events = (rows.events as Ev[]).sort((a, b) => a.eventIndex - b.eventIndex);
            const tabs = rows.tabs as { currentHash: string }[];
            if (tabs.length !== 1 || events.length < 2) {
              return fail(`unexpected session DB: tabs=${tabs.length} events=${events.length}`);
            }
            const stale = events[0]!.eventData.hash;
            const last = events.at(-1)!.eventData.hash;
            tabs[0]!.currentHash = stale;

            const deleting = indexedDB.deleteDatabase(DB);
            deleting.onblocked = () => fail('deleteDatabase was blocked (an editor page still holds the DB)');
            deleting.onerror = () => reject(deleting.error);
            deleting.onsuccess = () => {
              const legacy = indexedDB.open(DB, 3);
              legacy.onerror = () => reject(legacy.error);
              // 版 3 の SessionStorageService.createObjectStores と同じストアと index
              legacy.onupgradeneeded = () => {
                const db = legacy.result;
                const sessions = db.createObjectStore('sessions', { keyPath: 'sessionId' });
                sessions.createIndex('createdAt', 'createdAt', { unique: false });
                sessions.createIndex('isActive', 'isActive', { unique: false });
                const t = db.createObjectStore('tabs', { keyPath: 'id' });
                t.createIndex('sessionId', 'sessionId', { unique: false });
                t.createIndex('lastModifiedAt', 'lastModifiedAt', { unique: false });
                const e = db.createObjectStore('events', { keyPath: 'id', autoIncrement: true });
                e.createIndex('tabId', 'tabId', { unique: false });
                e.createIndex('sessionId', 'sessionId', { unique: false });
                e.createIndex('tabId_eventIndex', ['tabId', 'eventIndex'], { unique: true });
                e.createIndex('writtenAt', 'writtenAt', { unique: false });
                const sw = db.createObjectStore('tabSwitches', { keyPath: 'id', autoIncrement: true });
                sw.createIndex('sessionId', 'sessionId', { unique: false });
                sw.createIndex('timestamp', 'switchEvent.timestamp', { unique: false });
                const shots = db.createObjectStore('screenshots', { keyPath: 'id' });
                shots.createIndex('sessionId', 'sessionId', { unique: false });
                shots.createIndex('timestamp', 'timestamp', { unique: false });
                shots.createIndex('eventSequence', 'eventSequence', { unique: false });
                const unproven = db.createObjectStore('unprovenContents', { keyPath: 'id', autoIncrement: true });
                unproven.createIndex('tabId', 'tabId', { unique: false });
              };
              legacy.onsuccess = () => {
                const db = legacy.result;
                const write = db.transaction(names, 'readwrite');
                for (const name of names) {
                  for (const row of rows[name] ?? []) write.objectStore(name).put(row);
                }
                write.onerror = () => reject(write.error);
                write.oncomplete = () => {
                  const version = db.version;
                  db.close();
                  resolve({ version, stale, last });
                };
              };
            };
          };
        };
      })
  );
}

/** session DB の今の版 (開いているエディタのページから呼ぶ) */
function sessionDbVersion(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('typedcode-session');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const version = open.result.version;
          open.result.close();
          resolve(version);
        };
      })
  );
}

/**
 * #627: append の位置を tabs 行から tabProgress に分けた (DB の版 3 → 4)。版 3 のまま残っている session DB
 * (tabProgress が無く、tabs 行の currentHash が末尾より古い) から再開しても、upgrade の後に元のコードと
 * チェーンが戻り、末尾のイベントからチェーンが続いて検証が pass し、救出 ZIP も今の内容で出る。
 */
test('#627 版 3 の session DB から再開しても、末尾のイベントからチェーンが続いて検証が pass し、救出もできる', async ({
  page,
  context,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int a = 1;\n');
  await app.waitForSynced();
  await page.close();

  const neutral = await context.newPage();
  await neutral.goto(NEUTRAL_PATH);
  const legacy = await rebuildSessionDbAsVersion3(neutral);
  await neutral.close();
  expect(legacy.version, 'precondition: the session DB is back at version 3').toBe(3);
  expect(legacy.stale, 'precondition: the tab row hash differs from the chain tail').not.toBe(legacy.last);

  const app2 = await resumeInNewPage(context);
  expect(await sessionDbVersion(app2.page), 'the resumed editor upgraded the session DB').toBe(4);
  expect(await app2.editorValue()).toContain('int a = 1;');

  await app2.typeCode('int b = 2;\n');
  await app2.waitForSynced();
  const zipPath = await app2.exportAllTabs();
  const result = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(allPassed(result.results)).toBe(true);

  const downloading = app2.page.waitForEvent('download', { timeout: 30_000 });
  await app2.page.locator('#settings-btn').click();
  await app2.page.locator('#rescue-download-btn').click();
  const rescue = await downloading;
  const rescuePath = join(mkdtempSync(join(tmpdir(), 'tc-e2e-rescue-')), rescue.suggestedFilename());
  await rescue.saveAs(rescuePath);
  const manifest = JSON.parse(await readZipEntryText(rescuePath, 'rescue-manifest.json')) as {
    tabs: { source: string }[];
  };
  const [tab] = (await app2.snapshot()).tabs;
  expect(tab?.content).toContain('int b = 2;');
  expect(await readZipEntryText(rescuePath, manifest.tabs[0]!.source)).toBe(tab!.content);
});
