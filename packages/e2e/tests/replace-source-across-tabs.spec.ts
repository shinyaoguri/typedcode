import { test, expect, type Page } from '@playwright/test';
import { EditorApp, readAllProofEvents, type EditorSnapshotTab, type ProofEvent } from './helpers/app.js';
import { FindWidget, PASTE_MODIFIER } from './helpers/findWidget.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';

/**
 * 置換欄に文字列を入れたタブと、置換を実行したタブが違うときの外部入力の記録 (#1195)。検索の窓は全タブで 1 つなので、
 * 片方のタブで貼った文字列を、もう片方のタブのコードへ入れられる。
 *
 * - 編集に出どころを残せないタブ (typing-proof@1 と legacy) に、外部から貼った文字列での置換が入るときは、その編集より前に
 *   `externalInput` / `insertFromPaste` が 1 回だけ残り、Pure Typing でなくなる。貼った時点で残したタブでは重ねない
 * - 打った文字列と、コードからコピーした文字列での置換は、タブをまたいでも Pure Typing のまま
 *
 * 外から落とした文字列でも同じこと (#1217) は 1 組で見る。
 *
 * 判定は、書き出した証明を verify-cli (fast) にかけた結果で見る。1 つのタブの中での貼り付けと置換は
 * find-widget-paste.spec.ts (typing-proof@1) と find-replace-recording.spec.ts (typing-proof@2)、ドロップと置換は
 * find-widget-drop.spec.ts、記録する条件の細かい場合分けは `FindReplaceTracker.test.ts` が持つ。
 */

type ProofSpec = EditorSnapshotTab['proofSpec'];

const EXTERNAL = 'xy';
/** どのタブにも打つコード。`a` と `b` を別の文字列で探せる */
const CODE = 'a = b;';

/** verify-cli の `spec` (legacy だけ名前が違う) */
const CLI_SPEC: Readonly<Record<ProofSpec, string>> = {
  legacy: 'legacy-typing-proof@1.2.0',
  'typing-proof@1': 'typing-proof@1',
  'typing-proof@2': 'typing-proof@2',
};

interface OpenTab {
  id: string;
  /** 書き出した ZIP の中の proof の名前 */
  proofName: string;
}

/**
 * 仕様を指定してタブを 1 つずつ開き、それぞれに `CODE` を打つ。新しいタブの仕様は作る時点の URL のクエリ (dev の上書き) が
 * 決めるので、作る前に書き換える
 */
async function openTabs(page: Page, specs: readonly ProofSpec[]): Promise<{ app: EditorApp; tabs: OpenTab[] }> {
  const app = new EditorApp(page);
  for (const [index, spec] of specs.entries()) {
    const url = `/casual?tcProofSpec=${spec}`;
    if (index === 0) {
      await page.goto(url);
      await app.waitReady();
    } else {
      await page.evaluate((next) => window.history.replaceState(null, '', next), url);
      await app.addTab();
    }
    await app.typeCode(CODE);
    await expect.poll(() => app.editorValue()).toBe(CODE);
  }
  const opened = (await app.snapshot()).tabs;
  expect(opened.map((tab) => tab.proofSpec)).toEqual(specs);
  const tabs = opened.map(({ id, filename }) => ({ id, proofName: `${filename.replace(/\.[^.]+$/, '')}_proof.json` }));
  return { app, tabs };
}

/** 検索語を入れ直して「すべて置換」し、コードが `after` になるのを待つ */
async function replaceAll(app: EditorApp, find: FindWidget, query: string, after: string): Promise<void> {
  await find.search.press('ControlOrMeta+A');
  await find.search.pressSequentially(query);
  await expect(find.search).toHaveValue(query);
  await find.replaceAll();
  await expect.poll(() => app.editorValue()).toBe(after);
}

/** 書き出して verify-cli で検証し、タブごとの判定と、貼り付け・ドロップの記録を集める (タブの順) */
async function exportAndVerify(app: EditorApp, tabs: readonly OpenTab[]) {
  const zipPath = await app.exportAllTabs();
  const events = await readAllProofEvents(zipPath);
  const result = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  return tabs.map(({ proofName }) => {
    const verdict = result.verdicts.find((entry) => entry.filename === proofName);
    const recorded = events.get(proofName);
    if (!verdict || !recorded) throw new Error(`no proof named ${proofName} in ${[...events.keys()].join(', ')}`);
    return {
      events: recorded,
      spec: verdict.spec,
      pureTyping: verdict.assurance.provenance.pureTyping,
      externalInputCount: verdict.processSummary.externalInputCount,
      externalInputs: externalInputs(recorded).map((event) => [event.inputType, event.data]),
    };
  });
}

const externalInputs = (events: readonly ProofEvent[]) => events.filter((event) => event.type === 'externalInput');
const editsInserting = (events: readonly ProofEvent[], text: string) =>
  events.filter((event) => event.type === 'contentChange' && event.data === text);

const PASTED_ELSEWHERE: ReadonlyArray<{
  pastedIn: ProofSpec;
  replacedIn: ProofSpec;
  /** 貼っただけのタブに残るもの。typing-proof@2 は、置換を実行しなければ外部入力にしない */
  leftInPastedTab: { pureTyping: boolean; externalInputs: unknown[] };
}> = [
  {
    pastedIn: 'typing-proof@2',
    replacedIn: 'typing-proof@1',
    leftInPastedTab: { pureTyping: true, externalInputs: [] },
  },
  {
    pastedIn: 'typing-proof@2',
    replacedIn: 'legacy',
    leftInPastedTab: { pureTyping: true, externalInputs: [] },
  },
  {
    pastedIn: 'typing-proof@1',
    replacedIn: 'typing-proof@1',
    leftInPastedTab: { pureTyping: false, externalInputs: [['insertFromPaste', EXTERNAL]] },
  },
];

for (const { pastedIn, replacedIn, leftInPastedTab } of PASTED_ELSEWHERE) {
  test(`${pastedIn} のタブの置換欄に貼った外部の文字列で、別の ${replacedIn} のタブを 2 回置換すると、置換したタブに外部入力が 1 回だけ、編集より前に残る`, async ({
    page,
  }) => {
    const { app, tabs } = await openTabs(page, [pastedIn, replacedIn]);
    const [source, target] = tabs as [OpenTab, OpenTab];
    const find = new FindWidget(app);
    await app.switchToTab(source.id);
    await find.open();
    await find.showReplace();
    await find.pasteInto(find.replace, EXTERNAL);

    await app.switchToTab(target.id);
    await replaceAll(app, find, 'a', 'xy = b;');
    await replaceAll(app, find, 'b', 'xy = xy;');
    await find.close();

    const [pasted, replaced] = await exportAndVerify(app, tabs);
    expect(replaced!.spec).toBe(CLI_SPEC[replacedIn]);
    expect(replaced!.externalInputs).toEqual([['insertFromPaste', EXTERNAL]]);
    expect(replaced!.pureTyping).toBe(false);
    expect(replaced!.externalInputCount).toBe(1);
    const [input] = externalInputs(replaced!.events);
    const edits = editsInserting(replaced!.events, EXTERNAL);
    expect(edits).toHaveLength(2);
    expect(replaced!.events.indexOf(input!), 'recorded before the first replacement').toBeLessThan(
      replaced!.events.indexOf(edits[0]!)
    );

    expect(pasted!.spec).toBe(CLI_SPEC[pastedIn]);
    expect({ pureTyping: pasted!.pureTyping, externalInputs: pasted!.externalInputs }).toEqual(leftInPastedTab);
  });
}

test('typing-proof@2 のタブの置換欄に落とした外部の文字列で、別の typing-proof@1 のタブを置換しても、置換したタブに外部入力が 1 回だけ残る', async ({
  page,
}) => {
  const { app, tabs } = await openTabs(page, ['typing-proof@2', 'typing-proof@1']);
  const [source, target] = tabs as [OpenTab, OpenTab];
  const find = new FindWidget(app);
  await app.switchToTab(source.id);
  await find.open();
  await find.showReplace();
  await find.dropInto(find.replace, EXTERNAL);
  await app.switchToTab(target.id);
  await replaceAll(app, find, 'a', 'xy = b;');
  await find.close();

  const [dropped, replaced] = await exportAndVerify(app, tabs);
  expect({ pureTyping: dropped!.pureTyping, externalInputs: dropped!.externalInputs }).toEqual({
    pureTyping: true,
    externalInputs: [],
  });
  // 記録の形は、別のタブで貼ったときと同じ (どう入れたかではなく、外部の文字列がコードに入ることを残す)
  expect(replaced!.externalInputs).toEqual([['insertFromPaste', EXTERNAL]]);
  expect(replaced!.externalInputCount).toBe(1);
  expect(replaced!.pureTyping).toBe(false);
});

test('typing-proof@1 のタブで置換欄に貼り、同じタブで置換しても、外部入力は貼った時点の 1 回だけ', async ({ page }) => {
  const { app, tabs } = await openTabs(page, ['typing-proof@1']);
  const find = new FindWidget(app);
  await find.open();
  await find.showReplace();
  await find.pasteInto(find.replace, EXTERNAL);
  await replaceAll(app, find, 'a', 'xy = b;');
  await find.close();

  const [proof] = await exportAndVerify(app, tabs);
  expect(proof!.externalInputs).toEqual([['insertFromPaste', EXTERNAL]]);
  expect(proof!.externalInputCount).toBe(1);
  expect(proof!.pureTyping).toBe(false);
});

test('typing-proof@2 のタブで貼って置換した結果は、間に typing-proof@1 のタブで同じ文字列を置換しても変わらない', async ({
  page,
}) => {
  const { app, tabs } = await openTabs(page, ['typing-proof@2', 'typing-proof@1']);
  const [source, other] = tabs as [OpenTab, OpenTab];
  const find = new FindWidget(app);
  await app.switchToTab(source.id);
  await find.open();
  await find.showReplace();
  await find.pasteInto(find.replace, EXTERNAL);
  await app.switchToTab(other.id);
  await replaceAll(app, find, 'a', 'xy = b;');
  await app.switchToTab(source.id);
  await replaceAll(app, find, 'a', 'xy = b;');
  await find.close();

  const [proof] = await exportAndVerify(app, tabs);
  expect(proof!.spec).toBe('typing-proof@2');
  expect(proof!.externalInputs, 'the edit itself carries the source').toEqual([]);
  expect(editsInserting(proof!.events, EXTERNAL).map((event) => event.edit)).toEqual([
    expect.objectContaining({ kind: 'replaceAll', replacementSource: 'pasted' }),
  ]);
  expect(proof!.pureTyping).toBe(false);
  expect(proof!.externalInputCount).toBe(1);
});

test.describe('外部の文字列でない置換', () => {
  /** typing-proof@2 のタブで置換欄に入れた文字列を、typing-proof@1 と legacy のタブのコードに入れて、書き出す */
  async function replaceInOtherTabs(
    page: Page,
    fillReplaceField: (app: EditorApp, find: FindWidget) => Promise<string>
  ) {
    const { app, tabs } = await openTabs(page, ['typing-proof@2', 'typing-proof@1', 'legacy']);
    const [source, ...targets] = tabs as [OpenTab, OpenTab, OpenTab];
    const find = new FindWidget(app);
    await app.switchToTab(source.id);
    const text = await fillReplaceField(app, find);
    for (const target of targets) {
      await app.switchToTab(target.id);
      await replaceAll(app, find, 'a', `${text} = b;`);
    }
    await find.close();
    const proofs = await exportAndVerify(app, tabs);
    for (const proof of proofs.slice(1)) expect(editsInserting(proof.events, text), proof.spec!).toHaveLength(1);
    return proofs.map(({ spec, pureTyping, externalInputCount }) => ({ spec, pureTyping, externalInputCount }));
  }

  const PURE = Object.values(CLI_SPEC)
    .reverse()
    .map((spec) => ({ spec, pureTyping: true, externalInputCount: 0 }));

  test('置換欄に打った文字列での置換は、タブをまたいでも Pure Typing のまま', async ({ page }) => {
    const proofs = await replaceInOtherTabs(page, async (_app, find) => {
      await find.open();
      await find.showReplace();
      await find.replace.pressSequentially('cd');
      return 'cd';
    });
    expect(proofs).toEqual(PURE);
  });

  test('コードからコピーして置換欄に貼った文字列での置換は、タブをまたいでも Pure Typing のまま', async ({ page }) => {
    const proofs = await replaceInOtherTabs(page, async (app, find) => {
      // 末尾の `b;` を選んでコピーする。クリップボードの中身はキーで作る (外から書き込まない)
      await app.focusEditor();
      await page.keyboard.press('End');
      await page.keyboard.press('Shift+ArrowLeft');
      await page.keyboard.press('Shift+ArrowLeft');
      await page.keyboard.press(`${PASTE_MODIFIER}+C`);
      await find.open();
      await find.showReplace();
      await find.pasteClipboardInto(find.replace, 'b;');
      return 'b;';
    });
    expect(proofs).toEqual(PURE);
  });
});
