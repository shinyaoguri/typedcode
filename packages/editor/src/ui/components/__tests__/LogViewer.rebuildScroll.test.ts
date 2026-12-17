// @vitest-environment happy-dom
/**
 * LogViewer の全件の描き直し (`refreshLogs`) は、末尾へのスクロールを最後の 1 回にまとめ、描く中身は 1 件ずつ
 * 足したとき (`addLogEntry`) と変えない (#1078)。描き直しの後の通常の追記は、これまでどおり末尾に追従する。
 *
 * スクロールは `.log-content` (`#log-entries` の親) の `scrollHeight` の読み取り (レイアウトを強いる) と
 * `scrollTop` の書き込みで数える。happy-dom はレイアウトしないので、`scrollHeight` は行数 × 20px を返す偽の値にする。
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { EventType, StoredEvent, TypingProof } from '@typedcode/shared';

import { LogViewer } from '../LogViewer.js';

const ROW_HEIGHT = 20;

afterEach(() => {
  document.body.innerHTML = '';
});

interface Mounted {
  viewer: LogViewer;
  proof: { events: StoredEvent[] };
  entries: HTMLElement;
  content: HTMLElement;
  /** `scrollHeight` の読み取りと `scrollTop` の書き込みの回数 */
  counts: { heightReads: number; topWrites: number };
  /** いまの行数での末尾の scrollTop (`scrollHeight` を読まずに出す) */
  bottom: () => number;
}

function mount(events: StoredEvent[] = []): Mounted {
  const host = document.createElement('div');
  host.innerHTML = '<div class="log-content"><div class="log-entries"></div></div>';
  document.body.appendChild(host);
  const content = host.querySelector<HTMLElement>('.log-content')!;
  const entries = host.querySelector<HTMLElement>('.log-entries')!;
  const counts = { heightReads: 0, topWrites: 0 };
  const bottom = (): number => entries.childElementCount * ROW_HEIGHT;
  let top = 0;
  Object.defineProperty(content, 'scrollHeight', {
    configurable: true,
    get: () => {
      counts.heightReads++;
      return bottom();
    },
  });
  Object.defineProperty(content, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      counts.topWrites++;
      top = value;
    },
  });
  const proof = { events };
  const viewer = new LogViewer(entries, proof as unknown as TypingProof);
  return { viewer, proof, entries, content, counts, bottom };
}

function resetScroll(m: Mounted): void {
  m.content.scrollTop = 0;
  m.counts.heightReads = 0;
  m.counts.topWrites = 0;
}

// ---- 記録の列のつくり (EventRecorder が記録するのと同じ並び) ----

let clock = 0;

function event(type: EventType, extra: Partial<StoredEvent> = {}): StoredEvent {
  clock += 37;
  return {
    type,
    timestamp: clock,
    hash: `${type}-${clock}`.padEnd(64, '0'),
    description: null,
    isMultiLine: null,
    deletedLength: null,
    insertedText: null,
    insertLength: null,
    deleteDirection: null,
    selectedText: null,
    data: null,
    ...extra,
  } as unknown as StoredEvent;
}

function keyEvent(type: 'keyDown' | 'keyUp', key: string): StoredEvent {
  const modifiers = { shift: false, ctrl: false, alt: false, meta: false };
  return event(type, { data: { key, code: key, modifiers } } as unknown as Partial<StoredEvent>);
}

/** 1 打鍵 = keyDown → contentChange → cursorPositionChange → keyUp */
function keystroke(key: string, change: Partial<StoredEvent>): StoredEvent[] {
  return [
    keyEvent('keyDown', key),
    event('contentChange', change),
    event('cursorPositionChange', { range: undefined }),
    keyEvent('keyUp', key),
  ];
}

function typed(ch: string): StoredEvent[] {
  return keystroke(ch, {
    data: ch,
    inputType: 'insertText',
    insertLength: 1,
    range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 },
  } as Partial<StoredEvent>);
}

function enter(): StoredEvent[] {
  return keystroke('Enter', { data: '\n', inputType: 'insertParagraph', isMultiLine: true } as Partial<StoredEvent>);
}

function backspace(): StoredEvent[] {
  return keystroke('Backspace', {
    data: '',
    inputType: 'deleteContentBackward',
    deletedLength: 1,
    deleteDirection: 'backward',
  } as Partial<StoredEvent>);
}

function mouse(): StoredEvent[] {
  return [
    event('mousePositionChange'),
    event('cursorPositionChange'),
    event('selectionChange', { selectedText: 'ab' } as Partial<StoredEvent>),
  ];
}

function focusAwayAndBack(): StoredEvent[] {
  return [
    event('focusChange', { data: { focused: false } } as unknown as Partial<StoredEvent>),
    event('focusChange', { data: { focused: true } } as unknown as Partial<StoredEvent>),
    event('visibilityChange', { data: { visible: true } } as unknown as Partial<StoredEvent>),
  ];
}

function screenshot(n: number): StoredEvent {
  return event('screenshotCapture', {
    data: {
      imageHash: `img-${n}`,
      captureType: 'focusLost',
      timestamp: clock,
      displayInfo: { width: 1280, height: 800 },
      storageKey: `shot-${n}`,
      fileSizeBytes: 2048,
    },
  } as unknown as Partial<StoredEvent>);
}

/** 通常入力・Enter・削除・マウス・フォーカス・撮影を混ぜ、打鍵のグループで終わる列 */
function mixedHistory(rounds = 3): StoredEvent[] {
  const events: StoredEvent[] = [event('humanAttestation')];
  for (let r = 0; r < rounds; r++) {
    events.push(...typed('a'), ...typed('b'), ...typed('c'));
    events.push(...enter());
    events.push(...typed('d'), ...backspace(), ...backspace());
    events.push(...mouse());
    events.push(...focusAwayAndBack());
    events.push(screenshot(r));
    events.push(event('contentSnapshot'));
    events.push(...typed('e'), ...typed('f'));
  }
  return events;
}

/** 行ごとの見える中身 (順・件数・index の範囲・内訳・詳細) */
function rows(entries: HTMLElement): Array<Record<string, string | null>> {
  return Array.from(entries.children, (el) => {
    const row = el as HTMLElement;
    const details = row.querySelector<HTMLElement>('.log-entry-details');
    return {
      className: row.className,
      firstIndex: row.dataset.firstIndex ?? null,
      lastIndex: row.dataset.lastIndex ?? null,
      index: row.querySelector('.log-entry-index')?.textContent ?? null,
      time: row.querySelector('.log-entry-time')?.textContent ?? null,
      count: row.querySelector('.log-entry-count')?.textContent ?? null,
      subcounts: row.querySelector('.log-entry-subcounts')?.textContent ?? null,
      type: row.querySelector('.log-entry-type')?.textContent ?? null,
      description: row.querySelector('.log-entry-description')?.textContent ?? null,
      details: details?.textContent ?? null,
      detailsShown: details ? String(details.style.display !== 'none') : null,
    };
  });
}

describe('LogViewer.refreshLogs scrolling (#1078)', () => {
  it('scrolls to the bottom exactly once when it redraws a mixed history, including in-group updates', () => {
    const m = mount(mixedHistory(20));
    m.viewer.refreshLogs();
    expect(m.counts).toEqual({ heightReads: 1, topWrites: 1 });
    expect(m.content.scrollTop).toBe(m.bottom());
  });

  it('redraws an empty history without throwing and scrolls at most once', () => {
    const m = mount([]);
    expect(() => m.viewer.refreshLogs()).not.toThrow();
    expect(m.counts.heightReads).toBeLessThanOrEqual(1);
  });

  it('draws the same rows as appending the same events one by one', () => {
    const history = mixedHistory();
    const incremental = mount();
    history.forEach((e, index) => {
      incremental.proof.events.push(e);
      incremental.viewer.addLogEntry(e, index);
    });
    const bulk = mount(history);
    bulk.viewer.refreshLogs();

    // 列が見たい種類の行をすべて作っていること (一致が空の DOM 同士で通らないように)
    const classes = rows(incremental.entries).map((r) => r.className);
    for (const kind of [
      'log-entry-keyinput',
      'log-entry-enter',
      'log-entry-delete',
      'log-entry-mouseinput',
      'log-type-focusChange',
      'log-entry-screenshot',
    ]) {
      expect(
        classes.some((c) => c?.includes(kind)),
        kind
      ).toBe(true);
    }
    expect(rows(bulk.entries)).toEqual(rows(incremental.entries));
    expect(bulk.entries.innerHTML).toBe(incremental.entries.innerHTML);
  });

  it('keeps following the tail after a redraw when an event is merged into the last row', () => {
    const history = mixedHistory();
    const m = mount(history);
    m.viewer.refreshLogs();
    resetScroll(m);

    const rowCount = m.entries.childElementCount;
    const next = typed('g')[0]!;
    m.proof.events.push(next);
    m.viewer.addLogEntry(next, m.proof.events.length - 1);

    expect(m.entries.childElementCount).toBe(rowCount);
    expect(m.content.scrollTop).toBe(m.bottom());
  });

  it('keeps following the tail after a redraw when an event starts a new row', () => {
    const history = mixedHistory();
    const m = mount(history);
    m.viewer.refreshLogs();
    resetScroll(m);

    const rowCount = m.entries.childElementCount;
    const next = focusAwayAndBack()[0]!;
    m.proof.events.push(next);
    m.viewer.addLogEntry(next, m.proof.events.length - 1);

    expect(m.entries.childElementCount).toBe(rowCount + 1);
    expect(m.content.scrollTop).toBe(m.bottom());
  });

  it('keeps following the tail on later appends even when a redraw throws partway', () => {
    const broken = event('contentSnapshot');
    Object.defineProperty(broken, 'timestamp', {
      get: () => {
        throw new Error('broken event');
      },
    });
    const m = mount([...typed('a'), broken, ...typed('b')]);
    expect(() => m.viewer.refreshLogs()).toThrow('broken event');
    resetScroll(m);

    const next = focusAwayAndBack()[0]!;
    m.viewer.addLogEntry(next, 99);

    expect(m.content.scrollTop).toBe(m.bottom());
  });
});
