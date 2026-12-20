import { expect, type Page } from '@playwright/test';
import { EditorApp, readProofEvents, type ProofEvent } from './app.js';
import { runVerifyCliWithVerdicts } from './verifyCli.js';

/** コピー・切り取り・貼り付けの修飾キー (ブラウザが処理するので OS で決まる) */
export const CLIPBOARD_MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control';

/** クリップボードを使う操作と、その結果の証明を読む (コピー・切り取り #1210、貼り付け #1219) */
export class ClipboardEditor {
  private constructor(
    readonly app: EditorApp,
    private readonly monaco: 'Meta' | 'Control'
  ) {}

  static async open(page: Page, spec: 'legacy' | 'typing-proof@1' | 'typing-proof@2'): Promise<ClipboardEditor> {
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

  /**
   * コピーのキーを押す。入った文字列は貼って確かめる。WebKit でも走る spec は、`take` ではなくこれを使う
   * (WebKit はページからのクリップボードの読み取りを許さない)
   */
  async copy(): Promise<void> {
    await this.app.page.keyboard.press(`${CLIPBOARD_MODIFIER}+C`);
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

  /** コードの上で右クリックしてメニューを開く。選択の外を押すとカーソルが動く */
  async openContextMenu(): Promise<void> {
    await this.app.page
      .locator('.monaco-editor .view-lines')
      .first()
      .click({ button: 'right', position: { x: 20, y: 8 } });
  }

  /** 開いたメニューの項目を押す。開いた直後のクリックは Monaco が無視するので、メニューが閉じるまで押す */
  async chooseFromContextMenu(label: string): Promise<void> {
    const item = this.app.page.locator(`.monaco-menu [aria-label="${label}"]`);
    await item.waitFor();
    await expect(async () => {
      if (await item.isVisible()) await item.click({ timeout: 1_000 });
      await expect(item).toBeHidden({ timeout: 500 });
    }).toPass();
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
