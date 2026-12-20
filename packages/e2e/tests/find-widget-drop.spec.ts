import { test, expect, type Page } from '@playwright/test';
import { EditorApp, readProofEvents, type EditorSnapshotTab } from './helpers/app.js';
import { DROP_TARGET, centerOf, externalTextDrag } from './helpers/externalTextDrag.js';
import { FindWidget } from './helpers/findWidget.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';

/**
 * 検索・置換の窓へ外から落とした文字列 (#1217)。落とした欄に入り (ほかの入力欄へのドロップと同じ)、コードは変わらない。
 * 記録は欄への貼り付け (find-widget-paste.spec.ts と find-replace-recording.spec.ts) と同じ:
 *
 * - 検索欄へのドロップは外部入力として記録しない
 * - 置換欄に落とした文字列で置換すると、外部入力は 1 件。typing-proof@1 のタブは落とした時点、typing-proof@2 のタブは
 *   置換した編集が持ち、置換しなければ残らない
 * - 検索欄の文字列を置換欄へ引いたときも同じで、二重に数えない
 *
 * コードの上へのドロップは external-text-drop.spec.ts、落としたタブと置換したタブが違うときは
 * replace-source-across-tabs.spec.ts が見る。ドロップは CDP で起こす (OS のアプリからの実機のドラッグでは確かめていない)。
 */

type ProofSpec = EditorSnapshotTab['proofSpec'];

const EXTERNAL = 'xy';
const CODE = 'a = b;';

/** 仕様を指定したタブを開いて `CODE` を打ち、検索と置換の欄を出す */
async function openWithFindWidget(page: Page, spec: ProofSpec): Promise<{ app: EditorApp; find: FindWidget }> {
  const app = new EditorApp(page);
  await page.goto(`/casual?tcProofSpec=${spec}`);
  await app.waitReady();
  expect((await app.snapshot()).tabs.map((tab) => tab.proofSpec)).toEqual([spec]);
  await app.typeCode(CODE);
  const find = new FindWidget(app);
  await find.open();
  await find.showReplace();
  return { app, find };
}

async function expectCodeUnchanged(app: EditorApp): Promise<void> {
  await app.expectConsistent();
  expect((await app.snapshot()).tabs[0]!.content).toBe(CODE);
}

/** 書き出して verify-cli で検証し、外部入力の記録と判定を集める */
async function exportAndVerify(app: EditorApp) {
  const zipPath = await app.exportAllTabs();
  const events = await readProofEvents(zipPath);
  const result = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  const { assurance, processSummary } = result.verdicts[0]!;
  return {
    events,
    externalInputs: events.filter((e) => e.type === 'externalInput').map((e) => [e.inputType, e.data]),
    pureTyping: assurance.provenance.pureTyping,
    externalInputCount: processSummary.externalInputCount,
  };
}

for (const spec of ['typing-proof@1', 'typing-proof@2'] as const) {
  test(`${spec}: 検索欄に落とした文字列は検索欄に入り、コードは変わらず、外部入力として記録しない`, async ({
    page,
  }) => {
    const { app, find } = await openWithFindWidget(page, spec);
    await find.dropInto(find.search, EXTERNAL);
    await expectCodeUnchanged(app);
    await find.close();

    const proof = await exportAndVerify(app);
    expect(proof.externalInputs).toEqual([]);
    expect(proof.pureTyping).toBe(true);
    expect(proof.externalInputCount).toBe(0);
  });
}

const REPLACED: ReadonlyArray<{ spec: ProofSpec; externalInputs: unknown[]; replacementSource: string | undefined }> = [
  { spec: 'typing-proof@1', externalInputs: [['insertFromDrop', EXTERNAL]], replacementSource: undefined },
  { spec: 'typing-proof@2', externalInputs: [], replacementSource: 'pasted' },
];

for (const { spec, externalInputs, replacementSource } of REPLACED) {
  test(`${spec}: 置換欄に落とした文字列は置換欄に入ってコードを変えず、その文字列で置換すると外部入力が 1 件になる`, async ({
    page,
  }) => {
    const { app, find } = await openWithFindWidget(page, spec);
    await find.search.pressSequentially('a');
    await find.dropInto(find.replace, EXTERNAL);
    await expectCodeUnchanged(app);
    await find.replaceAll();
    await expect.poll(() => app.editorValue()).toBe('xy = b;');
    await find.close();

    const proof = await exportAndVerify(app);
    expect(proof.externalInputs).toEqual(externalInputs);
    const edits = proof.events.filter((e) => e.type === 'contentChange' && e.data === EXTERNAL);
    expect(edits.map((e) => (e.edit as { replacementSource?: string } | undefined)?.replacementSource)).toEqual([
      replacementSource,
    ]);
    expect(proof.pureTyping).toBe(false);
    expect(proof.externalInputCount).toBe(1);
  });
}

test('typing-proof@1: 検索欄の文字列をマウスで置換欄へ引いて置換しても、外部入力は落とした時点の 1 件だけ', async ({
  page,
}) => {
  const moved = 'abcdefgh';
  const { app, find } = await openWithFindWidget(page, 'typing-proof@1');
  await find.search.pressSequentially(moved);
  await find.search.press('ControlOrMeta+A');
  const from = (await find.search.boundingBox())!;
  await page.mouse.move(from.x + 25, from.y + from.height / 2);
  await page.mouse.down();
  // mac の Chromium は、選んだ文字列の上で少し押し続けてから動かさないと、ドラッグにせず選び直す
  await page.waitForTimeout(400);
  const to = await centerOf(find.replace);
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
  await expect(find.replace).toHaveValue(moved);
  await expect(find.search).toHaveValue('');
  await find.search.pressSequentially('a');
  await find.replaceAll();
  await expect.poll(() => app.editorValue()).toBe(`${moved} = b;`);
  await find.close();

  const proof = await exportAndVerify(app);
  expect(proof.externalInputs).toEqual([['insertFromDrop', moved]]);
  expect(proof.externalInputCount).toBe(1);
  expect(proof.pureTyping).toBe(false);
});

test('typing-proof@2: 置換欄に文字列を落としても、置換しなければ外部入力は残らず Pure Typing のまま', async ({
  page,
}) => {
  const { app, find } = await openWithFindWidget(page, 'typing-proof@2');
  await find.search.pressSequentially('a');
  await find.dropInto(find.replace, EXTERNAL);
  await expectCodeUnchanged(app);
  await find.close();

  const proof = await exportAndVerify(app);
  expect(proof.externalInputs).toEqual([]);
  expect(proof.pureTyping).toBe(true);
  expect(proof.externalInputCount).toBe(0);
});

test('窓の欄でない所 (ボタン) に落とした文字列はどこにも入らず記録もされず、窓の上では落とす先の表示を出さない', async ({
  page,
}) => {
  const { app, find } = await openWithFindWidget(page, 'typing-proof@1');
  const drag = await externalTextDrag(page, EXTERNAL);
  const code = (await page.locator('.monaco-editor .view-line').first().boundingBox())!;
  for (const target of [find.search, find.closeButton]) {
    await drag({ x: code.x + 5, y: code.y + code.height / 2 }, 'dragEnter', 'dragOver');
    await expect(page.locator(DROP_TARGET)).toHaveCount(1);
    // 別の要素に移った最初の 1 回は、Chromium は dragenter だけを起こす (実際のドラッグでは dragOver が続けて届く)
    await drag(await centerOf(target), 'dragOver', 'dragOver');
    await expect(page.locator(DROP_TARGET)).toHaveCount(0);
  }
  await drag(await centerOf(find.closeButton), 'drop');
  await expectCodeUnchanged(app);
  await expect(find.search).toHaveValue('');
  await expect(find.replace).toHaveValue('');
  await find.close();

  const proof = await exportAndVerify(app);
  expect(proof.externalInputs).toEqual([]);
  expect(proof.pureTyping).toBe(true);
});
