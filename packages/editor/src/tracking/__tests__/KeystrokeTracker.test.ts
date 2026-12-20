/**
 * KeystrokeTracker の isTrusted 捕捉 (ADR-0018) と、キーリピートの見分け (#1171) のテスト。
 *
 * - 合成打鍵 (isTrusted=false) は keystrokeData.isTrusted=false を載せる。
 * - 信頼打鍵 (isTrusted=true) は **省略** する (通常タイピングの event data を従来とバイト一致に保つ)。
 * - 押し続けている間の keydown (repeat=true) は 1 回だけ記録し、keyup が届かなかったキーの次の打鍵は落とさない。
 */

import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { KeystrokeTracker, type KeystrokeEvent } from '../KeystrokeTracker.js';

/** handleKeyDown/handleKeyUp が読むフィールドだけを持つ KeyboardEvent 風オブジェクト。 */
function fakeKey(
  over: Partial<{ key: string; code: string; metaKey: boolean; repeat: boolean; isTrusted: boolean }> = {}
): KeyboardEvent {
  return {
    key: 'a',
    code: 'KeyA',
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    repeat: false,
    isTrusted: true,
    ...over,
  } as unknown as KeyboardEvent;
}

function capture(handler: (tracker: KeystrokeTracker) => void): KeystrokeEvent[] {
  const tracker = new KeystrokeTracker();
  const events: KeystrokeEvent[] = [];
  tracker.setCallback((e) => events.push(e));
  handler(tracker);
  return events;
}

describe('KeystrokeTracker isTrusted capture (ADR-0018)', () => {
  it('marks a synthetic (isTrusted=false) keyDown with data.isTrusted=false', () => {
    const events = capture((tr) => tr.handleKeyDown(fakeKey({ isTrusted: false })));
    expect(events).toHaveLength(1);
    expect(events[0]!.data.isTrusted).toBe(false);
  });

  it('marks a synthetic (isTrusted=false) keyUp with data.isTrusted=false', () => {
    const events = capture((tr) => {
      tr.handleKeyDown(fakeKey({ isTrusted: false }));
      tr.handleKeyUp(fakeKey({ isTrusted: false }));
    });
    const keyUp = events.find((e) => e.type === 'keyUp');
    expect(keyUp?.data.isTrusted).toBe(false);
  });

  it('omits isTrusted for a trusted keyDown (hash-identical to legacy)', () => {
    const events = capture((tr) => tr.handleKeyDown(fakeKey({ isTrusted: true })));
    expect(events).toHaveLength(1);
    expect('isTrusted' in events[0]!.data).toBe(false);
  });
});

describe('KeystrokeTracker key repeat (#1171)', () => {
  const S = { key: 's', code: 'KeyS' };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('records the next keyDown of a key whose keyup never arrived', () => {
    // macOS は Cmd を押している間に離したキーの keyup を届けない (Cmd+S の後に s を打つ)
    const events = capture((tr) => {
      tr.handleKeyDown(fakeKey({ key: 'Meta', code: 'MetaLeft', metaKey: true }));
      tr.handleKeyDown(fakeKey({ ...S, metaKey: true }));
      tr.handleKeyUp(fakeKey({ key: 'Meta', code: 'MetaLeft' }));
      tr.handleKeyDown(fakeKey(S));
      tr.handleKeyUp(fakeKey(S));
    });
    expect(events.map((e) => `${e.type} ${e.data.code}`)).toEqual([
      'keyDown MetaLeft',
      'keyDown KeyS',
      'keyUp MetaLeft',
      'keyDown KeyS',
      'keyUp KeyS',
    ]);
  });

  it('measures the dwellTime of a key pressed again without a keyup from the new keydown', () => {
    const events = capture((tr) => {
      tr.handleKeyDown(fakeKey({ ...S, metaKey: true }));
      vi.advanceTimersByTime(300);
      tr.handleKeyDown(fakeKey(S));
      vi.advanceTimersByTime(80);
      tr.handleKeyUp(fakeKey(S));
    });
    expect(events.at(-1)!.data.dwellTime).toBe(80);
  });

  it('records a held key only once while its keydown auto-repeats', () => {
    const events = capture((tr) => {
      tr.handleKeyDown(fakeKey(S));
      for (let i = 0; i < 3; i++) tr.handleKeyDown(fakeKey({ ...S, repeat: true }));
      tr.handleKeyUp(fakeKey(S));
    });
    expect(events.map((e) => e.type)).toEqual(['keyDown', 'keyUp']);
  });

  it('records a held key once when only its auto-repeats reach the editor', () => {
    // 別の要素で押し始めたキーを、押したままエディタへフォーカスを移した形
    const events = capture((tr) => {
      for (let i = 0; i < 3; i++) tr.handleKeyDown(fakeKey({ ...S, repeat: true }));
    });
    expect(events.map((e) => e.type)).toEqual(['keyDown']);
  });
});
