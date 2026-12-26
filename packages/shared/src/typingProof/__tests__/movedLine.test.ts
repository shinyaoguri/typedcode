/**
 * 自分で打った行を Alt+↑ / Alt+↓ で動かしても Pure Typing のままにすることのテスト (#1310)。
 *
 * Monaco は行の移動を、隣の行を反対側へ移す 2 つの編集で出す (実測: Monaco 0.57.0)。下への移動は「改行 + 行」を消してから
 * 「行 + 改行」を入れ、上への移動は「改行 + 行」を入れてから「行 + 改行」を消す。改行の付く端だけが必ず変わる。
 */

import { describe, expect, it } from 'vitest';
import { summarizeProcess } from '../../index.js';
import type { InputType, StoredEvent } from '../../types.js';
import { evaluatePureTyping } from '../structuralEdit.js';

class Recording {
  readonly events: StoredEvent[] = [];
  content = '';

  edit(rangeOffset: number, rangeLength: number, data: string, inputType: InputType): this {
    this.content = this.content.slice(0, rangeOffset) + data + this.content.slice(rangeOffset + rangeLength);
    return this.push({ type: 'contentChange', inputType, data, rangeOffset, rangeLength });
  }

  push(event: Partial<StoredEvent>): this {
    this.events.push({ timestamp: this.events.length * 100, ...event } as StoredEvent);
    return this;
  }

  type(text: string): this {
    for (const key of text.match(/\r\n|[\s\S]/g) ?? []) {
      this.edit(this.content.length, 0, key, /[\r\n]/.test(key) ? 'insertLineBreak' : 'insertText');
    }
    return this;
  }

  remove(text: string): this {
    return this.edit(this.content.indexOf(text), text.length, '', 'deleteHardLineBackward');
  }

  insert(at: number, text: string): this {
    return this.edit(at, 0, text, 'insertParagraph');
  }

  isPureTyping(): boolean {
    return evaluatePureTyping(this.events).isPureTyping;
  }
}

const typed = (text: string) => new Recording().type(text);

describe.each([
  ['LF', '\n'],
  ['CRLF', '\r\n'],
])('moving hand-typed lines in a document with %s line breaks (#1310)', (_name, eol) => {
  const lines = (...names: string[]) => names.map((name) => `int ${name};`).join(eol);

  it('keeps Pure Typing when one line moves down', () => {
    const recording = typed(lines('a', 'b', 'c', 'd'))
      .remove(`${eol}int b;`)
      .insert(0, `int b;${eol}`);
    expect(recording.content).toBe(lines('b', 'a', 'c', 'd'));
    expect(recording.isPureTyping()).toBe(true);
  });

  it('keeps Pure Typing when two selected lines move down past the last line', () => {
    const recording = typed(lines('a', 'b', 'c'))
      .remove(`${eol}int c;`)
      .insert(0, `int c;${eol}`);
    expect(recording.content).toBe(lines('c', 'a', 'b'));
    expect(recording.isPureTyping()).toBe(true);
  });

  it('keeps Pure Typing when lines move up past the first line, where Monaco inserts before it removes', () => {
    const recording = typed(lines('a', 'b', 'c'))
      .insert(lines('a', 'b', 'c').length, `${eol}int a;`)
      .remove(`int a;${eol}`);
    expect(recording.content).toBe(lines('b', 'c', 'a'));
    expect(recording.isPureTyping()).toBe(true);
  });

  it('reports no external input for the moved line', () => {
    const recording = typed(lines('a', 'b')).remove(`${eol}int b;`).insert(0, `int b;${eol}`);
    expect(summarizeProcess(recording.events).externalInputCount).toBe(0);
  });

  it('breaks Pure Typing when the inserted line differs from the removed one by one character', () => {
    const recording = typed(lines('a', 'b', 'c'))
      .remove(`${eol}int b;`)
      .insert(0, `int B;${eol}`);
    expect(recording.isPureTyping()).toBe(false);
  });
});

describe('what counts as text that the previous edit removed (#1310)', () => {
  const BLOCK = 'int a;\nint b;\n';

  it('accepts several lines put back exactly as the previous edit removed them', () => {
    expect(typed(`${BLOCK}x`).remove(BLOCK).insert(1, BLOCK).isPureTyping()).toBe(true);
  });

  it('does not move the line break of a block of several lines', () => {
    expect(typed(`x\n${BLOCK}`).remove('\nint a;\nint b;').insert(0, BLOCK).isPureTyping()).toBe(false);
  });

  it('forgets the removed text once another edit follows', () => {
    const recording = typed('int a;\nint b;').remove('\nint b;').type('x').insert(0, 'int b;\n');
    expect(recording.isPureTyping()).toBe(false);
  });

  it('keeps the removed text across events that do not edit the document', () => {
    const recording = typed('int a;\nint b;').remove('\nint b;');
    recording.push({ type: 'contentSnapshot', data: recording.content }).push({ type: 'cursorPositionChange' });
    expect(recording.insert(0, 'int b;\n').isPureTyping()).toBe(true);
  });

  it('does not take the document that a divergent snapshot claims to replace as removed', () => {
    const recording = typed('int a;\nint b;').remove('int b;');
    recording.push({ type: 'contentSnapshot', data: 'int z;\n' }).insert(0, 'int z;\n');
    expect(evaluatePureTyping(recording.events).nonBenignBulkInsertCount).toBe(1);
  });

  it('does not accept several lines from outside, even next to a removed line', () => {
    const recording = typed('int a;\nint b;').remove('\nint b;').insert(0, 'int b;\nint evil;\n');
    expect(recording.isPureTyping()).toBe(false);
  });
});

describe('moving a line that was pasted from outside (#1310)', () => {
  const pasted = () =>
    typed('int a;\n')
      .push({ type: 'externalInput', inputType: 'insertFromPaste', data: 'int x;\nint y;' })
      .insert(7, 'int x;\nint y;');

  it('stays impure after the move, because the paste itself already broke it', () => {
    expect(pasted().isPureTyping()).toBe(false);
    expect(pasted().remove('\nint y;').insert(7, 'int y;\n').isPureTyping()).toBe(false);
  });

  it('adds nothing to the insertions counted before the move', () => {
    const counts = (recording: Recording) => evaluatePureTyping(recording.events).nonBenignBulkInsertCount;
    expect(counts(pasted().remove('\nint y;').insert(7, 'int y;\n'))).toBe(counts(pasted()));
  });
});

describe('metadata.bulkInsertEvents after a line move (#1310)', () => {
  it('does not depend on whether the inserted line is known, because the verifier compares it with the declared value', () => {
    const count = (line: string) => {
      const recording = typed('int a;\nint b;').remove('\nint b;').edit(0, 0, line, 'insertReplacementText');
      return evaluatePureTyping(recording.events).suspiciousBulkInsertEventIndexes.length;
    };
    expect([count('int b;\n'), count('int z;\n')]).toEqual([1, 1]);
  });
});
