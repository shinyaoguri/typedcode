import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { EditorApp } from './helpers/app.js';
import {
  explorerItem,
  fakeVerificationCalls,
  openAuthorFolder,
  setFakeVerification,
  startVerifyFromExplorer,
  verifyPanel,
  verifyVerdicts,
} from './helpers/author.js';
import { EXPLORER } from './helpers/explorer.js';
import { closeRunFiles, downloadRunFile, expectRunFileCounts, openRunFiles, runFilePaths } from './helpers/runFiles.js';
import { showTerminal } from './helpers/runArgs.js';
import { loadClassPackage, openClassLoader, waitDialogClosed, waitDialogOpen } from './helpers/scenario.js';

/**
 * `/author` の教材ファイル (ADR-0715 / #1256): 問題定義の `materials` を一括検証の実行に渡し、授業の配布物 (`tcclass/2`) に
 * 入れて書き出す。試験 (`kind: exam`) には入れずに理由を出す。
 *
 * 一括検証は PR ゲートでは偽物の入口 (dev フックの `setFakeVerification`) で回す。偽物の `stdoutFromInputFile` の行は、
 * 渡された入力ファイルの中身を stdout にする (渡されていなければ runtime-error) ので、一致の判定が出たら教材が実行器まで
 * 届いている。実物の clang で教材を読む解答は `@nightly` で回す (外部の配信物を取るので PR ゲートに載せない)。
 *
 * 書き出した `tcclass/2` は editor (#1257) が読み込み、教材を作業スペースに置いてエクスプローラーに出す (読み取り専用で
 * ダウンロードできる)。教材の中身が SHA-256 と合わない配布物は、教材の誤りとして理由を分けて断る。教材を C の実行に
 * 渡すところは実物の clang が要るので code-execution-c-class-materials.spec.ts (`@nightly`) が見る。
 */

const FOLDER = 'e2e-material-1256';

/** 教材 `教材/input.txt` を読む問題。解答例はファイルを写すだけ (偽物の入口が中身を返す) */
const SUM_PROBLEM: Record<string, string> = {
  'sum.problem.yaml':
    'format: tc-problem/1\nid: sum\ntitle: 合計\nstatement: sum.md\nstarter: sum.c\nsolutions: [sum-解答.c]\ncases: sum.cases.yaml\nmaterials: [教材/input.txt]\n',
  'sum.md': '# input.txt の数の合計\n',
  'sum.c': '#include <stdio.h>\nint main(void) { return 0; }\n',
  'sum-解答.c': [
    '#include <stdio.h>',
    'int main(void) {',
    '  FILE *f = fopen("input.txt", "r");',
    '  int x, total = 0;',
    '  if (!f) return 1;',
    '  while (fscanf(f, "%d", &x) == 1) total += x;',
    '  printf("%d\\n", total);',
    '  return 0;',
    '}',
    '',
  ].join('\n'),
  'sum.cases.yaml': 'format: tc-cases/1\ncases:\n  - name: 合計\n    stdin: ""\n    stdout: "60\\n"\n',
  '教材/input.txt': '10\n20\n30\n',
};

/** 偽物の入口で回すとき: 期待の出力を教材の中身そのものにする (中身を返す偽物が一致を出す) */
const ECHO_CASES = 'format: tc-cases/1\ncases:\n  - name: 教材を写す\n    stdin: ""\n    stdout: "10\\n20\\n30\\n"\n';

const CLASS_EXAM = 'format: tc-exam/1\nexamId: week-5\nkind: class\nlanguages: [c]\nproblems: [sum.problem.yaml]\n';

async function openExportPanel(page: Page): Promise<void> {
  if (await page.locator('#author-settings-panel').isHidden()) await page.locator('#author-settings-toggle').click();
  await expect(page.locator('#author-settings-panel')).toBeVisible();
}

test('/author: 教材を読む解答例は、一括検証で教材を受け取って合格になる', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, { ...SUM_PROBLEM, 'sum.cases.yaml': ECHO_CASES });
  await setFakeVerification(page, [{ filename: 'sum-解答.c', stdoutFromInputFile: 'input.txt' }]);
  // エクスプローラーに教材が問題の部品として並ぶ
  await expect(explorerItem(page, '教材/input.txt', 'material')).toBeVisible();

  await startVerifyFromExplorer(page, 'sum.problem.yaml');

  await expect(verifyPanel(page)).toHaveAttribute('data-verify-state', 'done');
  expect(await verifyVerdicts(page)).toEqual([['match']]);
  expect(await fakeVerificationCalls(page)).toEqual([{ filename: 'sum-解答.c', stdin: '', inputFiles: ['input.txt'] }]);
});

test('/author: 教材の欠けた問題の「検証」は、実行せずに欠けたファイルを理由に出す', async ({ page }) => {
  const { '教材/input.txt': _missing, ...withoutMaterial } = SUM_PROBLEM;
  await openAuthorFolder(page, FOLDER, withoutMaterial);
  await setFakeVerification(page, [{ filename: 'sum-解答.c', stdoutFromInputFile: 'input.txt' }]);

  await startVerifyFromExplorer(page, 'sum.problem.yaml');

  await expect(verifyPanel(page)).toHaveAttribute('data-verify-state', 'blocked');
  await expect(verifyPanel(page)).toHaveAttribute('data-verify-reason', 'missing-file');
  expect(await fakeVerificationCalls(page)).toEqual([]);
});

test('/author: 教材のある授業を書き出すと tcclass/2 に教材が入り、/class は教材をエクスプローラーに出す (#1257)', async ({
  page,
}) => {
  await openAuthorFolder(page, FOLDER, { ...SUM_PROBLEM, '授業.exam.yaml': CLASS_EXAM });
  await openExportPanel(page);
  await expect(page.locator('#author-build-btn')).toHaveAttribute('data-kind', 'class');
  await page.locator('input[name="author-class-policy"][value="classroom"]').check();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#author-build-btn').click()]);
  expect(download.suggestedFilename()).toBe('week-5.tcclass');
  const packagePath = test.info().outputPath('week-5.tcclass');
  await download.saveAs(packagePath);
  const pkg = JSON.parse(readFileSync(packagePath, 'utf8')) as {
    schema: string;
    materials: { problemId: string; path: string; base64: string; sha256: string }[];
  };
  expect([pkg.schema, pkg.materials.map(({ problemId, path, base64 }) => ({ problemId, path, base64 }))]).toEqual([
    'tcclass/2',
    [{ problemId: 'sum', path: 'input.txt', base64: Buffer.from('10\n20\n30\n').toString('base64') }],
  ]);
  const packageFile = (json: object) => ({
    name: 'week-5.tcclass',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(json)),
  });

  const app = new EditorApp(page);
  await app.openModeFresh('class', { screenShare: 'share', waitReady: false });
  await waitDialogOpen(app, 'welcome');

  // 中身が SHA-256 と合わない教材は、どの問題のどの教材かを添えて断る (壊れたファイルとは分ける)
  await openClassLoader(app);
  const tampered = { ...pkg, materials: [{ ...pkg.materials[0]!, sha256: '0'.repeat(64) }] };
  await page.locator('#class-loader-file').setInputFiles(packageFile(tampered));
  await expect(page.locator('#class-loader-error')).toHaveAttribute('data-reason', 'invalid-materials');
  await expect(page.locator('#class-loader-error li[data-code="sha256-mismatch"]')).toHaveAttribute(
    'data-path',
    'input.txt'
  );
  await expect(page.locator('#class-loader-load')).toBeDisabled();
  await page.locator('#class-loader-skip').click();
  await waitDialogClosed(app, 'class-problem-loader');
  // 閉じたローダは DOM から外れるまで同じ ID の要素を持つので、外れてから開き直す
  await expect(page.locator('[data-dialog="class-problem-loader"]')).toHaveCount(0);

  await loadClassPackage(app, packageFile(pkg));
  await expectRunFileCounts(page, { inputs: 1, outputs: 0 });
  await showTerminal(page);
  await openRunFiles(page);
  await expect(page.locator(EXPLORER)).toHaveAttribute('data-run-files-inputs', 'materials');
  expect(await runFilePaths(page, 'inputs')).toEqual(['input.txt']);
  expect(await page.locator(`${EXPLORER} [data-action="add"]`).count()).toBe(0);
  const material = await downloadRunFile(page, 'input.txt');
  expect([material.name, material.bytes.toString('utf8')]).toEqual(['input.txt', '10\n20\n30\n']);
  await closeRunFiles(page);
});

test('/author: 教材のある問題を採用した試験は書き出さず、問題と理由を一覧に出す', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, {
    ...SUM_PROBLEM,
    '期末.exam.yaml': 'format: tc-exam/1\nexamId: final\nkind: exam\nlanguages: [c]\nproblems: [sum.problem.yaml]\n',
  });
  let downloads = 0;
  page.on('download', () => {
    downloads += 1;
  });
  await openExportPanel(page);
  await expect(page.locator('#author-build-btn')).toHaveAttribute('data-kind', 'exam');
  await page.locator('#author-build-btn').click();

  const error = page.locator('#author-build-error');
  await expect(error).toHaveAttribute('data-reason', 'invalid');
  const issue = error.locator('[data-issues] li');
  await expect(issue).toHaveCount(1);
  await expect(issue).toHaveAttribute('data-issue-kind', 'materials-in-exam');
  await expect(issue).toHaveAttribute('data-problem', 'sum.problem.yaml');
  expect(downloads).toBe(0);
});

test.describe('実物の実行系', () => {
  test.describe.configure({ timeout: 420_000 });

  test('/author: @nightly 教材の数を読んで合計する C の解答例は、実物の clang の一括検証で合格になる', async ({
    page,
  }) => {
    await openAuthorFolder(page, FOLDER, SUM_PROBLEM);
    await startVerifyFromExplorer(page, 'sum.problem.yaml');
    await expect(verifyPanel(page)).toHaveAttribute('data-verify-state', 'done', { timeout: 300_000 });
    expect(await verifyVerdicts(page)).toEqual([['match']]);
  });
});
