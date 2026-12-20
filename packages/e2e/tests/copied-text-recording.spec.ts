import { test, expect, type Page } from '@playwright/test';
import { EditorApp, readProofEvents, type ProofEvent } from './helpers/app.js';
import { classPackageFile, loadClassPackage, sampleClassPackage, waitDialogOpen } from './helpers/scenario.js';
import { runVerifyCliWithResult, runVerifyCliWithVerdicts } from './helpers/verifyCli.js';
import { recordedOperationsFromCli } from './helpers/verifyWeb.js';

/**
 * エディタの中でコピー・切り取りした文字列が、証明の `copyOperation` に残る (#1210)。
 *
 * 検証側は「その時点の本文にある文字列を写した `copyOperation`」を根拠に、貼り付けを内部のものと認める。記録が空だったり、
 * 切り取りの記録が本文から消す編集より後だったりすると、自分のコードを切り取って貼り戻しただけで外部入力になる。
 * 記録した文字列は、実際のクリップボードの中身と比べる (選択が無いときの行のコピー・複数カーソルを含む)。検証は verify-cli (fast)。
 * 外部から貼った文字列の切り取りと、エディタの外でのコピーは、負の対照。
 */

const SPECS = ['typing-proof@1', 'typing-proof@2'] as const;

/** コピー・切り取り・貼り付けの修飾キー (ブラウザが処理するので OS で決まる) */
const CLIPBOARD_MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control';

class ClipboardEditor {
  private constructor(
    readonly app: EditorApp,
    private readonly monaco: 'Meta' | 'Control'
  ) {}

  static async open(page: Page, spec: (typeof SPECS)[number]): Promise<ClipboardEditor> {
    const app = new EditorApp(page);
    await page.goto(`/casual?tcProofSpec=${spec}`);
    await app.waitReady();
    expect((await app.snapshot()).tabs.map((tab) => tab.proofSpec)).toEqual([spec]);
    return ClipboardEditor.of(app);
  }

  static async of(app: EditorApp): Promise<ClipboardEditor> {
    return new ClipboardEditor(app, await app.monacoModifier());
  }

  /** 表示中のタブの本文 (改行はモデルのまま) */
  async code(): Promise<string> {
    const { tabs, activeTabId } = await this.app.snapshot();
    return tabs.find((tab) => tab.id === activeTabId)!.content;
  }

  async expectCode(code: string): Promise<void> {
    await expect.poll(() => this.code()).toBe(code);
  }

  /** Monaco が処理するキー */
  async press(...keys: string[]): Promise<void> {
    for (const key of keys) await this.app.page.keyboard.press(key.replace('Mod', this.monaco));
  }

  /** コピーか切り取りのキーを押し、クリップボードに入った文字列を返す */
  async take(key: 'C' | 'X'): Promise<string> {
    const { page } = this.app;
    const before = 'nothing was copied';
    await page.evaluate((text) => navigator.clipboard.writeText(text), before);
    await page.keyboard.press(`${CLIPBOARD_MODIFIER}+${key}`);
    await expect.poll(() => this.clipboard()).not.toBe(before);
    return this.clipboard();
  }

  clipboard(): Promise<string> {
    return this.app.page.evaluate(() => navigator.clipboard.readText());
  }

  /** 貼り付けて、本文が `code` になるまで待つ (入る前に次のキーを打つと、Monaco が貼り付けを取り消す) */
  async paste(code: string): Promise<void> {
    await this.app.page.keyboard.press(`${CLIPBOARD_MODIFIER}+V`);
    await this.expectCode(code);
  }

  async export() {
    await this.app.waitForSynced();
    const zipPath = await this.app.exportAllTabs();
    const events = await readProofEvents(zipPath);
    const cli = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
    expect(cli.passed, cli.stdout + cli.stderr).toBe(true);
    const { assurance, processSummary } = cli.verdicts[0]!;
    return {
      zipPath,
      events,
      copies: events.filter((event) => event.type === 'copyOperation').map((event) => event.data),
      pastes: events.filter(isPasteNotice).map((event) => [event.inputType, event.data]),
      pureTyping: assurance.provenance.pureTyping,
      externalInputCount: processSummary.externalInputCount,
    };
  }
}

/** 貼り付けたことの記録 (内部は監査のマーカー、外部は externalInput)。入った文字は別の contentChange に残る */
const isPasteNotice = (event: ProofEvent): boolean =>
  event.inputType === 'insertFromInternalPaste' || event.inputType === 'insertFromPaste';

/** 答案の文字の由来 (typing-proof@2 だけが持つ) */
function characterOriginsOf(zipPath: string) {
  const cli = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  return recordedOperationsFromCli(cli.results[0]!.recordedOperations).characterOrigins;
}

// 1 行と、改行を含む 2 行。Chromium の project は Windows の UA なので、本文の改行は CRLF になる
const TEXTS = [
  { typed: 'int a;', code: 'int a;' },
  { typed: 'int b;\nint c;', code: 'int b;\r\nint c;' },
];

const OPERATIONS: Record<string, (editor: ClipboardEditor, code: string) => Promise<string>> = {
  コピーして末尾に貼る: async (editor, code) => {
    const copied = await editor.take('C');
    await editor.press('ArrowRight');
    await editor.paste(code + code);
    return copied;
  },
  コピーして元を消してから貼る: async (editor, code) => {
    const copied = await editor.take('C');
    await editor.press('Backspace');
    await editor.expectCode('');
    await editor.paste(code);
    return copied;
  },
  切り取って貼る: async (editor, code) => {
    const cut = await editor.take('X');
    await editor.expectCode('');
    await editor.paste(code);
    return cut;
  },
};

for (const spec of SPECS) {
  for (const [name, operate] of Object.entries(OPERATIONS)) {
    test(`${spec}: 打ったコードを${name}と、内部の貼り付けになり、Pure Typing のまま`, async ({ page }) => {
      const editor = await ClipboardEditor.open(page, spec);
      for (const { typed, code } of TEXTS) {
        await editor.app.typeCode(typed);
        await editor.expectCode(code);
        await editor.press('Mod+A');
        expect(await operate(editor, code)).toBe(code);
        await editor.press('Mod+A', 'Backspace');
        await editor.expectCode('');
      }

      const proof = await editor.export();
      expect(proof.copies).toEqual(TEXTS.map(({ code }) => code));
      expect(proof.pastes).toEqual(TEXTS.map(({ code }) => ['insertFromInternalPaste', code]));
      expect(proof.pureTyping).toBe(true);
      expect(proof.externalInputCount).toBe(0);
      if (spec !== 'typing-proof@2') return;

      const { counts } = characterOriginsOf(proof.zipPath);
      expect(counts.internalCopy?.inserted, 'the pasted characters are internal copies').toBe(
        TEXTS.reduce((sum, { code }) => sum + code.length, 0)
      );
      expect(counts.external).toBeUndefined();
    });
  }

  test(`${spec}: 選択が無いときの行のコピーと切り取りも、クリップボードに入った文字列で残る`, async ({ page }) => {
    const editor = await ClipboardEditor.open(page, spec);
    await editor.app.typeCode('int a;\nint b;');
    await editor.press('ArrowUp');
    const copied = await editor.take('C');
    await editor.paste('int a;\r\nint a;\r\nint b;');
    const cut = await editor.take('X');
    await editor.expectCode('int a;\r\nint b;');
    await editor.paste('int a;\r\nint a;\r\nint b;');

    expect([copied, cut]).toEqual(['int a;\r\n', 'int a;\r\n']);
    const proof = await editor.export();
    expect(proof.copies).toEqual([copied, cut]);
    expect(proof.pureTyping).toBe(true);
    expect(proof.externalInputCount).toBe(0);
  });

  test(`${spec}: 複数カーソルのコピーと切り取りも、クリップボードに入った文字列で 1 件ずつ残る`, async ({ page }) => {
    const editor = await ClipboardEditor.open(page, spec);
    await editor.app.typeCode('aa x\nbb y');
    await editor.press('Home', 'Mod+Alt+ArrowUp', 'Mod+Shift+ArrowRight');
    const copied = await editor.take('C');
    const cut = await editor.take('X');
    await expect.poll(async () => (await editor.code()).replaceAll(' ', '')).toBe('x\r\ny');
    await page.keyboard.press(`${CLIPBOARD_MODIFIER}+V`);
    await editor.expectCode('aa x\r\nbb y');

    expect(copied.split('\r\n').map((text) => text.trim())).toEqual(['aa', 'bb']);
    expect(cut).toBe(copied);
    const proof = await editor.export();
    expect(proof.copies).toEqual([copied, cut]);
    expect(proof.pastes).toEqual([['insertFromInternalPaste', cut]]);
    expect(proof.pureTyping).toBe(true);
    expect(proof.externalInputCount).toBe(0);
  });

  test(`${spec}: 外部から貼った文字列を切り取って貼り戻しても、最初の外部入力は消えない`, async ({ page }) => {
    const editor = await ClipboardEditor.open(page, spec);
    await editor.app.pasteExternalText('OUTSIDE');
    await editor.expectCode('OUTSIDE');
    await editor.press('Mod+A');
    const cut = await editor.take('X');
    await editor.expectCode('');
    await editor.paste('OUTSIDE');

    const proof = await editor.export();
    expect(proof.copies).toEqual([cut]);
    expect(proof.pastes).toEqual([
      ['insertFromPaste', 'OUTSIDE'],
      ['insertFromInternalPaste', 'OUTSIDE'],
    ]);
    expect(proof.pureTyping).toBe(false);
    expect(proof.externalInputCount).toBe(1);
    if (spec !== 'typing-proof@2') return;

    // 残った文字は切り取ったものの写しだが、元は外部
    expect(characterOriginsOf(proof.zipPath)).toEqual({
      state: 'counted',
      counts: {
        total: { inserted: 14, remaining: 7 },
        internalCopy: { inserted: 7, remaining: 7 },
        external: { inserted: 7, remaining: 0 },
      },
      copiedFromOutside: { inserted: 7, remaining: 7 },
    });
  });
}

test('右クリックのメニューからの切り取りも 1 件だけ残り、貼り戻しても Pure Typing のまま', async ({ page }) => {
  const editor = await ClipboardEditor.open(page, 'typing-proof@2');
  await editor.app.typeCode('int a;');
  await editor.press('Mod+A');
  await page
    .locator('.monaco-editor .view-lines')
    .first()
    .click({ button: 'right', position: { x: 20, y: 8 } });
  // 開いた直後のクリックは Monaco が無視するので、メニューが閉じるまで押す
  const cut = page.locator('.monaco-menu [aria-label="Cut"]');
  await cut.waitFor();
  await expect(async () => {
    if (await cut.isVisible()) await cut.click({ timeout: 1_000 });
    await expect(cut).toBeHidden({ timeout: 500 });
  }).toPass();
  await editor.expectCode('');
  await editor.paste('int a;');

  const proof = await editor.export();
  expect(proof.copies).toEqual(['int a;']);
  expect(proof.pureTyping).toBe(true);
  expect(proof.externalInputCount).toBe(0);
});

test('LF の雛形を切り取って貼り戻しても、本文の改行で残り、内部の貼り付けになる', async ({ page }) => {
  const starter = 'int a;\nint b;\n';
  const pkg = sampleClassPackage();
  const [p1] = pkg.bundle.problems;
  const app = new EditorApp(page);
  await openAssignment(app, {
    ...pkg,
    bundle: { ...pkg.bundle, problems: [{ ...p1!, starter: { ...p1!.starter!, content: starter } }] },
  });
  const editor = await ClipboardEditor.of(app);
  await app.focusEditor();
  await editor.expectCode(starter);
  await editor.press('Mod+A');
  // Monaco は、Windows ではクリップボードへ CRLF で書く
  expect(await editor.take('X')).toBe(starter.replaceAll('\n', '\r\n'));
  await editor.expectCode('');
  await editor.paste(starter);

  const proof = await editor.export();
  expect(proof.copies).toEqual([starter]);
  expect(proof.pureTyping).toBe(true);
  expect(proof.externalInputCount).toBe(0);
});

test('ターミナルと問題文でのコピーは記録せず、コードへ貼ると外部の貼り付けになる', async ({ page }) => {
  const app = new EditorApp(page);
  await openAssignment(app, sampleClassPackage());
  const editor = await ClipboardEditor.of(app);
  await app.waitForSynced();
  const before = await app.eventCount();

  await page.locator('#problem-panel h1').first().click({ clickCount: 3 });
  expect(await editor.take('C')).toContain('問題1');
  // ターミナルの行 (言語の説明) を選び、xterm がクリップボードへ書くコピーを起こす (Ctrl+C は、アプリが別の経路で書く)
  await page.locator('#toggle-terminal-btn').click();
  const terminal = page.locator('#xterm-container');
  await expect(terminal.locator('.xterm-rows > div').first()).toHaveText(/\S/);
  await terminal.locator('.xterm-screen').click({ clickCount: 3, position: { x: 20, y: 8 } });
  await page.evaluate(() => document.execCommand('copy'));
  const copied = (await editor.clipboard()).trim();
  expect(copied).not.toContain('問題1');
  expect(copied).not.toBe('');
  expect(await app.eventCount(), 'copying outside the editor must not record an event').toBe(before);

  await app.pasteExternalText(copied);
  await expect.poll(() => editor.code()).toContain(copied);
  const proof = await editor.export();
  expect(proof.copies).toEqual([]);
  expect(proof.pastes).toEqual([['insertFromPaste', copied]]);
  expect(proof.externalInputCount).toBe(1);
});

async function openAssignment(app: EditorApp, pkg: object): Promise<void> {
  await app.openModeFresh('assignment', { waitReady: false });
  await waitDialogOpen(app, 'welcome');
  await loadClassPackage(app, classPackageFile(pkg));
}
