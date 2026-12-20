import { test, expect, type Locator, type Page } from '@playwright/test';
import { EditorApp, readProofEvents, type ProofEvent } from './helpers/app.js';
import { runVerifyCliWithAnalysis, runVerifyCliWithResult, runVerifyCliWithVerdicts } from './helpers/verifyCli.js';
import { VerifyWebApp, proofNames, recordedOperationsFromCli } from './helpers/verifyWeb.js';

/**
 * typing-proof@2 のタブに、検索と置換が記録される (#1143、ADR-0069 の決定 3)。
 *
 * - 置換は、コードを変えたときだけ `replacePerformed` に残り、その編集より前に、同じ `group` で並ぶ
 * - 置換の文字列の出どころは編集 (`edit.replacementSource`) にも残る。外部から貼った文字列で置換すると、入った文字数の分だけ
 *   外部入力になり、Pure Typing でなくなる。**貼っただけで実行しなければ外部入力にしない** (typing-proof@1 のタブは貼った
 *   時点で記録する。find-widget-paste.spec.ts)
 * - 検索は、検索語を使ったとき (次の一致へ移る・置換する・窓を閉じる) に `searchPerformed` として 1 回残る
 *
 * 検索の窓の状態は Monaco の公開 API ではない (`packages/editor/src/tracking/findController.ts`)。版を上げて読めなくなると
 * 検索が記録されず、置換の出どころが `unknown` になるので、ここが落ちる。いつ記録するかの細かい場合分けは
 * `FindReplaceTracker.test.ts` が持つ。書き出した証明は verify-cli (fast) でも検証する。
 *
 * 記録したものは、検証 Web の「操作の記録」カードと verify-cli の `--result-json` に同じ値で出る (#1145)。凍結 proof で見る
 * ほかの状態 (この版では記録しない・検査を通らなかった) は verify-web-recorded-operations.spec.ts。
 */

const EXTERNAL = 'xy';
const PASTE_MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control';

interface RecordedEdit {
  kind: string;
  group: number;
  replacementSource: string | null;
}

class FindWidget {
  private readonly widget: Locator;
  readonly search: Locator;
  readonly replace: Locator;

  constructor(private readonly app: EditorApp) {
    this.widget = app.page.locator('.monaco-editor .find-widget');
    this.search = this.widget.locator('.find-part textarea.input');
    this.replace = this.widget.locator('.replace-part textarea.input');
  }

  async open(): Promise<void> {
    await this.app.focusEditor();
    await this.app.page.keyboard.press(`${await this.app.monacoModifier()}+F`);
    await expect(this.search).toBeFocused();
  }

  async showReplace(): Promise<void> {
    await this.widget.locator('.button.toggle').click();
    await expect(this.replace).toBeVisible();
  }

  async replaceOne(): Promise<void> {
    await this.widget.locator('.replace-part .codicon-find-replace').click();
  }

  async replaceAll(): Promise<void> {
    await this.widget.locator('.replace-part .codicon-find-replace-all').click();
  }

  async close(): Promise<void> {
    await this.app.page.keyboard.press('Escape');
    await expect(this.widget).not.toHaveClass(/\bvisible\b/);
  }

  /** 外部由来の文字列をクリップボードに置き、欄に実ペーストする。貼れたことを値で確かめる */
  async pasteInto(input: Locator, text: string): Promise<void> {
    await this.app.page.evaluate((t) => navigator.clipboard.writeText(t), text);
    await input.focus();
    await this.app.page.keyboard.press(`${PASTE_MODIFIER}+V`);
    await expect(input).toHaveValue(text);
  }
}

/** typing-proof@2 のタブを開き、`a` を 2 か所に持つコードを打つ */
async function openWithCode(page: Page): Promise<{ app: EditorApp; find: FindWidget }> {
  const app = new EditorApp(page);
  await page.goto('/casual?tcProofSpec=typing-proof@2');
  await app.waitReady();
  expect((await app.snapshot()).tabs.map((tab) => tab.proofSpec)).toEqual(['typing-proof@2']);
  await app.typeCode('a = a;');
  return { app, find: new FindWidget(app) };
}

/** 書き出して verify-cli で検証し、検査に使う値を集める */
async function exportAndVerify(app: EditorApp) {
  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();
  const events = await readProofEvents(zipPath);
  const result = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  const verdict = result.verdicts[0]!;
  expect(verdict.spec).toBe('typing-proof@2');
  const { analysis } = runVerifyCliWithAnalysis(zipPath, ['--mode', 'fast']);
  return {
    events,
    ofType: (type: string): ProofEvent[] => events.filter((event) => event.type === type),
    pureTyping: verdict.assurance.provenance.pureTyping,
    externalInputCount: verdict.processSummary.externalInputCount,
    externalChars: analysis[0]!.analysis.coverage!.editEvidence.recordedSeparatelyChars,
  };
}

const replacements = (events: ProofEvent[]): Array<ProofEvent & { edit: RecordedEdit }> =>
  events.filter(
    (event): event is ProofEvent & { edit: RecordedEdit } =>
      event.type === 'contentChange' && /^replace/.test((event.edit as RecordedEdit).kind)
  );

test('置換欄に外部の xy を貼って a 2 か所をすべて置換すると、外部入力が 4 文字になり、検索語と置換の文字列が編集より前に残る', async ({
  page,
}) => {
  const { app, find } = await openWithCode(page);
  await find.open();
  await find.search.pressSequentially('a');
  await find.showReplace();
  await find.pasteInto(find.replace, EXTERNAL);
  await find.replaceAll();
  await expect.poll(() => app.editorValue()).toContain('xy = xy;');
  await find.close();

  const proof = await exportAndVerify(app);

  const edits = replacements(proof.events);
  expect(edits.map((event) => [event.data, event.edit.kind, event.edit.replacementSource])).toEqual([
    [EXTERNAL, 'replaceAll', 'pasted'],
    [EXTERNAL, 'replaceAll', 'pasted'],
  ]);
  const [record] = proof.ofType('replacePerformed');
  expect(proof.ofType('replacePerformed')).toHaveLength(1);
  expect(record!.data).toEqual({
    query: { text: 'a', length: 1 },
    querySource: 'typed',
    regex: false,
    matchCase: false,
    wholeWord: false,
    replacement: { text: EXTERNAL, length: 2 },
    replacementSource: 'pasted',
    preserveCase: false,
    group: edits[0]!.edit.group,
    matchCount: 2,
  });
  expect(new Set(edits.map((event) => event.edit.group)).size, 'one group for one replacement').toBe(1);
  expect(proof.events.indexOf(record!), 'recorded before its edits').toBeLessThan(proof.events.indexOf(edits[0]!));

  expect(proof.ofType('externalInput'), 'the paste itself is not an external input').toEqual([]);
  expect(proof.pureTyping).toBe(false);
  expect(proof.externalInputCount).toBe(2);
  expect(proof.externalChars).toBe(4);
});

test('外部の文字列ですべて置換した記録が、検証 Web の操作の記録カードと verify-cli に同じ値で出る (#1145)', async ({
  page,
}) => {
  const { app, find } = await openWithCode(page);
  await find.open();
  await find.search.pressSequentially('a');
  await find.showReplace();
  await find.pasteInto(find.replace, EXTERNAL);
  await find.replaceAll();
  await expect.poll(() => app.editorValue()).toContain('xy = xy;');
  await find.close();
  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();

  const cli = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  expect(cli.passed, cli.stdout + cli.stderr).toBe(true);
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([zipPath]);
  const [name] = await proofNames(zipPath);
  await web.readVerdict(name!);
  const shown = await web.recordedOperations();

  expect(shown).toEqual(recordedOperationsFromCli(cli.results[0]!.recordedOperations));
  // 一致するだけでなく、値そのものも操作したとおり (両方が同じ向きに壊れても緑にしない)
  expect(shown.state).toBe('available');
  expect(shown.editCauses).toContainEqual({ kind: 'replaceAll', edits: 2, insertedChars: 4 });
  expect(shown.replacementSources).toEqual([{ source: 'pasted', edits: 2, insertedChars: 4 }]);
  expect(shown.findReplace.filter((entry) => entry.action === 'replace')).toEqual([
    expect.objectContaining({
      texts: ['a', EXTERNAL],
      querySource: 'typed',
      replacementSource: 'pasted',
      matchCount: '2',
    }),
  ]);
  expect(shown.unrecorded).toEqual([]);
  expect(shown.lastProbe, 'the environment is checked at least once, when the recording starts').not.toBeNull();
});

test('置換欄に外部の文字列を貼っても、置換を実行しなければ Pure Typing のまま', async ({ page }) => {
  const { app, find } = await openWithCode(page);
  await find.open();
  await find.search.pressSequentially('a');
  await find.showReplace();
  await find.pasteInto(find.replace, EXTERNAL);
  await find.close();

  const proof = await exportAndVerify(app);

  // 検索は残るが、置換は残らない
  expect(proof.ofType('searchPerformed')).toHaveLength(1);
  expect(proof.ofType('replacePerformed')).toEqual([]);
  expect(proof.ofType('externalInput')).toEqual([]);
  expect(proof.pureTyping).toBe(true);
  expect(proof.externalInputCount).toBe(0);
});

test('検索欄に外部の文字列を貼って次の一致へ移ると、検索語が pasted として残り、Pure Typing のまま', async ({
  page,
}) => {
  const { app, find } = await openWithCode(page);
  await find.open();
  // コードにある文字列を貼ると `internal` になる。コードに無い `A` でも、大文字小文字を区別しない検索は `a` に一致する
  await find.pasteInto(find.search, 'A');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await find.close();

  const proof = await exportAndVerify(app);

  expect(proof.ofType('searchPerformed').map((event) => event.data)).toEqual([
    {
      query: { text: 'A', length: 1 },
      querySource: 'pasted',
      regex: false,
      matchCase: false,
      wholeWord: false,
    },
  ]);
  expect(proof.ofType('externalInput')).toEqual([]);
  expect(proof.pureTyping).toBe(true);
});

test('打った文字列での 1 件の置換は replace として 1 件だけ残り、Pure Typing のまま', async ({ page }) => {
  const { app, find } = await openWithCode(page);
  await find.open();
  await find.search.pressSequentially('a');
  await find.showReplace();
  await find.replace.pressSequentially('bc');
  await find.replaceOne();
  await expect.poll(async () => (await app.editorValue()).match(/bc/g)?.length).toBe(1);
  await find.close();

  const proof = await exportAndVerify(app);

  expect(
    replacements(proof.events).map((event) => [event.data, event.edit.kind, event.edit.replacementSource])
  ).toEqual([['bc', 'replace', 'typed']]);
  expect(proof.ofType('replacePerformed').map((event) => event.data)).toEqual([
    expect.objectContaining({
      query: { text: 'a', length: 1 },
      replacement: { text: 'bc', length: 2 },
      replacementSource: 'typed',
      matchCount: 1,
    }),
  ]);
  expect(proof.pureTyping).toBe(true);
  expect(proof.externalInputCount).toBe(0);
});

test('検索欄に貼った外部の文字列をコピーしてコードに貼ると、外部からの貼り付けとして残る', async ({ page }) => {
  const LAUNDERED = 'LAUNDERED_VIA_FIND_INPUT';
  const { app, find } = await openWithCode(page);
  await find.open();
  await find.pasteInto(find.search, LAUNDERED);
  await page.keyboard.press(`${PASTE_MODIFIER}+A`);
  await page.keyboard.press(`${PASTE_MODIFIER}+C`);
  await find.close();
  await app.focusEditor();
  await page.keyboard.press(`${PASTE_MODIFIER}+V`);
  await expect.poll(() => app.editorValue()).toContain(LAUNDERED);

  const proof = await exportAndVerify(app);

  // 検索語そのものは残っている (残ったうえで、内部の文字列としては扱わない)
  expect(proof.ofType('searchPerformed').map((event) => event.data)).toEqual([
    expect.objectContaining({ query: { text: LAUNDERED, length: LAUNDERED.length }, querySource: 'pasted' }),
  ]);
  expect(proof.ofType('externalInput').map((event) => [event.inputType, event.data])).toEqual([
    ['insertFromPaste', LAUNDERED],
  ]);
  expect(proof.pureTyping).toBe(false);
});
