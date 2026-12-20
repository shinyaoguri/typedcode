/**
 * findController (#1143) のテスト: 公開されていない Monaco の検索の窓を、形を確かめてから読む。
 */

import { describe, expect, it, vi } from 'vitest';
import { connectFindWidget } from '../findController.js';
import { FakeFindController } from './fixtures/fakeFindController.js';

const editorWith = (controller: unknown) => ({ getContribution: () => controller }) as never;
const listener = () => ({ onStateChange: vi.fn<() => void>(), onSearchUsed: vi.fn<() => void>() });

describe('connectFindWidget', () => {
  it('reads the current state of the find widget', () => {
    const controller = new FakeFindController();
    const port = connectFindWidget(editorWith(controller), listener());
    controller.state.change({ searchString: 'a', replaceString: 'xy', isRegex: true, isRevealed: true });
    expect(port?.read()).toEqual({
      searchString: 'a',
      replaceString: 'xy',
      isRegex: true,
      matchCase: false,
      wholeWord: false,
      preserveCase: false,
      isRevealed: true,
      matchesCount: 0,
    });
  });

  it.each([
    ['there is no contribution', null],
    ['it has no getState', {}],
    ['its state has no change event', { getState: () => ({ ...new FakeFindController().state }) }],
    [
      'a field of its state is missing',
      {
        getState: () => ({
          ...new FakeFindController().state,
          matchCase: undefined,
          onFindReplaceStateChange: () => {},
        }),
      },
    ],
  ])('does not connect when %s', (_name, controller) => {
    expect(connectFindWidget(editorWith(controller), listener())).toBeNull();
  });

  it('returns null instead of a partial state once the state stops having the expected shape', () => {
    const controller = new FakeFindController();
    const port = connectFindWidget(editorWith(controller), listener());
    (controller.state as { matchesCount: unknown }).matchesCount = 'many';
    expect(port?.read()).toBeNull();
  });

  it.each(['moveToNextMatch', 'moveToPrevMatch', 'goToMatch', 'replace', 'replaceAll', 'selectAllMatches'] as const)(
    'reports a use of the search when %s acts on an open widget',
    (method) => {
      const controller = new FakeFindController();
      const events = listener();
      connectFindWidget(editorWith(controller), events);

      controller[method](0);
      expect(events.onSearchUsed, 'closed widget').not.toHaveBeenCalled();

      controller.state.isRevealed = true;
      expect(controller[method](0)).toBe(true);
      expect(events.onSearchUsed).toHaveBeenCalledTimes(1);
    }
  );

  it('keeps Monaco working when a listener throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const controller = new FakeFindController();
    controller.state.isRevealed = true;
    const broken = () => {
      throw new Error('boom');
    };
    connectFindWidget(editorWith(controller), { onStateChange: broken, onSearchUsed: broken });
    expect(controller.moveToNextMatch()).toBe(true);
    expect(() => controller.state.change({ searchString: 'a' })).not.toThrow();
  });

  it('leaves the controller as it was after dispose', () => {
    const controller = new FakeFindController();
    const port = connectFindWidget(editorWith(controller), listener());
    port?.dispose();
    expect(controller.state.listenerCount).toBe(0);
    expect(Object.hasOwn(controller, 'moveToNextMatch')).toBe(false);
  });
});
