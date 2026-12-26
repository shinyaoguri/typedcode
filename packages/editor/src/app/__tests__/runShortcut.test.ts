/**
 * Ctrl+Enter を Monaco から外すのは、実行のキーと重なる OS だけ (#1309)。
 * 実際に本文が変わらず実行が始まることは packages/e2e/tests/run-shortcut.spec.ts が見る
 *
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const addKeybindingRule = vi.hoisted(() => vi.fn());
vi.mock('monaco-editor', () => ({
  editor: { addKeybindingRule },
  KeyMod: { CtrlCmd: 2048 },
  KeyCode: { Enter: 3 },
}));

const { reserveRunShortcut } = await import('../runShortcut.js');

beforeEach(() => addKeybindingRule.mockClear());
afterEach(() => vi.restoreAllMocks());

function reserveOn(userAgent: string): void {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  reserveRunShortcut();
}

describe('reserveRunShortcut', () => {
  it.each(['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Mozilla/5.0 (X11; Linux x86_64)'])(
    'takes Ctrl+Enter away from the insert-line command on %s',
    (userAgent) => {
      reserveOn(userAgent);
      expect(addKeybindingRule).toHaveBeenCalledExactlyOnceWith({
        keybinding: 2048 | 3,
        command: '-editor.action.insertLineAfter',
      });
    }
  );

  it('leaves Cmd+Enter to Monaco on macOS, where it does not collide with the run shortcut', () => {
    reserveOn('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    expect(addKeybindingRule).not.toHaveBeenCalled();
  });
});
