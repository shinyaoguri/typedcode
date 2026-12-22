// @vitest-environment happy-dom
/**
 * p5.js の描画の場所 (`#drawing-panel`。#1295) の状態契約。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DrawingPanel } from '../DrawingPanel.js';

const panelEl = (): HTMLElement => document.getElementById('drawing-panel')!;
const state = () => [panelEl().hidden, panelEl().dataset.drawingState, document.querySelectorAll('iframe').length];

beforeEach(() => {
  document.body.innerHTML =
    '<section id="drawing-panel" data-drawing-state="idle" hidden>' +
    '<button data-action="close"></button><div data-role="stage"></div></section>';
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('DrawingPanel', () => {
  it('shows the panel with a titled frame while a sketch runs, and hides it when the frame is taken away', () => {
    const panel = DrawingPanel.fromDocument({ onClose: () => {} })!;
    const frame = document.createElement('iframe');
    panel.mount(frame);
    expect(state()).toEqual([false, 'running', 1]);
    expect(frame.title).not.toBe('');
    panel.unmount(frame);
    expect(state()).toEqual([true, 'idle', 0]);
  });

  it('tells when the space next to it changes, so that the terminal can be fitted to it', () => {
    const seen: boolean[] = [];
    const panel = DrawingPanel.fromDocument({
      onClose: () => {},
      onToggle: () => seen.push(panelEl().hidden === true),
    })!;
    const frame = document.createElement('iframe');
    panel.mount(frame);
    panel.unmount(frame);
    expect(seen).toEqual([false, true]);
  });

  it('asks to stop the sketch when its close button is pressed', () => {
    const onClose = vi.fn();
    DrawingPanel.fromDocument({ onClose });
    panelEl().querySelector<HTMLElement>('[data-action="close"]')?.click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
