import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { type Download, expect, type Page, test } from '@playwright/test';
import {
  appendToEditor,
  documentState,
  editorGroup,
  examField,
  examForm,
  exportEntry,
  exportReasons,
  exportView,
  openAuthorFolder,
  openExamSettings,
  openExistingFolder,
  openExportView,
  readFolderFile,
  saveAllDocuments,
  TWO_PROBLEMS,
  waitForAuthorHook,
} from './helpers/author.js';
import { refetch } from './helpers/refetch.js';
import { CLASS_POLICIES } from './helpers/scenario.js';

/**
 * 作問画面の配布のビューと、試験の設定に書く条件 (#1445 / ADR-1445)。
 *
 * 条件の 1 つずつの値と案内は author-exam-input.spec.ts、授業の配布物を受け取った側は class-typing-assist.spec.ts が見る。
 * ここは、設定した条件がファイルに残って配布物まで届くこと・書き出せない理由を押す前から出すこと・秘密鍵と監督コードを
 * どこにも残さないこと・受験者が開けない試験 (登録簿に無い鍵) を知らせることを見る。
 */

const FOLDER = 'e2e-1445';
const EXAM = '期末.exam.yaml';
const CLASS = '第7回.exam.yaml';
const EXAM_TEXT = 'format: tc-exam/1\nexamId: final\nkind: exam\nlanguages: [c]\nproblems: [p1.problem.yaml]\n';
const CLASS_TEXT =
  'format: tc-exam/1\n# 第 7 回の演習\nexamId: week-7\nkind: class\nlanguages: [c]\nproblems: [p1.problem.yaml, p2.problem.yaml]\n';

const buildButton = (page: Page) => page.locator('#author-build-btn');
const focused = (page: Page) => page.locator(':focus');

async function freshPrivateJwk(): Promise<JsonWebKey> {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return webcrypto.subtle.exportKey('jwk', pair.privateKey);
}

/** 作問画面が読む出題者鍵の登録簿を、この鍵だけが入ったものにする (手元の `localKeys.ts` の中身に左右されない) */
async function registerOnly(page: Page, keyId: string, { kty, crv, x, y }: JsonWebKey): Promise<void> {
  const entry = {
    keyId,
    algorithm: 'ECDSA-P256',
    publicKeyJwk: { kty, crv, x, y },
    status: 'active',
    validFrom: '2026-01-01T00:00:00.000Z',
  };
  await page.route('**/examAuthorityKeys/localKeys.ts*', async (route) => {
    await route.fulfill({
      response: await refetch(route),
      body: `export const LOCAL_EXAM_AUTHORITY_KEYS = ${JSON.stringify([entry])};`,
    });
  });
}

async function readDownload(download: Download): Promise<Record<string, unknown>> {
  const path = test.info().outputPath(download.suggestedFilename());
  await download.saveAs(path);
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

test('/author: 試験の設定で決めた出題順・実施のしかた・補助が、開き直しても残り、書き出した配布物に入る', async ({
  page,
}) => {
  await openAuthorFolder(page, FOLDER, { ...TWO_PROBLEMS, [CLASS]: CLASS_TEXT });
  await openExamSettings(page, CLASS);
  await examForm(page).locator('[data-exam-problem="p2.problem.yaml"] [data-action="move-up"]').click();
  await examField(page, 'class-policy').selectOption('take-home');
  await examField(page, 'assist').selectOption('specified');
  await page.locator('[data-assist="completion"]').uncheck();
  await saveAllDocuments(page);

  // 読み直した画面が、ファイルから同じ設定を出す
  await page.reload();
  await waitForAuthorHook(page);
  await openExistingFolder(page, FOLDER);
  await openExamSettings(page, CLASS);
  await expect(examField(page, 'class-policy')).toHaveValue('take-home');
  await expect(examField(page, 'assist')).toHaveValue('specified');
  await expect(page.locator('[data-assist="completion"]')).not.toBeChecked();
  await expect(page.locator('[data-assist="brackets"]')).toBeChecked();
  expect(await readFolderFile(page, FOLDER, CLASS)).toContain('# 第 7 回の演習');

  await examForm(page).locator('[data-action="open-export"]').click();
  await expect(exportView(page)).toHaveAttribute('data-export-target', CLASS);
  await expect(exportReasons(page)).toHaveCount(0);
  const [download] = await Promise.all([page.waitForEvent('download'), buildButton(page).click()]);
  const file = await readDownload(download);
  const { problems } = file.bundle as { problems: { problemId: string }[] };
  expect([file.policy, file.assist, problems.map(({ problemId }) => problemId)]).toEqual([
    CLASS_POLICIES.takeHome,
    { completion: false, brackets: true, indent: true },
    ['p2', 'p1'],
  ]);
});

test('/author: 書き出せない理由を、問題の名前つきで押す前から出し、直すと消える', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, {
    ...TWO_PROBLEMS,
    'p2.problem.yaml': 'format: tc-problem/1\nid: p2\ntitle: 合計\nstatement: p2.md\nstarter: lost.c',
    [CLASS]: CLASS_TEXT,
  });
  await openExportView(page);
  await expect(exportEntry(page, CLASS)).toHaveAttribute('data-blocked', 'true');
  await expect(exportReasons(page)).toHaveCount(2);
  const missing = exportReasons(page, 'missing-file');
  await expect(missing).toContainText('合計');
  await expect(missing).toContainText('lost.c');

  // 問題の理由を押すと、直す問題定義が開く。直すと、保存するまでは未保存が理由に変わる
  await missing.click();
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', 'p2.problem.yaml');
  await appendToEditor(page, '');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await documentState(page, 'p2.problem.yaml'))?.text).not.toContain('lost.c');
  await expect(exportReasons(page, 'dirty')).toHaveCount(1);
  await exportView(page).locator('[data-action="save-all"]').click();
  await expect(missing).toHaveCount(0);
  await expect(exportReasons(page)).toHaveCount(1);

  // 実施のしかたの理由を押すと、試験の設定のその節が開く
  await exportReasons(page, 'no-policy').click();
  await expect(examForm(page).locator('[data-exam-section="policy"] > h3')).toBeFocused();
  await examField(page, 'class-policy').selectOption('classroom');
  await exportView(page).locator('[data-action="save-all"]').click();
  await expect(exportReasons(page)).toHaveCount(0);
  await expect(exportEntry(page, CLASS)).not.toHaveAttribute('data-blocked', 'true');
  const [download] = await Promise.all([page.waitForEvent('download'), buildButton(page).click()]);
  expect(download.suggestedFilename()).toBe('week-7.tcclass');
});

test('/author: 監督コードと署名鍵の欄は、配布のビューで試験を選んでいる間だけ出る', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, { ...TWO_PROBLEMS, [EXAM]: EXAM_TEXT, [CLASS]: CLASS_TEXT });
  const secrets = page.locator('#author-token, #author-keyid, #author-jwk');
  await openExamSettings(page, EXAM);
  await expect(examForm(page).locator('[data-exam-section="basic"]')).toBeVisible();
  await expect(secrets.filter({ visible: true })).toHaveCount(0);

  await openExportView(page);
  await exportEntry(page, EXAM).click();
  await expect(secrets.filter({ visible: true })).toHaveCount(3);
  await exportEntry(page, CLASS).click();
  await expect(buildButton(page)).toHaveAttribute('data-kind', 'class');
  await expect(secrets.filter({ visible: true })).toHaveCount(0);
});

test('/author: 登録簿に無い鍵では、受験者が開けないことを書き出す前と後に知らせ、登録済みの鍵では知らせない (#1664)', async ({
  page,
}) => {
  const jwk = await freshPrivateJwk();
  await registerOnly(page, 'exam-e2e-registered', jwk);
  await openAuthorFolder(page, FOLDER, { ...TWO_PROBLEMS, [EXAM]: EXAM_TEXT });
  await openExportView(page);
  const before = page.locator('[data-note="key-unregistered"]');
  const after = page.locator('#author-result-overlay [data-key-trust]');
  await page.locator('#author-jwk').fill(JSON.stringify(jwk));
  await expect(before).toBeHidden();

  // 打ち間違えた keyId。書き出しは止めない
  await page.locator('#author-keyid').fill('exam-e2e-registerd');
  await expect(before).toBeVisible();
  await Promise.all([page.waitForEvent('download'), buildButton(page).click()]);
  await expect(after).toHaveAttribute('data-key-trust', 'unregistered');
  await page.locator('#author-result-close').click();

  await page.locator('#author-keyid').fill('exam-e2e-registered');
  await expect(before).toBeHidden();
  await Promise.all([page.waitForEvent('download'), buildButton(page).click()]);
  await expect(page.locator('#author-result-overlay')).toBeVisible();
  await expect(after).toHaveCount(0);
});

/** ページが残せる場所の中身: OPFS の全ファイル・IndexedDB の全レコード・localStorage・URL・HTML (data 属性) */
function persisted(page: Page): Promise<{ files: string; records: string; local: string; url: string; html: string }> {
  return page.evaluate(async () => {
    const files: string[] = [];
    const walk = async (dir: FileSystemDirectoryHandle): Promise<void> => {
      for await (const handle of dir.values()) {
        if (handle.kind === 'directory') await walk(handle);
        else files.push(`${handle.name}\n${await (await handle.getFile()).text()}`);
      }
    };
    await walk(await navigator.storage.getDirectory());

    const done = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const records: string[] = [];
    for (const { name } of await indexedDB.databases()) {
      const db = await done(indexedDB.open(name!));
      for (const store of db.objectStoreNames) {
        const all = db.transaction(store).objectStore(store);
        records.push(`${name}/${store}: ${JSON.stringify([await done(all.getAllKeys()), await done(all.getAll())])}`);
      }
      db.close();
    }
    return {
      files: files.join('\n'),
      records: records.join('\n'),
      local: JSON.stringify({ ...localStorage }),
      url: location.href,
      html: document.documentElement.outerHTML,
    };
  });
}

test('/author: 書き出した後の教材フォルダ・IndexedDB・localStorage・URL・属性・コンソールに、秘密鍵と監督コードが無い', async ({
  page,
}) => {
  const logged: string[] = [];
  page.on('console', (message) => logged.push(message.text()));
  await openAuthorFolder(page, FOLDER, { ...TWO_PROBLEMS, [EXAM]: EXAM_TEXT });
  await page.evaluate(() => localStorage.setItem('typedcode-theme', 'dark'));
  await openExportView(page);
  await expect(page.locator('#author-token')).not.toHaveValue('');
  const code = await page.locator('#author-token').inputValue();
  const jwk = await freshPrivateJwk();
  await page.locator('#author-keyid').fill('exam-e2e-1445');
  await page.locator('#author-jwk').fill(JSON.stringify(jwk));
  const [download] = await Promise.all([page.waitForEvent('download'), buildButton(page).click()]);
  expect(JSON.stringify(await readDownload(download))).not.toContain(code);
  await page.locator('#author-result-close').click();
  await expect(page.locator('#author-result-overlay')).toHaveCount(0);

  const places = { ...(await persisted(page)), console: logged.join('\n') };
  // 見る場所を実際に読めている (教材のファイル・覚えたフォルダ・テーマ)
  expect(places.files).toContain('examId: final');
  expect(places.records).not.toBe('');
  expect(places.local).toContain('typedcode-theme');
  const secrets = [jwk.d!, code, code.replaceAll('-', '')];
  for (const [place, text] of Object.entries(places)) {
    expect(
      secrets.some((secret) => text.includes(secret)),
      place
    ).toBe(false);
  }
});

test('/author: フォルダを開いた後、キーボードだけで試験を選んで書き出せる', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, {
    ...TWO_PROBLEMS,
    [EXAM]: EXAM_TEXT,
    '追試.exam.yaml': EXAM_TEXT.replace('final', 'makeup'),
  });
  const tabTo = async (selector: string) => {
    for (let presses = 0; presses < 40; presses += 1) {
      if (await focused(page).evaluateAll((nodes, selector) => nodes.some((node) => node.matches(selector)), selector))
        return;
      await page.keyboard.press('Tab');
    }
    throw new Error(`Tab does not reach ${selector}`);
  };
  await tabTo('[data-action="view-export"]');
  await page.keyboard.press('Enter');
  await expect(exportView(page)).toBeVisible();
  await expect(exportView(page)).toHaveAttribute('data-export-target', EXAM);

  await tabTo('[data-export-path]');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(exportView(page)).toHaveAttribute('data-export-target', '追試.exam.yaml');

  await tabTo('#author-keyid');
  await page.keyboard.type('exam-e2e-1445');
  await tabTo('#author-jwk');
  await page.keyboard.insertText(JSON.stringify(await freshPrivateJwk()));
  await tabTo('#author-build-btn');
  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
  expect(download.suggestedFilename()).toBe('makeup.tcexam');

  // 結果の画面へフォーカスが入り、Esc で閉じると、書き出すボタンへ戻る
  await expect(page.locator('#author-result-overlay :focus')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('#author-result-overlay')).toHaveCount(0);
  await expect(buildButton(page)).toBeFocused();
});
