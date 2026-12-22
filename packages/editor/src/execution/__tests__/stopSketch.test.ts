/**
 * 描き続けている p5.js のスケッチだけを止める判定 (#1295)。
 */

import { describe, expect, it, vi } from 'vitest';
import { stopSketch } from '../stopSketch.js';

function running(target: { language: string; ownerTabId: string } | null) {
  return { runningTarget: target, abort: vi.fn() };
}

describe('stopSketch', () => {
  it('stops a running sketch', () => {
    const execution = running({ language: 'p5js', ownerTabId: 'a' });
    stopSketch(execution);
    expect(execution.abort).toHaveBeenCalledTimes(1);
  });

  it('stops only the sketch of the given tab', () => {
    const execution = running({ language: 'p5js', ownerTabId: 'a' });
    stopSketch(execution, 'b');
    expect(execution.abort).not.toHaveBeenCalled();
    stopSketch(execution, 'a');
    expect(execution.abort).toHaveBeenCalledTimes(1);
  });

  it('leaves the runs of other languages alone', () => {
    const execution = running({ language: 'c', ownerTabId: 'a' });
    stopSketch(execution);
    stopSketch(running(null));
    expect(execution.abort).not.toHaveBeenCalled();
  });
});
