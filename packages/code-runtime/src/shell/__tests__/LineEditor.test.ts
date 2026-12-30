/** コマンド行の編集 (#1619)。描き直しは、小さな端末に写した画面で見る */
import { describe, expect, it } from 'vitest';
import { LineEditor } from '../LineEditor.js';
import { Screen } from './screen.js';

const LEFT = '\x1b[D';
const RIGHT = '\x1b[C';
const UP = '\x1b[A';
const DOWN = '\x1b[B';

function setup(columns = 80) {
  const screen = new Screen(columns);
  const editor = new LineEditor('$ ', () => columns);
  screen.write(editor.draw());
  const type = (data: string) => {
    const step = editor.feed(data);
    screen.write(step.output);
    return step;
  };
  const enter = (line: string) => {
    type(`${line}\r`);
    screen.write(editor.draw());
  };
  return { screen, editor, type, enter };
}

describe('LineEditor', () => {
  it('submits the typed line on Enter and hands back the rest of a paste', () => {
    const { type, editor } = setup();
    expect(type('gcc main.c\r\n./a.out\r')).toMatchObject({
      action: { kind: 'submit', line: 'gcc main.c' },
      rest: './a.out\r',
    });
    expect(editor.line).toBe('');
  });

  it('edits in the middle of the line', () => {
    const { type, screen, editor } = setup();
    type(`gc main.c${LEFT.repeat(7)}c`);
    expect(editor.line).toBe('gcc main.c');
    type(`\x1b[HX${RIGHT}\x7f\x1b[3~\x1b[F!`);
    expect(editor.line).toBe('Xc main.c!');
    expect(screen.lines).toEqual(['$ Xc main.c!']);
  });

  it.each([
    ['Ctrl+U', '\x15', 'c'],
    ['Ctrl+K', '\x0b', 'ab'],
    ['Ctrl+D', '\x04', 'ab'],
  ])('deletes with %s', (_name, key, expected) => {
    const { type, editor } = setup();
    type(`abc${LEFT}${key}`);
    expect(editor.line).toBe(expected);
  });

  it('walks through the history and back to the line being typed', () => {
    const { type, enter, editor, screen } = setup();
    enter('ls');
    enter('ls');
    enter('gcc main.c');
    type('./ma');
    const seen = [UP, UP, UP, DOWN, DOWN].map((key) => {
      type(key);
      return editor.line;
    });
    expect(seen).toEqual(['gcc main.c', 'ls', 'ls', 'gcc main.c', './ma']);
    expect(screen.lines.at(-1)).toBe('$ ./ma');
  });

  it('redraws a line that wraps, with wide characters, without leaving traces', () => {
    const { type, screen } = setup(10);
    type('echo 日本語です');
    expect(screen.lines).toEqual(['$ echo 日', '本語です']);
    type(`${LEFT.repeat(5)}X`);
    expect(screen.lines).toEqual(['$ echo X日', '本語です']);
    type('\x01\x0b');
    expect(screen.lines).toEqual(['$']);
  });

  it('keeps the cursor right when the line ends at the edge of the screen', () => {
    const { type, screen } = setup(10);
    type('12345678');
    expect([screen.row, screen.column]).toEqual([1, 0]);
    type('9');
    type(`${LEFT}\x7f`);
    expect(screen.lines).toEqual(['$ 12345679', '']);
    expect([screen.row, screen.column]).toEqual([0, 9]);
  });

  it('drops the line on Ctrl+C', () => {
    const { type, screen, editor } = setup();
    expect(type('abc\x03rest')).toMatchObject({ action: { kind: 'interrupt' }, rest: 'rest' });
    expect(editor.line).toBe('');
    expect(screen.lines).toEqual(['$ abc^C', '']);
  });

  it('ignores unknown keys and control characters', () => {
    const { type, editor } = setup();
    type('a\x1b[5~\x1bOP\x1b\x02\u009bb');
    expect(editor.line).toBe('ab');
  });

  it('asks for completion with the text before the cursor', () => {
    const { type } = setup();
    expect(type(`gcc ma.c${LEFT.repeat(2)}\t`).action).toEqual({ kind: 'complete', before: 'gcc ma' });
  });
});
