import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CharacterLog, type TextEdit } from '../characterLog.js';

/** 編集の列を反映し、最後の本文と記録を返す */
function apply(edits: TextEdit[]): { content: string; log: CharacterLog } {
  const log = new CharacterLog();
  let content = '';
  edits.forEach((edit, index) => {
    log.apply(edit, content, index);
    content = content.slice(0, edit.offset) + edit.insertedText + content.slice(edit.offset + edit.deletedLength);
  });
  return { content, log };
}

const insert = (offset: number, insertedText: string): TextEdit => ({ offset, deletedLength: 0, insertedText });
const eventsOf = ({ content, log }: ReturnType<typeof apply>) =>
  log.idsIn(0, content.length).map((id) => log.insertedAt(id));

describe('CharacterLog', () => {
  it('remembers the event that inserted each remaining character', () => {
    expect(eventsOf(apply([insert(0, 'ad'), insert(1, 'bc')]))).toEqual([0, 1, 1, 0]);
  });

  it('remembers the event that deleted a character', () => {
    const { log } = apply([insert(0, 'abc'), { offset: 1, deletedLength: 1, insertedText: '' }]);
    expect([0, 1, 2].map((id) => log.deletedAt(id))).toEqual([null, 1, null]);
  });

  it('keeps the characters that a replacement leaves the same at both ends', () => {
    const result = apply([insert(0, 'sum = 1;'), { offset: 0, deletedLength: 8, insertedText: 'sum = 20;' }]);
    expect(eventsOf(result)).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 0]);
  });

  it('accepts an insertion longer than the argument limit of a function call', () => {
    const result = apply([insert(0, 'ab'), insert(1, 'x'.repeat(300_000))]);
    expect(eventsOf(result).length).toBe(300_002);
    expect(eventsOf(result).at(-1)).toBe(0);
  });

  it('keeps one living identity per character through any sequence of edits', () => {
    const step = fc.record({
      at: fc.nat(),
      remove: fc.nat(6),
      text: fc.string({ maxLength: 6, unit: fc.constantFrom('a', 'b') }),
    });
    fc.assert(
      fc.property(fc.array(step, { maxLength: 40 }), (steps) => {
        let length = 0;
        const edits = steps.map(({ at, remove, text }) => {
          const offset = at % (length + 1);
          const deletedLength = Math.min(remove, length - offset);
          length += text.length - deletedLength;
          return { offset, deletedLength, insertedText: text };
        });
        const { content, log } = apply(edits);
        const ids = log.idsIn(0, content.length + 1);
        expect(ids).toHaveLength(content.length);
        expect(new Set(ids).size).toBe(content.length);
        expect(ids.every((id) => log.deletedAt(id) === null)).toBe(true);
      })
    );
  });
});
