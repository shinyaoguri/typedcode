import { basename } from 'node:path';
import { test, expect } from '@playwright/test';
import { EditorApp, readAllProofEvents, readProofEvents } from './helpers/app.js';
import { ClipboardEditor } from './helpers/clipboardEditor.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';
import { VerifyWebApp, expectWebCliParity } from './helpers/verifyWeb.js';

/**
 * 内部ペースト: エディタ内で自分が書いた内容をコピペすると、SessionContentRegistry の
 * 照合で insertFromInternalPaste (許可) に格下げされ、外部ペーストと違って Pure Typing を
 * 崩さない (ADR の不変条件 #4 = ピュアタイピング判定の入口の実地検証)。
 *
 * 証明は 1 つのタブの記録なので、別のタブから貼った文字列の出所は、貼った側の証明だけでは確かめられない。その貼り付けを、
 * 外部入力とも確認済みとも言わずに分けて出すことを、検証 Web (`data-input-origin`) と verify-cli の両方で見る。
 * 数え方の細かい場合分けは shared の `internalPasteOrigin.test.ts` が持つ。
 */
test('内部コピペは insertFromInternalPaste として許可され Pure Typing: YES を保つ', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int helper = 7;');
  await app.selectAllCopyPaste();

  const zipPath = await app.exportAllTabs();

  // proof に insertFromInternalPaste の監査イベントが残っている。
  const events = await readProofEvents(zipPath);
  const internal = events.find((e) => e.inputType === 'insertFromInternalPaste');
  expect(internal, 'insertFromInternalPaste audit event should be recorded').toBeTruthy();
  // 外部ペースト (insertFromPaste) は無いこと。
  expect(events.some((e) => e.inputType === 'insertFromPaste')).toBe(false);

  const result = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  // 自分のコードの内部コピペは外部入力扱いにならない。
  expect(result.verdicts[0]!.assurance.provenance.pureTyping).toBe(true);
  expect(result.verdicts[0]!.processSummary.externalInputCount).toBe(0);
});

for (const spec of ['typing-proof@1', 'typing-proof@2'] as const) {
  test(`${spec}: 複数行の貼り付けを、同じタブの写し・別のタブの写し・外部からの貼り付けで分けて出す`, async ({
    page,
  }) => {
    const editor = await ClipboardEditor.open(page, spec);
    const { app } = editor;
    const newline = await app.monacoNewline();
    const OWN = `int a;${newline}int b;`;
    const OUTSIDE = `int x;${newline}int y;`;
    // 開いているどれかのタブに同じ文字列があると、外部から貼っても内部の貼り付けと記録されるので、タブごとに変える
    const OUTSIDE_ELSEWHERE = `int p;${newline}int q;`;

    // 1 つ目のタブ: 2 行を打ち、同じタブの中でコピーして貼る
    await app.typeCode('int a;\nint b;');
    await editor.expectCode(OWN);
    await editor.press('Mod+A');
    await editor.copy();
    await editor.press('ArrowRight');
    await editor.paste(OWN + OWN);

    // 2 つ目: 1 つ目でコピーした 2 行だけを貼る
    await app.addTab();
    await app.focusEditor();
    await editor.paste(OWN);

    // 3 つ目: その 2 行と、エディタの外の 2 行を貼る
    await app.addTab();
    await app.focusEditor();
    await editor.paste(OWN);
    await app.pasteExternalText(OUTSIDE);
    await editor.expectCode(OWN + OUTSIDE);

    // 4 つ目: エディタの外の 2 行だけを貼る
    await app.addTab();
    await app.pasteExternalText(OUTSIDE_ELSEWHERE);
    await editor.expectCode(OUTSIDE_ELSEWHERE);

    const tabs = (await app.snapshot()).tabs;
    expect(tabs.map((tab) => tab.proofSpec)).toEqual([spec, spec, spec, spec]);
    const names = tabs.map(({ filename }) => `${filename.replace(/\.[^.]+$/, '')}_proof.json`);
    await app.waitForSynced();
    const zipPath = await app.exportAllTabs();

    const cli = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
    expect(cli.passed, cli.stdout + cli.stderr).toBe(true);
    expect(
      names.map((name) => {
        const { assurance, processSummary } = cli.verdicts.find(({ filename }) => basename(filename) === name)!;
        return {
          origin: processSummary.inputOrigin,
          pureTyping: assurance.provenance.pureTyping,
          external: processSummary.externalInputCount,
          unverified: processSummary.unverifiedInternalPasteCount,
          verified: processSummary.verifiedInternalPasteCount,
        };
      })
    ).toEqual([
      { origin: 'pure-typing', pureTyping: true, external: 0, unverified: 0, verified: 1 },
      { origin: 'unverified-internal-paste', pureTyping: false, external: 1, unverified: 1, verified: 0 },
      { origin: 'mixed', pureTyping: false, external: 3, unverified: 1, verified: 0 },
      { origin: 'external', pureTyping: false, external: 2, unverified: 0, verified: 0 },
    ]);

    const web = new VerifyWebApp(page);
    await web.open('fast');
    await web.load([zipPath]);
    const verdicts = [];
    const cards = [];
    for (const name of names) {
      verdicts.push(await web.readVerdict(name));
      cards.push(await web.typingCard());
    }
    expectWebCliParity(verdicts, cli);
    expect(cards).toEqual([
      { inputOrigin: 'pure-typing', verifiedInternalPastes: 1 },
      { inputOrigin: 'unverified-internal-paste', verifiedInternalPastes: 0 },
      { inputOrigin: 'mixed', verifiedInternalPastes: 0 },
      { inputOrigin: 'external', verifiedInternalPastes: 0 },
    ]);
  });

  test(`${spec}: 120 文字を超える 1 行の貼り付けも、同じタブの写しなら外部入力に数えない`, async ({ page }) => {
    const LONG_LINE = `int z = ${'1 + '.repeat(40)}1;`;
    const editor = await ClipboardEditor.open(page, spec);
    const { app } = editor;

    // 1 つ目のタブ: 長い 1 行を打ち、同じタブの中でコピーして貼る
    await app.typeCode(LONG_LINE);
    await editor.expectCode(LONG_LINE);
    await editor.press('Mod+A');
    await editor.copy();
    await editor.press('ArrowRight');
    await editor.paste(LONG_LINE + LONG_LINE);

    // 2 つ目: 同じ 1 行を貼る。このタブの証明には元の文字列が無い (負の対照)
    await app.addTab();
    await app.focusEditor();
    await editor.paste(LONG_LINE);

    const names = (await app.snapshot()).tabs.map(({ filename }) => `${filename.replace(/\.[^.]+$/, '')}_proof.json`);
    await app.waitForSynced();
    const zipPath = await app.exportAllTabs();

    // 貼った文字列は、打鍵の無い 1 件の挿入 (禁止された種類) として入る。100 件ごとの本文の写し (contentSnapshot) は、
    // イベントの数しだいで貼る直前にも来るので除く
    const proofs = [...(await readAllProofEvents(zipPath))];
    const [, events] = proofs.find(([entryName]) => basename(entryName) === names[0])!;
    expect(
      events
        .filter(({ type, data }) => type !== 'contentSnapshot' && data === LONG_LINE)
        .map(({ type, inputType, rangeOffset }) => [type, inputType, rangeOffset])
    ).toEqual([
      ['copyOperation', null, null],
      ['contentChange', 'insertFromInternalPaste', null],
      ['contentChange', 'insertReplacementText', LONG_LINE.length],
    ]);

    const cli = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
    expect(cli.passed, cli.stdout + cli.stderr).toBe(true);
    expect(
      names.map((name) => {
        const { assurance, processSummary } = cli.verdicts.find(({ filename }) => basename(filename) === name)!;
        return {
          origin: processSummary.inputOrigin,
          pureTyping: assurance.provenance.pureTyping,
          external: processSummary.externalInputCount,
          externalMoments: processSummary.moments.filter(({ kind }) => kind === 'external-input').length,
        };
      })
    ).toEqual([
      { origin: 'pure-typing', pureTyping: true, external: 0, externalMoments: 0 },
      { origin: 'unverified-internal-paste', pureTyping: false, external: 1, externalMoments: 1 },
    ]);
  });
}
