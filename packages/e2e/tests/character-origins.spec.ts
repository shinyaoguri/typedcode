import { test, expect, type Page } from '@playwright/test';
import { EditorApp } from './helpers/app.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';
import { VerifyWebApp, proofNames, recordedOperationsFromCli } from './helpers/verifyWeb.js';

/**
 * typing-proof@2 のタブで編集した答案の、文字の由来 (入れた文字の累計と、残った文字。#1146、ADR-0069 の決定 4)。
 *
 * 実エディタで操作して書き出した証明を検証 Web と verify-cli に入れ、「操作の記録」カードと `--result-json` に同じ値が出ることを
 * 見る。由来の引き継ぎは、Monaco が undo と行の移動をどんな編集として書くかに依存する (まとめて戻す範囲・行と改行の順)。版を
 * 上げてその書き方が変わると、戻した文字や動かした行が「不明」に変わるので、ここが落ちる。数え方の細かい場合分けは shared の
 * `characterOrigins.test.ts`、文言は verify の `RecordedOperationsCard.test.ts` が持つ。
 */

const CLIPBOARD_MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control';

async function openV2(page: Page): Promise<{ app: EditorApp; monaco: 'Meta' | 'Control' }> {
  const app = new EditorApp(page);
  await page.goto('/casual?tcProofSpec=typing-proof@2');
  await app.waitReady();
  return { app, monaco: await app.monacoModifier() };
}

const code = async (app: EditorApp): Promise<string> => (await app.editorValue()).trim();

/** 書き出した証明の文字の由来。検証 Web のカードと verify-cli の値が同じことも確かめる */
async function originsInWebAndCli(page: Page, app: EditorApp) {
  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();
  const cli = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  expect(cli.passed, cli.stdout + cli.stderr).toBe(true);
  const web = new VerifyWebApp(await page.context().newPage());
  await web.open('fast');
  await web.load([zipPath]);
  const [name] = await proofNames(zipPath);
  await web.readVerdict(name!);
  const shown = await web.recordedOperations();
  expect(shown).toEqual(recordedOperationsFromCli(cli.results[0]!.recordedOperations));
  return shown.characterOrigins;
}

test('外部から貼った abc の b を消して元に戻し、内部でコピーして貼ると、外部 3・内部コピー 3 (元は外部) が Web と CLI に出る', async ({
  page,
}) => {
  const { app, monaco } = await openV2(page);
  await app.pasteExternalText('abc');
  await expect.poll(() => code(app)).toBe('abc');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Backspace');
  await expect.poll(() => code(app)).toBe('ac');
  await page.keyboard.press(`${monaco}+Z`);
  await expect.poll(() => code(app)).toBe('abc');
  await page.keyboard.press(`${monaco}+A`);
  await page.keyboard.press(`${CLIPBOARD_MODIFIER}+C`);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press(`${CLIPBOARD_MODIFIER}+V`);
  await expect.poll(() => code(app)).toBe('abcabc');

  expect(await originsInWebAndCli(page, app)).toEqual({
    state: 'counted',
    counts: {
      total: { inserted: 6, remaining: 6 },
      external: { inserted: 3, remaining: 3 },
      internalCopy: { inserted: 3, remaining: 3 },
    },
    copiedFromOutside: { inserted: 3, remaining: 3 },
  });
});

test('行を動かして戻し、打った語を元に戻してやり直しても、由来はそのままで、累計は増えない', async ({ page }) => {
  const { app, monaco } = await openV2(page);
  await app.pasteExternalText('EXT');
  // 入る前に打つと、Monaco が貼り付けを取り消す
  await expect.poll(() => code(app)).toBe('EXT');
  await page.keyboard.press('Enter');
  await page.keyboard.type('ab cd', { delay: 12 });
  await expect.poll(() => code(app)).toBe('EXT\nab cd');
  // 最後の行を上へ、また下へ (Monaco は行と改行の順を変えて入れ直す)
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(() => code(app)).toBe('ab cd\nEXT');
  await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(() => code(app)).toBe('EXT\nab cd');
  await page.keyboard.press('End');
  await page.keyboard.type(' ef', { delay: 12 });
  // 1 回の undo は ` ef` の 3 文字をまとめて戻す
  await page.keyboard.press(`${monaco}+Z`);
  await expect.poll(() => code(app)).toBe('EXT\nab cd');
  await page.keyboard.press(`${monaco}+Y`);
  await expect.poll(() => code(app)).toBe('EXT\nab cd ef');

  // 改行の文字数は、モデルの改行 (Windows の UA では CRLF) による
  const { state, counts } = await originsInWebAndCli(page, app);
  expect(state).toBe('counted');
  expect(counts.external).toEqual({ inserted: 3, remaining: 3 });
  expect(Object.keys(counts), 'nothing became unknown').toEqual(['total', 'type', 'external']);
  expect(counts.type!.inserted, 'nothing was counted twice').toBe(counts.type!.remaining);
  expect([9, 10]).toContain(counts.type!.remaining);
});
