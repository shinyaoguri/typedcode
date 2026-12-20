import { expect, type Locator } from '@playwright/test';
import type { EditorApp } from './app.js';
import { centerOf, externalTextDrag } from './externalTextDrag.js';

/**
 * Monaco の検索・置換の窓を実キー・クリック・ドロップで動かす操作 (find-replace-recording.spec.ts・find-widget-drop.spec.ts・
 * editor-overlay-drop.spec.ts・replace-source-across-tabs.spec.ts が使う)。窓は全タブで 1 つを共有し、タブを切り替えても開いたまま残る。
 */

/** 貼り付け・コピーの修飾キー。ブラウザが処理するので、動かしている OS で決まる (mac=Meta, それ以外=Control) */
export const PASTE_MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control';

export class FindWidget {
  private readonly widget: Locator;
  readonly search: Locator;
  readonly replace: Locator;
  readonly closeButton: Locator;
  readonly replaceAllButton: Locator;

  constructor(private readonly app: EditorApp) {
    this.widget = app.page.locator('.monaco-editor .find-widget');
    this.search = this.widget.locator('.find-part textarea.input');
    this.replace = this.widget.locator('.replace-part textarea.input');
    this.closeButton = this.widget.locator('.codicon-widget-close');
    this.replaceAllButton = this.widget.locator('.replace-part .codicon-find-replace-all');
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
    await this.replaceAllButton.click();
  }

  async close(): Promise<void> {
    await this.app.page.keyboard.press('Escape');
    await expect(this.widget).not.toHaveClass(/\bvisible\b/);
  }

  /** 外部由来の文字列をクリップボードに置き、欄に実ペーストする。貼れたことを値で確かめる */
  async pasteInto(input: Locator, text: string): Promise<void> {
    await this.app.page.evaluate((t) => navigator.clipboard.writeText(t), text);
    await this.pasteClipboardInto(input, text);
  }

  /** 外部由来の文字列を欄の中央に落とす。入ったことを値で確かめる */
  async dropInto(input: Locator, text: string): Promise<void> {
    const drag = await externalTextDrag(this.app.page, text);
    await drag(await centerOf(input), 'dragEnter', 'dragOver', 'drop');
    await expect(input).toHaveValue(text);
  }

  /** いまのクリップボードの中身 (`expected`) を欄に実ペーストする。貼れたことを値で確かめる */
  async pasteClipboardInto(input: Locator, expected: string): Promise<void> {
    await input.focus();
    await this.app.page.keyboard.press(`${PASTE_MODIFIER}+V`);
    await expect(input).toHaveValue(expected);
  }
}
