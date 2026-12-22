/**
 * DrawingPanel - p5.js のスケッチの描画を、ターミナルの隣に出す (#1295 / ADR-0706)。
 *
 * 描いている間だけ見せる。状態契約は `#drawing-panel[data-drawing-state]` (`idle` / `running`)。iframe は run ごとに
 * code-runtime が作って渡し、ここは画面に置く・取り除くだけを持つ。閉じるボタンは run を止める (止めると iframe も外れる)。
 */

import type { SketchStage } from '@typedcode/code-runtime/p5';
import { t } from '../../i18n/index.js';

export interface DrawingPanelOptions {
  /** 閉じるボタンが押された */
  onClose: () => void;
  /** 出した・隠した (隣のターミナルの幅が変わった) */
  onToggle?: () => void;
}

export class DrawingPanel implements SketchStage {
  constructor(
    private readonly panel: HTMLElement,
    private readonly options: DrawingPanelOptions
  ) {
    panel.querySelector('[data-action="close"]')?.addEventListener('click', options.onClose);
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
    this.options.onToggle?.();
  }

  unmount(frame: HTMLIFrameElement): void {
    frame.remove();
    this.panel.hidden = true;
    this.panel.dataset.drawingState = 'idle';
    this.options.onToggle?.();
  }
}
