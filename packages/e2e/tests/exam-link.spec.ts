import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { encodeExamLinkHash } from '@typedcode/shared';
import { EditorApp, installTermsAccepted } from './helpers/app.js';
import { exportFromAuthor, trustFreshAuthorityKey } from './helpers/examAuthoring.js';
import { type ExamFixture, loadExamFixture } from './helpers/examFixture.js';
import { waitDialogOpen } from './helpers/scenario.js';
import { runVerifyCli } from './helpers/verifyCli.js';

/**
 * 試験を開くリンク `/exam#tcexam=…` (#1603 / ADR-1603)。
 *
 * - 作問画面でコピーしたリンクを別の origin のページ (学習管理システムの役) に貼って押すと、監督コードの段で始まり、提出した
 *   ZIP が、同時に書き出した `.tcexam` との照合まで通る。SEB 用の入口も同じ
 * - リンクの中身は、アドレス欄にもサーバへの要求にも残らない
 * - 読めないリンクと署名の合わないリンクは、理由を出してファイルを選ぶ段に戻り、そこから始められる
 *
 * SEB を指定した試験で作問画面が出すリンクと、大きすぎる試験は、author のユニットテスト (examLinks.test.ts) が見る。
 */

function requireFixture(): ExamFixture {
  const fixture = loadExamFixture();
  if (fixture) return fixture;
  if (process.env.CI) throw new Error('exam fixture is missing: run `npm run setup -w @typedcode/e2e`');
  test.skip(true, 'exam fixture 未生成 (npm run setup -w @typedcode/e2e で作る)');
  throw new Error('unreachable');
}

const linkHash = async (json: string): Promise<string> => (await encodeExamLinkHash(json))!;

/** 学習管理システムの役: 別の origin のページに `html` を置き、その中のリンクを押して開いたウィンドウを返す */
async function openFromCoursePage(page: Page, html: string): Promise<Page> {
  const server = createServer((_request, response) => response.setHeader('content-type', 'text/html').end(html));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    await installTermsAccepted(page.context());
    const [opened] = await Promise.all([page.context().waitForEvent('page'), page.locator('a').click()]);
    return opened;
  } finally {
    server.close();
  }
}

/** `context` のどのページからも、リンクの中身を URL か Referer に入れた要求が出ていないかを集める */
function collectLeaks(context: BrowserContext): string[] {
  const leaks: string[] = [];
  context.on('request', (request) => {
    const sent = `${request.url()} ${request.headers().referer ?? ''} ${request.postData() ?? ''}`;
    if (sent.includes('tcexam=')) leaks.push(request.url().slice(0, 120));
  });
  return leaks;
}

/** 監督コードの段から受験して書き出し、`packagePath` との照合まで verify-cli に通す */
async function sitAndVerify(exam: Page, code: string, packagePath: string, keysModule?: string): Promise<void> {
  const app = new EditorApp(exam);
  await app.answerScreenShareChoice('share');
  await app.waitExamGateStep('unlock');
  await expect(exam.locator('#exam-start-gate')).toHaveAttribute('data-proctor-code', 'required');
  await app.unlockExam(code);
  await app.typeCode('int a;\n');
  await app.waitForSynced();
  const result = runVerifyCli(await app.exportViaLogButton(), ['--mode', 'fast', '--exam-package', packagePath], {
    examAuthorityKeys: true,
    ...(keysModule ? { examAuthorityKeysModule: keysModule } : {}),
  });
  expect(result.exitCode, result.stdout + result.stderr).toBe(0);
  expect(result.stdout).toMatch(/Binding:\s+PASS/);
}

test('作問画面でコピーしたリンクを別のサイトに貼って押すと、監督コードの段で始まり、提出が書き出した .tcexam と合う', async ({
  page,
  context,
}) => {
  requireFixture();
  const keyId = 'exam-e2e-author-1603';
  const keys = await trustFreshAuthorityKey(page, keyId);
  const files = {
    'p1.problem.yaml': 'format: tc-problem/1\nid: p1\ntitle: 最大値\nstatement: p1.md\nstarter: p1.c\n',
    'p1.md': '# 最大値\n',
    'p1.c': 'int main(void) { return 0; }\n',
    '期末.exam.yaml':
      'format: tc-exam/1\nexamId: final-1603\nkind: exam\nlanguages: [c]\nproblems: [p1.problem.yaml]\n',
  };
  const exported = await exportFromAuthor(page, { folder: 'e2e-1603', files }, keyId, keys.privateJwk);

  const section = page.locator('.author-link');
  await expect(section).toHaveAttribute('data-link-state', 'ready');
  await expect(section.locator('[data-exam-link]')).toHaveCount(2);
  await section.locator('[data-exam-link="browser"]').click();
  await expect(section.locator('[role="status"]')).toHaveAttribute('data-copied', 'browser');
  // 文章の欄に貼ったときに入る HTML を、そのまま別のサイトのページに置く
  const pasted = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return (await item!.getType('text/html')).text();
  });

  const leaks = collectLeaks(context);
  const exam = await openFromCoursePage(page, pasted);
  await expect(exam).toHaveURL(/^http:\/\/[^/]+\/w\/exam\/final-1603$/, { timeout: 60_000 });
  await sitAndVerify(exam, exported.code, exported.path, keys.keysModule);
  expect(leaks).toEqual([]);
});

test('SEB 用の入口のリンクも、/seb の下の試験の作業スペースで監督コードの段から始まり、提出が検証に通る', async ({
  page,
  context,
  baseURL,
}) => {
  const fixture = requireFixture();
  const hash = await linkHash(readFileSync(fixture.packagePath, 'utf8'));
  const leaks = collectLeaks(context);
  const exam = await openFromCoursePage(
    page,
    `<a target="_blank" rel="noopener" href="${baseURL}/seb/exam${hash}">試験を開く</a>`
  );
  await expect(exam).toHaveURL(/^http:\/\/[^/]+\/seb\/w\/exam\/e2e-exam$/, { timeout: 60_000 });
  await sitAndVerify(exam, fixture.code, fixture.packagePath);
  expect(leaks).toEqual([]);
});

test('途中で切れたリンクと署名の合わないリンクは、理由を出してファイルを選ぶ段に戻り、ファイルかリンクから始められる', async ({
  page,
}) => {
  const fixture = requireFixture();
  const json = readFileSync(fixture.packagePath, 'utf8');
  const hash = await linkHash(json);
  const altered = await linkHash(JSON.stringify({ ...JSON.parse(json), deadline: '2099-01-01T00:00:00.000Z' }));
  const app = new EditorApp(page);
  await installTermsAccepted(page);
  const refused = async (reason: string) => {
    await app.waitExamGateStep('file');
    await expect(page.locator('#exam-gate-error')).toHaveAttribute('data-reason', reason);
    await expect(page).toHaveURL(/\/exam$/);
  };

  await page.goto(`/exam${hash.slice(0, -100)}`);
  await refused('invalid-link');
  // 出したままアドレス欄に別のリンクを貼る (同じ文書の `#` だけが変わる)
  await page.evaluate((next) => {
    window.location.hash = next;
  }, altered);
  await refused('untrusted');

  await page.locator('#exam-gate-file').setInputFiles(fixture.packagePath);
  await expect(page).toHaveURL(/\/w\/exam\/e2e-exam$/, { timeout: 60_000 });
  await app.answerScreenShareChoice('share');
  await app.waitExamGateStep('unlock');
});

test('規約に同意する前に読み込み直しても、アドレス欄に残さずにリンクの試験で始まる', async ({ page }) => {
  const fixture = requireFixture();
  const app = new EditorApp(page);
  await page.goto(`/exam${await linkHash(readFileSync(fixture.packagePath, 'utf8'))}`);
  await waitDialogOpen(app, 'terms');
  await expect(page).toHaveURL(/\/exam$/);
  await page.reload();
  await waitDialogOpen(app, 'terms');
  await page.locator('#terms-agree-checkbox').check();
  await page.locator('#terms-agree-btn').click();
  await expect(page).toHaveURL(/\/w\/exam\/e2e-exam$/, { timeout: 60_000 });
});
