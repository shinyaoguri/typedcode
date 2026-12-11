/**
 * RunFilesButton - ターミナルの見出しの「ファイル」ボタン (#705)
 *
 * 入力ファイルの数と最後の実行の生成物の数を出し、押すと両方を扱うダイアログ (`RunFilesDialog`) を開く。
 * `index.html` では `hidden` で、自由利用 (`ModeCapabilities.runFiles`) のときだけ main.ts がこれを作って出す。
 * どの言語のタブでも押せる (生成物を取り出せるように)。
 *
 * 状態契約 (packages/editor/docs/state-contract.md): `#run-files-btn` の `data-run-files-input-count` と
 * `data-run-files-output-count`。
 */

import type { RunFiles } from '../../execution/RunFiles.js';
import { t } from '../../i18n/index.js';
import { showRunFilesDialog } from './RunFilesDialog.js';

export interface RunFilesButtonDeps {
  files: RunFiles;
  /** 今のアクティブなタブの言語 (タブが無ければ null) */
  getActiveLanguage: () => string | null;
  /** Blob をファイルとして保存させる */
  download: (blob: Blob, filename: string) => void;
}

export class RunFilesButton {
  constructor(
    private readonly button: HTMLButtonElement,
    private readonly deps: RunFilesButtonDeps
  ) {
    button.addEventListener('click', () => void this.open());
    deps.files.subscribe(() => this.refresh());
    this.refresh();
    button.hidden = false;
  }

  private refresh(): void {
    const inputs = this.deps.files.inputs.length;
    const outputs = this.deps.files.output?.files.length ?? 0;
    this.button.dataset.runFilesInputCount = String(inputs);
    this.button.dataset.runFilesOutputCount = String(outputs);
    this.button.title = t('runFiles.buttonTitle', { inputs, outputs });
    this.showCount('input-count', inputs);
    this.showCount('output-count', outputs);
  }

  private showCount(role: string, count: number): void {
    const badge = this.button.querySelector<HTMLElement>(`[data-role="${role}"]`);
    if (!badge) return;
    badge.hidden = count === 0;
    const number = badge.querySelector('[data-role="number"]');
    if (number) number.textContent = String(count);
  }

  async open(): Promise<void> {
    await showRunFilesDialog({
      files: this.deps.files,
      language: this.deps.getActiveLanguage(),
      download: this.deps.download,
    });
  }
}
