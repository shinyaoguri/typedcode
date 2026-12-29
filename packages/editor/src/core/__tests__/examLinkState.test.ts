// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { stashExamLink, takeExamLink } from '../examLinkState.js';

/** 試験を開くリンクの中身をアドレス欄から外して後段へ渡す (#1603) */
describe('exam link state', () => {
  const at = () => `${location.pathname}${location.search}${location.hash}`;

  beforeEach(() => history.replaceState(null, '', '/exam'));

  it('moves the link out of the address and gives it once, keeping the query and the other history state', () => {
    history.replaceState({ other: 1 }, '', '/seb/exam?lang=ja#tcexam=abc');
    stashExamLink();
    expect(at()).toBe('/seb/exam?lang=ja');

    expect(takeExamLink()).toBe('#tcexam=abc');
    expect(takeExamLink()).toBeNull();
    expect(history.state).toEqual({ other: 1 });
  });

  it('leaves another hash alone and has nothing to give', () => {
    history.replaceState(null, '', '/exam#section');
    stashExamLink();
    expect(at()).toBe('/exam#section');
    expect(takeExamLink()).toBeNull();
  });
});
