/** 実行ボタンが打つコマンド行 (#1628) */
import { describe, expect, it } from 'vitest';
import { parseCommandLine } from '../commandLine.js';
import { compileAndRunLine, quoteWord } from '../runLine.js';

/** 行を、シェルが読むとおりの単語に戻す */
function commandsOf(line: string | null): string[][] {
  const parsed = parseCommandLine(line ?? '|', 0);
  if (!parsed.ok) throw new Error(`cannot read: ${line}`);
  return parsed.commands.map(({ words }) => words.map(({ text, glob }) => (glob ? `glob:${text}` : text)));
}

describe('compileAndRunLine', () => {
  it('writes what a class would type, with the warnings on', () => {
    expect(compileAndRunLine('main.c', [], [])).toBe('gcc -Wall main.c -o main && ./main');
  });

  it('lists the other sources but not the headers, and passes the arguments', () => {
    expect(compileAndRunLine('課題1.c', ['add.c', 'add.h'], ['10', 'a b'])).toBe(
      "gcc -Wall 課題1.c add.c -o 課題1 && ./課題1 10 'a b'"
    );
  });

  it('is read back as the same names and arguments, whatever characters they have', () => {
    const names = ['my work', "it's", '$?', '*', '-x', '@list', 'a&&b', '#1', 'a;b|c', 'é', '"'];
    const args = ['', ...names, '<', '>', '\\', '$(x)', '`x`', '~', '!!', '-O2'];
    for (const name of names) {
      const [build, run] = commandsOf(compileAndRunLine(`${name}.c`, [], args)) as [string[], string[]];
      const file = /^[-@]/.test(name) ? `./${name}` : name;
      expect(build).toEqual(['gcc', '-Wall', `${file}.c`, '-o', file]);
      expect(run).toEqual([`./${name}`, ...args]);
    }
  });

  it('gives no line for characters a terminal cannot show', () => {
    for (const arg of ['a\nb', '\x1b[2J', '\t']) expect(compileAndRunLine('main.c', [], [arg])).toBeNull();
  });
});

it('quotes only the words that need it', () => {
  expect(['main.c', './main', '-O2', 'a=b', '課題', 'a b', ''].map(quoteWord)).toEqual([
    'main.c',
    './main',
    '-O2',
    'a=b',
    '課題',
    "'a b'",
    "''",
  ]);
});
