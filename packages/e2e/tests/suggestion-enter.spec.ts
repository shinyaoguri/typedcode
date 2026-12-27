import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { EditorApp, readProofEvents } from './helpers/app.js';
import { documentState, editorGroup, openAuthorFolder, openFromExplorer, TWO_PROBLEMS } from './helpers/author.js';
import { declarations, suggestions, waitForAutoSuggestRequest } from './helpers/typingAssist.js';

/**
 * 打った単語そのものが候補に出ているとき、Enter は候補の確定ではなく改行になる (#1468)。
 *
 * Monaco は候補を求めた時点の単語 (`a`) だけを候補から外し、語の一覧は Worker の準備ができてから本文で作る。準備の間に
 * `abc` まで打つと `abc` 自身が候補に残る。Worker の読み込みを止めておいて、その並びを必ず起こす。本文が変わる候補を Enter で
 * 確定できることは monaco-edit-reasons.spec.ts が見る。
 */

/** Monaco の語の一覧を作る Worker の読み込みを止める。返す関数で再開する */
async function holdEditorWorker(context: BrowserContext): Promise<() => void> {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await context.route(/editor\.worker\.js\?worker_file/, async (route) => {
    await released;
    await route.continue();
  });
  return release;
}

/** 候補が `abc` の 1 つだけ出ている */
async function expectOwnWordSuggestion(page: Page): Promise<void> {
  await expect(suggestions(page)).toHaveCount(1);
  await expect(suggestions(page)).toHaveAttribute('aria-label', /^abc\b/);
}

test('editor: 打った単語そのものが候補に出ていても、Enter で改行できる', async ({ page, context }) => {
  const release = await holdEditorWorker(context);
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.focusEditor();
  // 打ち終えた `abc` が候補に残るのは、`a` で候補を聞き、返事の前に残りを打ったとき。3 文字を続けて打つと、負荷が高いときは
  // 聞くのが `abc` の後まで遅れ、候補が出ない (#1543)
  await page.keyboard.type('a');
  await waitForAutoSuggestRequest(page);
  await page.keyboard.type('bc', { delay: 12 });
  release();
  await expectOwnWordSuggestion(page);
  await page.keyboard.press('Enter');
  await page.keyboard.type('def', { delay: 12 });
  await expect.poll(async () => (await app.snapshot()).tabs[0]!.content.replaceAll('\r\n', '\n')).toBe('abc\ndef');

  await app.waitForSynced();
  const [declared] = declarations(await readProofEvents(await app.exportAllTabs()));
  expect(declared).toMatchObject({ acceptSuggestionOnEnter: 'smart' });
});

test('/author: 打ち終えた単語が候補に出ていても、Enter で改行できる', async ({ page }) => {
  const solution = 'p1-解答.c';
  await openAuthorFolder(page, 'e2e-material-1468', { ...TWO_PROBLEMS, [solution]: '\nabc\n' });
  await openFromExplorer(page, solution, 'solution');
  await editorGroup(page, 0)
    .locator('.view-lines')
    .click({ position: { x: 5, y: 5 } });
  // ほかの行にある単語は、1 文字目で候補に出て、打ち終えても残る
  await page.keyboard.type('a');
  await expectOwnWordSuggestion(page);
  await page.keyboard.type('bc', { delay: 12 });
  await expectOwnWordSuggestion(page);
  await page.keyboard.press('Enter');
  await page.keyboard.type('def', { delay: 12 });
  await expect.poll(async () => (await documentState(page, solution))?.text).toBe('abc\ndef\nabc\n');
});
