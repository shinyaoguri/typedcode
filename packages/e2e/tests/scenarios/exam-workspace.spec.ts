import { readFileSync, writeFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { EditorApp, NEUTRAL_PATH } from '../helpers/app.js';
import { loadExamFixture, type ExamFixture } from '../helpers/examFixture.js';
import { answerScreenShareIfAsked, waitDialogOpen, waitResumed } from '../helpers/scenario.js';
import { runVerifyCli } from '../helpers/verifyCli.js';

/**
 * #889 / ADR-0063: 試験の問題パッケージ (`.tcexam`) は、examId と variant の組ごとの作業スペース
 * (`/w/exam/<examId>[/<variant>]`) で開く。`/exam` はファイルを選ばせて署名を確かめ、封印されたまま作業スペースへ渡す。
 * 監督コードの入力・封印の解除・root の束縛は作業スペースのゲートで行う。
 *
 * - 別の試験を開いても前の試験の復旧は出ず、戻ると続きがある。proof はそれぞれの問題パッケージに束縛される
 * - 作業スペースより前の版で始めた試験 (`typedcode-session-exam`) は、`/exam` から今までどおり再開できる
 * - ゲートでも受験中でも、リロードで同じ試験に戻る
 *
 * 別の試験のファイルへの選び直し・署名が合わない / 保存できないときに移らないこと・監督コードを保存しないこと
 * (ゲートでリロードしても解錠するまで保存されない) も見る。
 */

const EXAM_URL = /\/w\/exam\/e2e-exam$/;
const OTHER_URL = /\/w\/exam\/e2e-exam-other$/;

/** fixture が無いときの扱い (CI は配線の壊れなので落とし、手元は skip) */
function requireFixture(): ExamFixture {
  const fixture = loadExamFixture();
  if (fixture) return fixture;
  if (process.env.CI) throw new Error('exam fixture is missing: `npm run setup -w @typedcode/e2e` did not generate it');
  test.skip(true, 'exam fixture 未生成 (npm run setup -w @typedcode/e2e で作る)');
  throw new Error('unreachable');
}

/** 内容のあるタブの控え (id・ファイル名・中身) */
async function tabState(app: EditorApp) {
  return (await app.snapshot()).tabs.map((t) => ({ id: t.id, filename: t.filename, content: t.content }));
}

/** 提出する ZIP が `packagePath` の問題パッケージに束縛されていて、検証を通るか */
function verifiesAgainst(zipPath: string, packagePath: string): boolean {
  const result = runVerifyCli(zipPath, ['--mode', 'fast', '--exam-package', packagePath], { examAuthorityKeys: true });
  return result.passed && /Binding:\s+PASS/.test(result.stdout);
}

/** 受験を終えてブラウザのタブを閉じ、後で同じブラウザの新しいタブで開く */
async function openNewTab(app: EditorApp): Promise<EditorApp> {
  await app.waitForSynced();
  const next = new EditorApp(await app.page.context().newPage());
  await app.page.close();
  return next;
}

/** この試験の作業スペースか入口を開き、復旧のダイアログが出るまで待つ (画面共有の選択が先に出る) */
async function openUntilRecovery(app: EditorApp, path: string): Promise<void> {
  await app.page.goto(path);
  await app.answerScreenShareChoice('share');
  await waitDialogOpen(app, 'session-recovery');
}

/** 受け渡しのキーが sessionStorage に残っているか (URL・保存領域の検査と同じく、キーの名前で見る) */
const pendingKeys = (page: Page) =>
  page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.startsWith('typedcode-pending-exam-package')));

test('examId の違う 2 つの試験を続けて受けても復旧は混ざらず、それぞれの proof が自分の問題パッケージで verify され、1 つ目に戻ると続きがある', async ({
  page,
}) => {
  const fixture = requireFixture();
  const first = new EditorApp(page);
  await first.openExam(fixture.packagePath);
  await expect(page).toHaveURL(EXAM_URL);
  await first.unlockExam(fixture.code);
  await first.typeCode('int first;\n');
  await first.waitForSynced();
  const firstZip = await first.exportViaLogButton();
  const firstTabs = await tabState(first);

  // 2 つ目: 入口はファイルを選ぶ段から始まり (復旧を聞かない)、作業スペースも復旧を挟まず解錠のゲートになる
  const second = await openNewTab(first);
  await second.openExam(fixture.otherPackagePath);
  await expect(second.page).toHaveURL(OTHER_URL);
  expect(await second.openDialogs()).toEqual(['exam-gate']);
  await second.unlockExam(fixture.code);
  expect((await tabState(second)).map((t) => t.content)).toEqual([fixture.starter]);
  await second.typeCode('int second;\n');
  await second.waitForSynced();
  const secondZip = await second.exportViaLogButton();

  expect(verifiesAgainst(firstZip, fixture.packagePath)).toBe(true);
  expect(verifiesAgainst(secondZip, fixture.otherPackagePath)).toBe(true);
  expect(verifiesAgainst(secondZip, fixture.packagePath), '2 つ目は 1 つ目の問題パッケージには束縛されない').toBe(
    false
  );

  const back = await openNewTab(second);
  await openUntilRecovery(back, '/w/exam/e2e-exam');
  await waitResumed(back);
  expect(await tabState(back)).toEqual(firstTabs);
  await back.expectConsistent();
});

test('受験中にリロードすると同じ作業スペースの同じタブに戻り、続けて書いた proof が束縛まで verify される', async ({
  page,
}) => {
  const fixture = requireFixture();
  const app = new EditorApp(page);
  await app.openExam(fixture.packagePath);
  await app.unlockExam(fixture.code);
  await app.typeCode('int before;\n');
  await app.waitForSynced();
  const before = await tabState(app);
  const eventsBefore = await app.eventCount();

  await page.reload();
  await answerScreenShareIfAsked(app);
  await waitResumed(app);

  await expect(page).toHaveURL(EXAM_URL);
  expect(await tabState(app)).toEqual(before);
  await expect(page.locator('#problem-panel')).toHaveAttribute('data-open', 'true');
  await app.typeCode('int after;\n');
  await app.waitForSynced();
  expect(await app.eventCount()).toBeGreaterThan(eventsBefore);
  expect(verifiesAgainst(await app.exportViaLogButton(), fixture.packagePath)).toBe(true);
  await app.expectConsistent();
});

test('ゲートでリロードしても選んだファイルは読み込まれたままで、解錠するまで監督コードも問題文も保存されず、開くと受け渡しは消える', async ({
  page,
}) => {
  const fixture = requireFixture();
  const app = new EditorApp(page);
  await app.openExam(fixture.packagePath);
  expect(await pendingKeys(page)).toEqual(['typedcode-pending-exam-package-w:exam:e2e-exam']);

  // 監督コードを入れたところでリロードする (離脱の保存も走る)
  await page.locator('#exam-gate-code').fill(fixture.code);
  await expect(page.locator('#exam-gate-start')).toBeEnabled();
  await page.reload();
  await app.answerScreenShareChoice('share');
  await app.waitExamGateStep('unlock');
  await expect(page.locator('#exam-gate-dropzone')).toHaveClass(/has-file/);

  const saved = await page.evaluate(() => JSON.stringify([location.href, { ...sessionStorage }, { ...localStorage }]));
  expect(saved, 'the sealed file itself is stored').toContain('exam-package');
  expect(saved).not.toContain(fixture.code);
  expect(saved).not.toContain(fixture.starter.trim());

  await app.unlockExam(fixture.code);
  expect(await pendingKeys(page)).toEqual([]);
  expect(page.url()).not.toContain(fixture.code);
});

test('作業スペースのゲートで別の試験のファイルを選ぶと、その試験の作業スペースへ移って解錠できる', async ({ page }) => {
  const fixture = requireFixture();
  const app = new EditorApp(page);
  await app.openExam(fixture.packagePath);

  await app.chooseExamPackage(fixture.otherPackagePath);
  await expect(page).toHaveURL(OTHER_URL);
  await expect(page.locator('#exam-gate-dropzone')).toHaveClass(/has-file/);
  await app.unlockExam(fixture.code);
  await app.typeCode('int x;\n');
  await app.waitForSynced();
  expect(verifiesAgainst(await app.exportViaLogButton(), fixture.otherPackagePath)).toBe(true);
});

test('作業スペースの URL を直接開くと、ゲートでファイルを選んでその場で解錠できる', async ({ page }) => {
  const fixture = requireFixture();
  const app = new EditorApp(page);
  await app.openExamEntry();
  await page.goto('/w/exam/e2e-exam');
  await app.answerScreenShareChoice('share');
  await app.waitExamGateStep('unlock');
  await expect(page.locator('#exam-gate-start')).toBeDisabled();

  await page.locator('#exam-gate-file').setInputFiles(fixture.packagePath);
  await expect(page.locator('#exam-gate-dropzone')).toHaveClass(/has-file/);
  await expect(page).toHaveURL(EXAM_URL);
  await app.unlockExam(fixture.code);
  expect((await tabState(app)).map((t) => t.filename)).toEqual(['main.c']);
});

test('署名を確かめられないファイルと legacy の .tcexam では入口から移らず、理由を出して何も渡さない', async ({
  page,
}) => {
  const fixture = requireFixture();
  const tampered = test.info().outputPath('tampered.tcexam');
  const file = JSON.parse(readFileSync(fixture.packagePath, 'utf8')) as Record<string, unknown>;
  writeFileSync(tampered, JSON.stringify({ ...file, deadline: '2999-01-01T00:00:00.000Z' }));
  const app = new EditorApp(page);
  await app.openExamEntry();

  for (const [path, reason] of [
    [tampered, 'untrusted'],
    [fixture.legacyPackagePath, 'legacy-format'],
  ] as const) {
    await page.locator('#exam-gate-file').setInputFiles(path);
    await expect(page.locator('#exam-gate-error')).toHaveAttribute('data-reason', reason);
    await expect(page).toHaveURL(/\/exam$/);
    expect(await pendingKeys(page)).toEqual([]);
  }

  // 断られた後でも、正しいファイルを選び直せば進める
  await app.chooseExamPackage(fixture.packagePath);
  await expect(page).toHaveURL(EXAM_URL);
});

test('問題パッケージをブラウザに保存できないときは移らずに知らせ、保存できるようになれば同じファイルで進める', async ({
  page,
}) => {
  const fixture = requireFixture();
  const app = new EditorApp(page);
  await app.openExamEntry();
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    (window as unknown as { __tcRestoreStorage: () => void }).__tcRestoreStorage = () => {
      Storage.prototype.setItem = setItem;
    };
    Storage.prototype.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
  });

  await page.locator('#exam-gate-file').setInputFiles(fixture.packagePath);
  await expect(page.locator('#exam-gate-error')).toHaveAttribute('data-reason', 'move-failed');
  await expect(page).toHaveURL(/\/exam$/);

  await page.evaluate(() => (window as unknown as { __tcRestoreStorage: () => void }).__tcRestoreStorage());
  await app.chooseExamPackage(fixture.packagePath);
  await expect(page).toHaveURL(EXAM_URL);
});

test('封印し直した同じ試験のファイルで前の記録を再開すると、内容が違うと知らせ、proof は元の問題パッケージに束縛されたまま続く', async ({
  page,
}) => {
  const fixture = requireFixture();
  const first = new EditorApp(page);
  await first.openExam(fixture.packagePath);
  await first.unlockExam(fixture.code);
  await first.typeCode('int kept;\n');
  await first.waitForSynced();
  const before = await tabState(first);

  const app = await openNewTab(first);
  await app.openExamEntry();
  await app.page.locator('#exam-gate-file').setInputFiles(fixture.revisedPackagePath);
  await app.page.waitForURL(EXAM_URL);
  await app.answerScreenShareChoice('share');
  await waitDialogOpen(app, 'session-recovery');
  await waitResumed(app);
  await expect(app.page.locator('#block-notification')).toHaveAttribute('data-notice', 'exam-package-changed');
  expect(await tabState(app)).toEqual(before);
  expect(await pendingKeys(app.page)).toEqual([]);

  await app.typeCode('int more;\n');
  await app.waitForSynced();
  const zipPath = await app.exportViaLogButton();
  expect(verifiesAgainst(zipPath, fixture.packagePath)).toBe(true);
  expect(verifiesAgainst(zipPath, fixture.revisedPackagePath)).toBe(false);
});

/**
 * 作業スペースより前の版で受けていた試験を用意する: いまの版で記録した試験の保存領域を、前の版が使っていた名前
 * (`typedcode-session-exam` と `…-exam`) へ名前だけ移す。保存の形式は前の版と同じで、違うのは名前だけ。
 */
async function moveToFormerNames(page: Page): Promise<void> {
  await page.goto(NEUTRAL_PATH);
  await page.evaluate(async () => {
    const FROM = '-w:exam:e2e-exam';
    const TO = '-exam';
    const done = <T>(req: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    const source = await done(indexedDB.open(`typedcode-session${FROM}`));
    const opening = indexedDB.open(`typedcode-session${TO}`, source.version);
    opening.onupgradeneeded = () => {
      for (const name of source.objectStoreNames) {
        const from = source.transaction(name).objectStore(name);
        const { keyPath, autoIncrement } = from;
        const to = opening.result.createObjectStore(name, { ...(keyPath === null ? {} : { keyPath }), autoIncrement });
        for (const indexName of from.indexNames) {
          const index = from.index(indexName);
          to.createIndex(indexName, index.keyPath, { unique: index.unique, multiEntry: index.multiEntry });
        }
      }
    };
    const target = await done(opening);
    for (const name of source.objectStoreNames) {
      const from = source.transaction(name).objectStore(name);
      const [keys, values] = await Promise.all([done(from.getAllKeys()), done(from.getAll())]);
      const to = target.transaction(name, 'readwrite').objectStore(name);
      await Promise.all(values.map((value, i) => done(to.keyPath === null ? to.put(value, keys[i]) : to.put(value))));
    }
    source.close();
    target.close();
    await done(indexedDB.deleteDatabase(`typedcode-session${FROM}`));
    for (const storage of [localStorage, sessionStorage]) {
      for (const key of Object.keys(storage).filter((name) => name.endsWith(FROM))) {
        storage.setItem(key.slice(0, -FROM.length) + TO, storage.getItem(key)!);
        storage.removeItem(key);
      }
    }
  });
}

/** 前の版で受けていた試験が残っているブラウザの、新しいタブ */
async function openBrowserWithFormerExam(page: Page, fixture: ExamFixture) {
  const former = new EditorApp(page);
  await former.openExam(fixture.packagePath);
  await former.unlockExam(fixture.code);
  await former.typeCode('int former;\n');
  await former.waitForSynced();
  const tabs = await tabState(former);
  await moveToFormerNames(page);
  const app = new EditorApp(await page.context().newPage());
  await page.close();
  return { app, tabs };
}

test('作業スペースより前の版で受けていた試験は、/exam で復旧のダイアログから再開でき、続きの proof が束縛まで verify される', async ({
  page,
}) => {
  const fixture = requireFixture();
  const { app, tabs } = await openBrowserWithFormerExam(page, fixture);

  await openUntilRecovery(app, '/exam');
  await waitResumed(app);
  await expect(app.page).toHaveURL(/\/exam$/);
  expect(await tabState(app)).toEqual(tabs);
  await expect(app.page.locator('#problem-panel')).toHaveAttribute('data-open', 'true');

  await app.typeCode('int more;\n');
  await app.waitForSynced();
  expect(verifiesAgainst(await app.exportViaLogButton(), fixture.packagePath)).toBe(true);
  await app.expectConsistent();
});

test('前の版の試験が残る /exam で「新規」を選ぶと、ファイルを選ぶ段になり、選んだ試験の作業スペースで始まる', async ({
  page,
}) => {
  const fixture = requireFixture();
  const { app } = await openBrowserWithFormerExam(page, fixture);

  await openUntilRecovery(app, '/exam');
  await app.page.locator('#session-fresh-btn').click();
  await app.waitExamGateStep('file');
  await app.chooseExamPackage(fixture.otherPackagePath);
  await expect(app.page).toHaveURL(OTHER_URL);
  await app.unlockExam(fixture.code);
  expect((await tabState(app)).map((t) => t.content)).toEqual([fixture.starter]);
});

test('dev で legacy に上書きした editor は、legacy の .tcexam を今までどおり /exam のゲートで開く', async ({
  page,
}) => {
  const fixture = requireFixture();
  await page.addInitScript(() => window.localStorage.setItem('typedcode.dev.proofSpec', 'legacy'));
  const app = new EditorApp(page);
  await app.openModeFresh('exam', { screenShare: 'share', waitReady: false });
  await app.waitExamGateStep('unlock');
  await page.locator('#exam-gate-file').setInputFiles(fixture.legacyPackagePath);
  await app.unlockExam(fixture.code);

  await expect(page).toHaveURL(/\/exam$/);
  expect((await app.snapshot()).tabs.map((t) => t.proofSpec)).toEqual(['legacy']);
});
