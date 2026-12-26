import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { EditorApp, readAllProofEvents } from './helpers/app.js';
import { examField, openAuthorFolder, openExamSettings, openExportView, saveAllDocuments } from './helpers/author.js';
import { ClipboardEditor } from './helpers/clipboardEditor.js';
import {
  CLASS_POLICIES,
  classPackageFile,
  loadClassPackage,
  sampleClassPackage,
  waitDialogOpen,
} from './helpers/scenario.js';
import {
  DECLARED_OFF,
  declarations,
  expectBracketsOff,
  expectCode,
  expectCompletionOff,
  expectIndentOff,
  expectNoSuggestions,
  retype,
  suggestions,
  waitForTypeScript,
  type AssistItem,
} from './helpers/typingAssist.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';
import { VerifyWebApp } from './helpers/verifyWeb.js';

/**
 * 授業・課題の配布物 (`.tcclass`) で、補完・括弧の自動閉じ・自動インデントを切る (#1315、ADR-1315)。
 *
 * - `/author` で選んだ項目だけが切れて、`tcclass/3` で書き出される。指定は作業スペースの URL に入り、起動時に 1 回決まる
 * - 3 項目は独立に切れる。切り方の細かい確かめは試験と同じ手順 (`helpers/typingAssist.ts`)
 * - 読み込み直しとタブの追加の後も同じで、証明の宣言に残る。検証 Web と verify-cli が、配布物の指定と照合する
 */

const LANGUAGES = ['c', 'python', 'typescript'];
const ITEMS: AssistItem[] = ['completion', 'brackets', 'indent'];
const ALL_ON = { completion: true, brackets: true, indent: true };

const html = (page: Page) => page.locator('html');

function packageWithout(...items: AssistItem[]) {
  const assist = { ...ALL_ON, ...Object.fromEntries(items.map((item) => [item, false])) };
  return {
    ...sampleClassPackage(),
    ...(items.length > 0 ? { schema: 'tcclass/3', assist } : {}),
    allowed: { languages: LANGUAGES },
    policy: CLASS_POLICIES.takeHome,
  };
}

async function openClass(page: Page, pkg: object): Promise<{ app: EditorApp; editor: ClipboardEditor }> {
  const app = new EditorApp(page);
  await app.openModeFresh('assignment', { waitReady: false });
  await waitDialogOpen(app, 'welcome');
  await loadClassPackage(app, classPackageFile(pkg));
  return { app, editor: await ClipboardEditor.of(app) };
}

for (const item of ITEMS) {
  test(`${item} だけを切ると、C・Python・TypeScript でその補助だけが働かない`, async ({ page }) => {
    const { app, editor } = await openClass(page, packageWithout(item));
    await expect(html(page)).toHaveAttribute('data-assist-off', item);
    for (const language of LANGUAGES) {
      await test.step(language, async () => {
        await app.setLanguage(language);
        await app.focusEditor();
        if (language === 'typescript') await waitForTypeScript(editor);
        if (item === 'completion') await expectCompletionOff(page, editor);
        if (item === 'brackets') await expectBracketsOff(page, editor);
        if (item === 'indent') await expectIndentOff(editor, language, { bracketsClose: true });

        // 切っていない補助は、今と同じに働く
        if (item !== 'brackets') {
          await retype(editor, 'f(a');
          await expectCode(editor, 'f(a)');
        }
        if (item !== 'indent') {
          await retype(editor, 'f {\ny');
          await expectCode(editor, item === 'brackets' ? 'f {\n    y' : 'f {\n    y\n}');
        }
        if (item !== 'completion') {
          // TypeScript の候補は型から作るので、宣言した名前だけが出る
          await retype(editor, `${language === 'typescript' ? 'const ' : ''}total_1315 = 1;\ntot`);
          await expect(suggestions(page).filter({ hasText: 'total_1315' }).first()).toBeVisible();
          await editor.press('Escape');
        }
      });
    }
  });
}

test('/author で切った補助が、課題を開いた画面に出て、読み込み直しとタブの追加の後も切れたまま証明に残り、検証で照合できる', async ({
  page,
}) => {
  await openAuthorFolder(page, 'class-assist-1315', {
    'max.problem.yaml': 'format: tc-problem/1\nid: max\nstatement: max.md\n',
    'max.md': '# max\n',
    '授業.exam.yaml':
      'format: tc-exam/1\nexamId: week-7\nkind: class\nlanguages: [c, python]\nproblems: [max.problem.yaml]\n',
  });
  await openExamSettings(page, '授業.exam.yaml');
  // 授業で決められるのは補助だけ。既定は何も切らない
  await expect(examField(page, 'assist')).toHaveValue('unspecified');
  await expect(examField(page, 'external-text')).toBeHidden();
  await expect(examField(page, 'variant')).toBeHidden();
  await examField(page, 'class-policy').selectOption('take-home');

  const exportPackage = async (name: string) => {
    await saveAllDocuments(page);
    await openExportView(page);
    await expect(page.locator('#author-build-btn')).toHaveAttribute('data-kind', 'class');
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#author-build-btn').click()]);
    const path = test.info().outputPath(name);
    await download.saveAs(path);
    return { path, json: JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> };
  };
  const unspecified = await exportPackage('unspecified.tcclass');
  expect([unspecified.json.schema, 'assist' in unspecified.json]).toEqual(['tcclass/1', false]);

  await examField(page, 'assist').selectOption('specified');
  await page.locator('[data-assist="completion"]').uncheck();
  await page.locator('[data-assist="indent"]').uncheck();
  await expect(page.locator('[data-note="accommodation-class"]')).toBeVisible();
  const specified = await exportPackage('week-7.tcclass');
  expect([specified.json.schema, specified.json.assist]).toEqual([
    'tcclass/3',
    { completion: false, brackets: true, indent: false },
  ]);

  const { app, editor } = await openClass(page, specified.json);
  await expect(page).toHaveURL(/\/w\/class\/week-7\/take-home-assist-010$/);
  const shown = page.locator('#problem-conditions [data-condition="assist-off"]');
  await expect(shown).toBeVisible();
  await expect(shown).toHaveText('These typing aids are turned off: completion, auto-indent');

  await app.typeCode('int max;\n  m');
  await app.waitForSynced();
  await page.reload();
  await app.waitReady();
  await app.addTab();
  await app.focusEditor();
  await expect(html(page)).toHaveAttribute('data-assist-off', 'completion indent');
  await expect(shown).toBeVisible();
  await page.keyboard.type('g(a);\n  total\ntot', { delay: 12 });
  await expectNoSuggestions(page, () => page.keyboard.press('Control+Space'));
  await expectCode(editor, 'g(a);\n  total\ntot');

  await app.waitForSynced();
  const zipPath = await app.exportViaLogButton();
  const proofs = [...(await readAllProofEvents(zipPath)).values()];
  expect(proofs).toHaveLength(2);
  for (const events of proofs) {
    const declared = declarations(events);
    expect(declared.length).toBeGreaterThan(0);
    for (const declaration of declared) {
      expect(declaration).toMatchObject({
        ...DECLARED_OFF.completion,
        ...DECLARED_OFF.indent,
        autoClosingBrackets: 'languageDefined',
      });
    }
  }

  // 配布物を渡すと、指定どおりだったことを CLI と検証 Web が同じように示す。判定は変わらない
  const cli = runVerifyCliWithResult(zipPath, ['--mode', 'fast', '--class-package', specified.path]);
  expect(cli.exitCode, cli.stdout + cli.stderr).toBe(0);
  expect(cli.stdout).toContain('Typing aids: completion off; auto-closing brackets on; auto-indent off');
  // 初期コードも教材も無い問題なので、どの問題の答案かは分からない。補助はそれでも照合できる
  expect(cli.results.map((result) => [result.classMaterials?.code, result.classMaterials?.assist])).toEqual(
    cli.results.map(() => [
      'unidentified',
      { code: 'assist-as-specified', turnedOff: ['completion', 'indent'], differences: [] },
    ])
  );
  const answer = cli.results[0]!;

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([zipPath]);
  const before = await web.readVerdict(answer.filename);
  const recorded = page.locator('#recorded-typing-assist');
  await expect(recorded).toHaveAttribute('data-completion', 'off');
  await expect(recorded).toHaveAttribute('data-brackets', 'on');
  await expect(recorded).toHaveAttribute('data-indent', 'off');
  await web.loadClassPackage(specified.path);
  await expect(page.locator('#class-materials-assist')).toHaveAttribute('data-code', 'assist-as-specified');
  expect(await web.readVerdict(answer.filename)).toEqual(before);
});

test('補助が使えた答案を、切る指定の配布物と照合すると、違いを示し、判定と終了コードは変えない', async ({ page }) => {
  const { app } = await openClass(page, packageWithout());
  await expect(html(page)).toHaveAttribute('data-assist-off', '');
  await expect(page.locator('#problem-conditions')).toBeHidden();
  await app.typeCode('int a;');
  await app.waitForSynced();
  const zipPath = await app.exportViaLogButton();

  const packagePath = test.info().outputPath('strict.tcclass');
  writeFileSync(packagePath, JSON.stringify(packageWithout('brackets')));
  const cli = runVerifyCliWithResult(zipPath, ['--mode', 'fast', '--class-package', packagePath]);
  expect(cli.exitCode, cli.stdout + cli.stderr).toBe(0);
  expect(cli.results.map((result) => [result.valid, result.classMaterials?.assist?.code])).toEqual(
    cli.results.map(() => [true, 'assist-differs'])
  );

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([zipPath]);
  const name = cli.results[0]!.filename;
  const before = await web.readVerdict(name);
  await web.loadClassPackage(packagePath);
  const assist = page.locator('#class-materials-assist');
  await expect(assist).toHaveAttribute('data-code', 'assist-differs');
  await expect(assist).toHaveAttribute('data-turned-off', 'brackets');
  expect(await web.readVerdict(name)).toEqual(before);
});
