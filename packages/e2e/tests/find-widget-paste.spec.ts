import { test, expect, type Locator } from '@playwright/test';
import { EditorApp, readProofEvents, type ProofEvent } from './helpers/app.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';

/**
 * Monaco の検索・置換ウィジェットへの貼り付け (#732)。
 *
 * - 検索欄へ貼ってもコードは変わらないので、コードのカーソル位置への externalInput / contentChange を
 *   記録せず、コードを打っただけの proof は Pure Typing のまま
 * - 置換欄へ貼った文字列は「すべて置換」でコードに入る (置換の編集は replaceContent で、貼り付けとしては
 *   残らない) ので、typing-proof@1 のタブでは貼った時点で externalInput / insertFromPaste として記録し、
 *   Pure Typing でなくなる (既定の typing-proof@2 は置換した編集が出どころを持つ。find-replace-recording.spec.ts)
 *
 * どちらも実 Monaco のウィジェットに実ペースト (クリップボード → Cmd/Ctrl+V) する。貼れたことを
 * 入力欄の値で確かめてから proof を見る (貼れていないのに「記録されない」で通らないように)。
 * コードへの貼り付け (ウィジェットの外) は external-paste.spec.ts が確かめる。
 *
 * 検証は verify-cli (fast): 検索欄へ貼った proof は pureTyping、置換欄へ貼って「すべて置換」した proof は pureTyping でない。
 * 検索欄に貼って copy した文字列をコードへ貼っても insertFromInternalPaste にならない (洗浄の経路の負のオラクル)。
 * Monaco の Cmd/Ctrl+F は UA で選ぶ (headless Chromium は mac でも Control)。
 */

const SEARCH_TERM = 'EXTERNAL_SEARCH_TERM';
const REPLACEMENT = 'EXTERNAL_REPLACEMENT_VALUE';

/** 貼り付けの修飾キー (ブラウザの貼り付けは OS で決まる。mac=Meta, それ以外=Control) */
const PASTE_MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control';

function findInput(app: EditorApp): Locator {
  return app.page.locator('.monaco-editor .find-widget .find-part textarea.input');
}

function replaceInput(app: EditorApp): Locator {
  return app.page.locator('.monaco-editor .find-widget .replace-part textarea.input');
}

/**
 * 検索ウィジェットを開いて検索欄にフォーカスを置く。Monaco の Cmd/Ctrl+F は Monaco 自身が UA から
 * 決めるので (headless Chromium の UA は mac でも Macintosh を含まず Control になる)、UA で選ぶ
 */
async function openFindWidget(app: EditorApp): Promise<void> {
  await app.focusEditor();
  const modifier = await app.page.evaluate(() => (navigator.userAgent.includes('Macintosh') ? 'Meta' : 'Control'));
  await app.page.keyboard.press(`${modifier}+F`);
  await expect(findInput(app)).toBeFocused();
}

/** 外部由来のテキストをクリップボードに置き、input に実ペーストする */
async function pasteInto(app: EditorApp, input: Locator, text: string): Promise<void> {
  await app.page.evaluate((t) => navigator.clipboard.writeText(t), text);
  await input.focus();
  await app.page.keyboard.press(`${PASTE_MODIFIER}+V`);
  await expect(input).toHaveValue(text);
}

/** ソースへの編集として記録されたイベント (externalInput / contentChange) のうち data に text を含むもの */
function codeEventsContaining(events: ProofEvent[], text: string): ProofEvent[] {
  return events.filter(
    (e) => (e.type === 'externalInput' || e.type === 'contentChange') && String(e.data ?? '').includes(text)
  );
}

test('検索欄への貼り付けは記録せず、コードを打っただけの proof は Pure Typing のまま', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int foo = 1;\n');

  await openFindWidget(app);
  await pasteInto(app, findInput(app), SEARCH_TERM);
  await page.keyboard.press('Escape');
  // 検索欄に貼っただけなのでコードは変わらない
  expect(await app.editorValue()).not.toContain(SEARCH_TERM);

  const zipPath = await app.exportAllTabs();
  const events = await readProofEvents(zipPath);
  expect(codeEventsContaining(events, SEARCH_TERM)).toEqual([]);
  expect(events.filter((e) => e.type === 'externalInput')).toEqual([]);

  const result = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(result.verdicts[0]!.assurance.provenance.pureTyping).toBe(true);
  expect(result.verdicts[0]!.processSummary.externalInputCount).toBe(0);
});

test('typing-proof@1 のタブでは、置換欄への貼り付けは外部ペーストとして記録され、すべて置換した proof は Pure Typing でなくなる', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await page.goto('/casual?tcProofSpec=typing-proof@1');
  await app.waitReady();
  await app.typeCode('int foo = 1;\n');

  await openFindWidget(app);
  // 検索語は打つ (貼らない)。置換欄だけが外部由来
  await findInput(app).pressSequentially('foo');
  await page.locator('.monaco-editor .find-widget .button.toggle').click();
  await pasteInto(app, replaceInput(app), REPLACEMENT);
  await page.locator('.monaco-editor .find-widget .replace-part .codicon-find-replace-all').click();
  await page.keyboard.press('Escape');
  await expect.poll(() => app.editorValue()).toContain(`int ${REPLACEMENT} = 1;`);

  const zipPath = await app.exportAllTabs();
  const events = await readProofEvents(zipPath);
  const paste = events.find((e) => e.type === 'externalInput' && e.inputType === 'insertFromPaste');
  expect(paste, 'the paste into the replace input should be recorded as an external paste').toBeTruthy();
  expect(paste?.data).toBe(REPLACEMENT);

  const result = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
  // チェーンは valid (貼り付けは改ざんではない)
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(result.verdicts[0]!.assurance.provenance.pureTyping).toBe(false);
  expect(result.verdicts[0]!.processSummary.externalInputCount).toBeGreaterThan(0);
});

test('検索欄に貼って copy した外部の文字列をコードへ貼ると、内部ペーストにならず外部ペーストとして残る', async ({
  page,
}) => {
  // 洗浄の経路の負のオラクル: 検索欄への貼り付けは記録しないので、検索欄で copy した文字列を内部のコピーと
  // して登録すると、外部の文字列が insertFromInternalPaste (Pure Typing のまま) でコードに入ってしまう
  const LAUNDERED = 'LAUNDERED_VIA_FIND_INPUT';
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int foo = 1;\n');

  await openFindWidget(app);
  await pasteInto(app, findInput(app), LAUNDERED);
  await page.keyboard.press(`${PASTE_MODIFIER}+A`);
  await page.keyboard.press(`${PASTE_MODIFIER}+C`);
  await page.keyboard.press('Escape');
  // 検索欄で copy した文字列がクリップボードにあるまま、コードへ貼る
  await app.focusEditor();
  await page.keyboard.press(`${PASTE_MODIFIER}+V`);
  await expect.poll(() => app.editorValue()).toContain(LAUNDERED);

  const zipPath = await app.exportAllTabs();
  const events = await readProofEvents(zipPath);
  expect(codeEventsContaining(events, LAUNDERED).filter((e) => e.inputType === 'insertFromInternalPaste')).toEqual([]);
  const paste = events.find((e) => e.type === 'externalInput' && e.inputType === 'insertFromPaste');
  expect(paste?.data, 'the paste into the code should stay an external paste').toBe(LAUNDERED);

  const result = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(result.verdicts[0]!.assurance.provenance.pureTyping).toBe(false);
});
