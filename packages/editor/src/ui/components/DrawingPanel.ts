/**
 * DrawingPanel - p5.js のスケッチの描画を、ターミナルの隣に出す (#1295 / ADR-0706)。
 *
 * 描いている間だけ見せる。状態契約は `#drawing-panel[data-drawing-state]` (`idle` / `running`)。iframe は run ごとに
 * code-runtime が作って渡し、ここは画面に置く・取り除くだけを持つ。閉じるボタンは run を止める (止めると iframe も外れる)。
 * 「画像を保存」(#1297) は描いている間だけ押せて、保存が終わるまで (`data-save-state="saving"`) は次を受け付けない。
 */

import type { SketchStage } from '@typedcode/code-runtime/p5';
import { t } from '../../i18n/index.js';

export interface DrawingPanelOptions {
  /** 閉じるボタンが押された */
  onClose: () => void;
  /** 「画像を保存」が押された。保存できたか諦めたかが決まったら resolve する */
  onSaveImage: () => Promise<void>;
  /** 出した・隠した (隣のターミナルの幅が変わった) */
  onToggle?: () => void;
}

export class DrawingPanel implements SketchStage {
  private readonly saveButton: HTMLButtonElement | null;

  constructor(
    private readonly panel: HTMLElement,
    private readonly options: DrawingPanelOptions
  ) {
    panel.querySelector('[data-action="close"]')?.addEventListener('click', options.onClose);
    this.saveButton = panel.querySelector('[data-action="save-image"]');
    this.saveButton?.addEventListener('click', () => void this.saveImage());
  }

  /** 保存の間は `disabled` にしない (押したボタンからフォーカスが外れる) */
  private async saveImage(): Promise<void> {
    const button = this.saveButton;
    if (!button || button.dataset.saveState === 'saving') return;
    button.dataset.saveState = 'saving';
    button.setAttribute('aria-disabled', 'true');
    try {
      await this.options.onSaveImage();
    } finally {
      button.dataset.saveState = 'idle';
      button.removeAttribute('aria-disabled');
    }
  }

  /** `index.html` の `#drawing-panel` から作る (無ければ null) */
  static fromDocument(options: DrawingPanelOptions): DrawingPanel | null {
    const panel = document.getElementById('drawing-panel');
    return panel ? new DrawingPanel(panel, options) : null;
  }

  mount(frame: HTMLIFrameElement): void {
    frame.title = t('terminal.drawing');
    this.panel.querySelector('[data-role="stage"]')?.replaceChildren(frame);
    this.panel.hidden = false;
    this.panel.dataset.drawingState = 'running';
    if (this.saveButton) this.saveButton.disabled = false;
    this.options.onToggle?.();
  }

  unmount(frame: HTMLIFrameElement): void {
    frame.remove();
    this.panel.hidden = true;
    this.panel.dataset.drawingState = 'idle';
    if (this.saveButton) this.saveButton.disabled = true;
    this.options.onToggle?.();
  }
}
