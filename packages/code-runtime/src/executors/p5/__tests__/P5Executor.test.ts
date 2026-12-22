// @vitest-environment happy-dom
/**
 * p5.js の実行器 (#1295) の、描画の iframe の置き場所と後始末。runner とのやりとりは `SandboxRunner.test.ts`、
 * runner の中は `p5RunnerDocument.test.ts` が見る。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { P5Executor, type SketchStage, sketchStageHost } from '../P5Executor.js';

function stage() {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const api: SketchStage = { mount: (frame) => el.appendChild(frame), unmount: (frame) => frame.remove() };
  return { el, api, frames: () => [...el.querySelectorAll('iframe')] };
}

const callbacks = { onStdout: () => {}, onStderr: () => {} };

beforeEach(() => {
  // happy-dom は iframe の中を読まない。読めない旨のログを出させない
  (
    window as unknown as { happyDOM: { settings: Record<string, boolean> } }
  ).happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('sketchStageHost', () => {
  it('puts the runner page on the stage in a frame that may only run scripts', () => {
    const s = stage();
    sketchStageHost(s.api).createFrame('/runner/p5/?v=1');
    const [frame] = s.frames();
    expect(frame?.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame?.getAttribute('src')).toBe('/runner/p5/?v=1');
  });

  it('loads and drops one more frame of the same page on removal, so that a stuck renderer process is let go', () => {
    const s = stage();
    const frame = sketchStageHost(s.api).createFrame('/runner/p5/?v=1');
    const appended = vi.spyOn(document.body, 'appendChild');
    frame.remove();
    expect(appended.mock.calls.map(([node]) => (node as HTMLIFrameElement).getAttribute('src'))).toEqual([
      '/runner/p5/?v=1',
    ]);
    expect(document.querySelectorAll('iframe')).toHaveLength(0);
  });
});

describe('P5Executor', () => {
  it('uses a new frame for every run and leaves none behind after a stop', async () => {
    const s = stage();
    const executor = new P5Executor(s.api);
    await executor.initialize();
    const first = executor.run('function draw() {}', callbacks);
    const [firstFrame] = s.frames();
    executor.abort();
    const firstResult = await first;
    const second = executor.run('function draw() {}', callbacks);
    const [secondFrame] = s.frames();
    executor.abort();
    await second;
    expect(firstResult.outcome).toBe('aborted');
    expect(secondFrame).not.toBe(firstFrame);
    expect(document.querySelectorAll('iframe')).toHaveLength(0);
  });
});
