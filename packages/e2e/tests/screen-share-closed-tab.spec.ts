import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { CASUAL_SESSION_DB, EditorApp, type ProofEvent, readAllProofEvents } from './helpers/app.js';
import { deleteFile } from './helpers/explorer.js';
import { closeClosedTabs, openClosedTabs, openClosedTabsUntilListed, reopenClosedTab } from './helpers/closedTabs.js';
import { waitDialogClosed, waitDialogOpen } from './helpers/scenario.js';
import { allPassed, runVerifyCliWithResult, runVerifyCliWithVerdicts } from './helpers/verifyCli.js';
import { VerifyWebApp, expectWebCliParity, proofNames } from './helpers/verifyWeb.js';

/**
 * 画面共有中にタブを閉じた後の書き出し (#1181): ZIP に入る画像と明細 (`screenshots/manifest.json`) は、その ZIP の証明の
 * どれかが撮影を記録したものだけになる。
 *
 * 撮影は、そのとき開いている全タブに記録され、画像はセッションで 1 つの置き場に入る。A だけが記録した画像を、A を閉じて
 * B だけを書き出した ZIP に入れると、裏付けの無い画像として検証 Web と verify-cli の両方が不合格にする。
 * A を残す・閉じる・閉じて開き直すの 3 条件で、加工しない ZIP が画像の不一致にならないことと、B だけを書き出しても端末に
 * 残した A の記録と画像が消えないことを見る。絞り込みと読み取りの細かい場合分けは editor のユニットテストが固定する。
 *
 * 前のセッションで閉じたタブも、開き直せば同じ証明の続きになる (#1215)。画像は撮ったときのセッションの下に残るので、
 * 開き直して書き出した ZIP に以前の画像も入ることと、端末に本当に無い画像は欠落として出ることを見る。
 *
 * 画面共有は Playwright の模擬のストリーム (screen-share.spec.ts と同じ)。検証はすべて fast。
 */

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const sorted = (values: Iterable<string>): string[] => [...values].sort();

/**
 * 撮影 1 枚。どの撮影かは時刻 (createdAt) で見分ける。模擬のストリームは共有を始めるたびに同じ画面から始まるので、
 * 別のセッションの撮影とハッシュが重なる
 */
interface Capture {
  imageHash: string;
  createdAt: number;
}

/** 端末 (session DB) に保存されている撮影 */
function storedCaptures(page: Page): Promise<Capture[]> {
  return page.evaluate(
    (dbName) =>
      new Promise<Capture[]>((resolve, reject) => {
        const open = indexedDB.open(dbName);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const req = db.transaction(['screenshots'], 'readonly').objectStore('screenshots').getAll();
          req.onsuccess = () => {
            db.close();
            resolve((req.result as Capture[]).map(({ imageHash, createdAt }) => ({ imageHash, createdAt })));
          };
          req.onerror = () => reject(req.error);
        };
      }),
    CASUAL_SESSION_DB
  );
}

async function storedImageHashes(page: Page): Promise<string[]> {
  return (await storedCaptures(page)).map((capture) => capture.imageHash);
}

/** 端末から、このハッシュの画像を消す (利用者のブラウザから画像が失われた状態) */
function deleteStoredImage(page: Page, imageHash: string): Promise<void> {
  return page.evaluate(
    ({ dbName, imageHash }) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(dbName);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(['screenshots'], 'readwrite');
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
          const cursor = tx.objectStore('screenshots').openCursor();
          cursor.onsuccess = () => {
            if (!cursor.result) return;
            if ((cursor.result.value as { imageHash: string }).imageHash === imageHash) cursor.result.delete();
            cursor.result.continue();
          };
        };
      }),
    { dbName: CASUAL_SESSION_DB, imageHash }
  );
}

interface TwoTabs {
  app: EditorApp;
  a: string;
  b: string;
  /** B を作る前に撮った = A だけが記録した画像のハッシュ */
  onlyInA: string[];
}

/** 画面共有を始め、最初の画像が保存されるまで待つ (共有が始まる前にフォーカスを外しても撮影されない) */
async function startSharing(app: EditorApp): Promise<void> {
  const before = (await storedCaptures(app.page)).length;
  await app.enableScreenShare();
  await expect.poll(() => storedCaptures(app.page).then((captures) => captures.length)).toBeGreaterThan(before);
}

/** A で画面共有を始めて最初の画像を記録し、その後に B を作って入力する */
async function shareInAThenOpenB(page: Page): Promise<TwoTabs> {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await startSharing(app);
  await app.typeCode('int a = 1;\n');
  await app.waitForSynced();
  const onlyInA = await storedImageHashes(page);

  await app.addTab();
  await app.typeCode('int b = 2;\n');
  await app.waitForSynced();
  const [a, b] = await app.tabs();
  return { app, a: a!.id, b: b!.id, onlyInA };
}

async function closeTab(app: EditorApp, tabId: string): Promise<void> {
  await deleteFile(app, tabId);
  await openClosedTabsUntilListed(app, tabId);
  await closeClosedTabs(app);
}

/** フォーカスを外して戻し、離脱と復帰の撮影が、いま開いているタブに記録されるまで待つ */
async function captureByFocusRoundTrip(app: EditorApp): Promise<void> {
  const before = (await storedImageHashes(app.page)).length;
  await app.simulateFocusLossAndReturn();
  await expect
    .poll(() => storedImageHashes(app.page).then((hashes) => hashes.length))
    .toBeGreaterThanOrEqual(before + 2);
  await app.typeCode('int more = 3;\n');
  await app.waitForSynced();
}

/** ページを閉じて開き直し、復旧ダイアログで「新規」→「前のファイルを残す」を選んで、次のセッションを始める */
async function startNextSession(app: EditorApp): Promise<EditorApp> {
  const context = app.page.context();
  await app.page.close();
  const next = new EditorApp(await context.newPage());
  await next.page.goto('/casual');
  await waitDialogOpen(next, 'session-recovery');
  const dialog = next.page.locator('[data-dialog="session-recovery"]');
  await dialog.locator('[data-action="fresh"]').click();
  await dialog.locator('[data-action="fresh-keep"]').click();
  await waitDialogClosed(next, 'session-recovery');
  await next.waitReady();
  return next;
}

async function reopen(app: EditorApp, tabId: string): Promise<void> {
  await openClosedTabs(app);
  await reopenClosedTab(app, tabId);
  await app.waitForSynced();
}

/** 1 つのタブで画面共有を始めて撮影を記録してから、次のセッションでそのタブを開き直す (#1215 の手順) */
async function captureThenReopenInNextSession(page: Page): Promise<{ next: EditorApp; captured: string[] }> {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await startSharing(app);
  await captureByFocusRoundTrip(app);
  const captured = await storedImageHashes(page);
  const [tab] = await app.tabs();

  const next = await startNextSession(app);
  await reopen(next, tab!.id);
  return { next, captured };
}

function recordedHashes(events: ProofEvent[]): string[] {
  return events
    .filter((event) => event.type === 'screenshotCapture')
    .map((event) => (event.data as { imageHash: string }).imageHash);
}

interface ManifestCapture extends Capture {
  index: number;
  filename: string;
}

/** ZIP の画像 (パス → バイト列から計算したハッシュ) と明細。`screenshots/` が無ければどちらも空 */
async function readScreenshots(zipPath: string): Promise<{
  images: Map<string, string>;
  manifest: { totalScreenshots: number; screenshots: ManifestCapture[] };
}> {
  const zip = await JSZip.loadAsync(readFileSync(zipPath));
  const images = new Map<string, string>();
  for (const entry of Object.values(zip.files)) {
    if (!/^screenshots\/.+\.jpg$/.test(entry.name)) continue;
    images.set(entry.name, sha256(await entry.async('uint8array')));
  }
  const manifest = await zip.file('screenshots/manifest.json')?.async('string');
  return { images, manifest: manifest ? JSON.parse(manifest) : { totalScreenshots: 0, screenshots: [] } };
}

/**
 * ZIP の画像・明細・証明の記録がそろっていることを確かめ、画像のハッシュ (バイト列から計算した値) を返す。
 * 画像はどれも明細の 1 件と対になり、その内容のハッシュは ZIP の証明のどれかが記録したもので、記録された画像は全部ある。
 */
async function expectImagesMatchProofs(zipPath: string): Promise<string[]> {
  const { images, manifest } = await readScreenshots(zipPath);
  expect(sorted(images.keys()), 'every image has its manifest entry and vice versa').toEqual(
    sorted(manifest.screenshots.map((shot) => `screenshots/${shot.filename}`))
  );
  for (const shot of manifest.screenshots) {
    expect(images.get(`screenshots/${shot.filename}`), shot.filename).toBe(shot.imageHash);
  }
  expect(manifest.totalScreenshots).toBe(manifest.screenshots.length);
  expect(manifest.screenshots.map((shot) => shot.index)).toEqual(manifest.screenshots.map((_shot, i) => i));

  const recorded = new Set([...(await readAllProofEvents(zipPath)).values()].flatMap(recordedHashes));
  expect(sorted(new Set(images.values())), 'the images are exactly those recorded by the proofs in the ZIP').toEqual(
    sorted(recorded)
  );
  return [...images.values()];
}

/**
 * 加工しない ZIP が verify-cli と検証 Web の両方を通り、画像の不一致も欠落も無いことを確かめる。
 * `--require-screenshots` は、証明ごとに、その証明が記録した画像が全部そろってハッシュが合うことを求める。
 */
async function expectAcceptedByCliAndWeb(page: Page, zipPath: string): Promise<void> {
  const strict = runVerifyCliWithResult(zipPath, ['--mode', 'fast', '--require-screenshots']);
  expect(strict.exitCode, strict.stdout + strict.stderr).toBe(0);
  expect(allPassed(strict.results), strict.stdout).toBe(true);
  expect(strict.results.flatMap((result) => result.policyViolations)).toEqual([]);

  const cli = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
  expect(cli.exitCode, cli.stdout + cli.stderr).toBe(0);

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([zipPath]);
  const names = await proofNames(zipPath);
  expectWebCliParity(await web.readVerdicts(names), cli);
  for (const name of names) {
    const verdict = await web.readVerdict(name);
    expect(verdict.status, JSON.stringify(verdict)).not.toBe('error');
    expect(verdict.integrity, JSON.stringify(verdict)).toBe('proven');
    const imageErrors = (await web.trustIssues()).filter(
      (issue) => issue.component === 'screenshots' && issue.severity === 'error'
    );
    expect(imageErrors, name).toEqual([]);
  }
}

/**
 * 撮影を記録した証明について、verify-cli の `--require-screenshots` の違反と、検証 Web が画像について出す問題の数を返す。
 * 開き直したタブと一緒に開いている新しいタブは撮影を記録していないので、ここには入らない。
 */
async function imageFindings(page: Page, zipPath: string): Promise<{ cliViolations: string[]; webIssues: number }> {
  const recording = [...(await readAllProofEvents(zipPath))].filter(([, events]) => recordedHashes(events).length > 0);
  expect(recording, 'precondition: only the reopened tab recorded captures').toHaveLength(1);
  const [name, events] = recording[0]!;

  const strict = runVerifyCliWithResult(zipPath, ['--mode', 'fast', '--require-screenshots']);
  const result = strict.results.find((entry) => entry.filename === name);
  expect(result, strict.stdout + strict.stderr).toBeDefined();

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([zipPath]);
  await web.readVerdict(name);
  const issues = (await web.trustIssues()).filter((issue) => issue.component === 'screenshots');
  // 共有せずに始めたセッションの記録も、検証 Web は同じ component の問題 1 件として出す。画像の問題ではないので除く
  const optedOut = events.some((event) => event.type === 'screenShareOptOut');
  return { cliViolations: result!.policyViolations, webIssues: issues.length - (optedOut ? 1 : 0) };
}

test('A と B を開いたまま書き出すと、どちらかの証明が記録した画像が明細とともに全部入り、CLI と検証 Web を通る (#1181)', async ({
  page,
}) => {
  const { app, onlyInA } = await shareInAThenOpenB(page);
  await captureByFocusRoundTrip(app);

  const zipPath = await app.exportAllTabs();

  expect(await expectImagesMatchProofs(zipPath)).toEqual(expect.arrayContaining(onlyInA));
  await expectAcceptedByCliAndWeb(page, zipPath);
});

test('A を閉じて B だけを書き出すと、A だけが記録した画像は明細にも入らず、CLI と検証 Web を通る (#1181)', async ({
  page,
}) => {
  const { app, a, onlyInA } = await shareInAThenOpenB(page);
  await closeTab(app, a);
  await captureByFocusRoundTrip(app);

  const zipPath = await app.exportAllTabs();

  const images = await expectImagesMatchProofs(zipPath);
  expect(images.length, 'precondition: B recorded its own captures').toBeGreaterThan(0);
  expect(images.filter((hash) => onlyInA.includes(hash))).toEqual([]);
  await expectAcceptedByCliAndWeb(page, zipPath);
});

test('A を閉じている間に B だけが撮影を記録し、A を開き直して書き出すと、両方の画像が明細とともに入り、CLI と検証 Web を通る (#1181)', async ({
  page,
}) => {
  const { app, a, onlyInA } = await shareInAThenOpenB(page);
  await closeTab(app, a);
  await captureByFocusRoundTrip(app);
  await openClosedTabs(app);
  await reopenClosedTab(app, a);
  await app.waitForSynced();

  const zipPath = await app.exportAllTabs();

  expect((await readAllProofEvents(zipPath)).size).toBe(2);
  expect(await expectImagesMatchProofs(zipPath)).toEqual(expect.arrayContaining(onlyInA));
  await expectAcceptedByCliAndWeb(page, zipPath);
});

test('B だけを書き出した後でも A を開き直せて、A の撮影の記録と画像が残っている (#1181)', async ({ page }) => {
  const { app, a, onlyInA } = await shareInAThenOpenB(page);
  const contentOfA = (await app.snapshot()).tabs.find((tab) => tab.id === a)!.content;
  await closeTab(app, a);
  await captureByFocusRoundTrip(app);
  const onlyB = await app.exportAllTabs();
  expect((await readAllProofEvents(onlyB)).size, 'precondition: only B was exported').toBe(1);
  const withoutA = await expectImagesMatchProofs(onlyB);
  expect(withoutA.filter((hash) => onlyInA.includes(hash))).toEqual([]);

  // 書き出しは端末の画像を消さない
  expect(await storedImageHashes(page)).toEqual(expect.arrayContaining(onlyInA));

  await openClosedTabs(app);
  await reopenClosedTab(app, a);
  await app.waitForSynced();
  expect((await app.snapshot()).tabs.find((tab) => tab.id === a)?.content).toBe(contentOfA);

  const both = await app.exportAllTabs();
  const recordedByTab = [...(await readAllProofEvents(both)).values()].map(recordedHashes);
  expect(
    recordedByTab.filter((hashes) => onlyInA.every((hash) => hashes.includes(hash))),
    'exactly one proof (A) still records the captures taken before B existed'
  ).toHaveLength(1);
  expect(await expectImagesMatchProofs(both)).toEqual(expect.arrayContaining(onlyInA));
});

test('前のセッションで閉じたタブを開き直して書き出すと、以前の画像が明細とともに全部入り、欠落の警告が出ない (#1215)', async ({
  page,
}) => {
  const { next, captured } = await captureThenReopenInNextSession(page);

  const zipPath = await next.exportAllTabs();

  expect(await expectImagesMatchProofs(zipPath)).toEqual(expect.arrayContaining(captured));
  const cli = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  expect(cli.exitCode, cli.stdout + cli.stderr).toBe(0);
  expect(allPassed(cli.results), cli.stdout).toBe(true);
  expect(await imageFindings(next.page, zipPath)).toEqual({ cliViolations: [], webIssues: 0 });
});

test('前と今の両方のセッションで撮影したタブを書き出すと両方の画像が入り、開き直していないタブだけの画像は入らない (#1215)', async ({
  page,
}) => {
  const { app, a } = await shareInAThenOpenB(page);
  const inA = (await storedCaptures(page)).map((capture) => capture.createdAt);
  await closeTab(app, a);
  const beforeOnlyB = (await storedCaptures(page)).map((capture) => capture.createdAt);
  await captureByFocusRoundTrip(app);
  const earlier = (await storedCaptures(page)).map((capture) => capture.createdAt);
  const onlyInB = earlier.filter((createdAt) => !beforeOnlyB.includes(createdAt));

  const next = await startNextSession(app);
  await reopen(next, a);
  await startSharing(next);
  await captureByFocusRoundTrip(next);
  const later = (await storedCaptures(next.page))
    .map((capture) => capture.createdAt)
    .filter((createdAt) => createdAt > Math.max(...earlier));
  expect(later.length, 'precondition: the second session captured too').toBeGreaterThan(0);
  const zipPath = await next.exportAllTabs();

  await expectImagesMatchProofs(zipPath);
  const exported = (await readScreenshots(zipPath)).manifest.screenshots.map((capture) => capture.createdAt);
  expect(exported).toEqual(expect.arrayContaining([...inA, ...later]));
  expect(exported.filter((createdAt) => onlyInB.includes(createdAt))).toEqual([]);
  await expectAcceptedByCliAndWeb(next.page, zipPath);
});

test('開き直したタブの画像が端末から失われていれば、残りの画像は入り、失われた分は欠落として警告する (#1215)', async ({
  page,
}) => {
  const { next, captured } = await captureThenReopenInNextSession(page);
  const [lost, ...kept] = captured;
  await deleteStoredImage(next.page, lost!);

  const zipPath = await next.exportAllTabs();

  const images = [...(await readScreenshots(zipPath)).images.values()];
  expect(images).toEqual(expect.arrayContaining(kept));
  expect(images).not.toContain(lost);
  expect(await imageFindings(next.page, zipPath)).toEqual({
    cliViolations: ['screenshots-missing'],
    webIssues: 1,
  });
});
