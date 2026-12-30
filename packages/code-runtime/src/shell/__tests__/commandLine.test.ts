/** コマンド行の解釈 (#1619) */
import { describe, expect, it } from 'vitest';
import { expandWord, parseCommandLine } from '../commandLine.js';

function read(line: string, lastExitCode = 0) {
  const parsed = parseCommandLine(line, lastExitCode);
  if (!parsed.ok) return parsed;
  return parsed.commands.map(({ words, redirects, onlyAfterSuccess }) => ({
    words: words.map(({ text }) => text),
    redirects: redirects.map(({ kind, target }) => `${kind} ${target.text}`),
    onlyAfterSuccess,
  }));
}

const words = (line: string, lastExitCode = 0) => {
  const commands = read(line, lastExitCode);
  return Array.isArray(commands) ? commands.map((command) => command.words) : commands;
};

describe('parseCommandLine', () => {
  it('splits words on spaces and tabs', () => {
    expect(words('  gcc  main.c\t-o main ')).toEqual([['gcc', 'main.c', '-o', 'main']]);
    expect(words('')).toEqual([]);
  });

  it('keeps quoted and escaped text in one word', () => {
    expect(words(`./main "a b" 'c "d"' e\\ f "x\\"y" ''`)).toEqual([['./main', 'a b', 'c "d"', 'e f', 'x"y', '']]);
  });

  it('chains commands with && and ;', () => {
    expect(read('gcc main.c && ./a.out; ls;')).toEqual([
      { words: ['gcc', 'main.c'], redirects: [], onlyAfterSuccess: false },
      { words: ['./a.out'], redirects: [], onlyAfterSuccess: true },
      { words: ['ls'], redirects: [], onlyAfterSuccess: false },
    ]);
  });

  it('reads redirects with and without spaces', () => {
    expect(read('./main<in.txt >> out.txt')).toEqual([
      { words: ['./main'], redirects: ['< in.txt', '>> out.txt'], onlyAfterSuccess: false },
    ]);
  });

  it('replaces $? with the last exit code, except in single quotes', () => {
    expect(words(`echo $? "is $?" '$?'`, 3)).toEqual([['echo', '3', 'is 3', '$?']]);
  });

  it('ignores a comment, but not a # inside a word', () => {
    expect(words('echo a#b # note')).toEqual([['echo', 'a#b']]);
  });

  it.each([
    ['ls | cat', '|'],
    ['a || b', '||'],
    ['./main &', '&'],
    ['./main 2> err.txt', '2>'],
    ['./main >&2', '>&'],
    ['cat << EOF', '<<'],
    ['echo $(ls)', '$'],
    ['echo `ls`', '`'],
  ])('refuses %s instead of giving it another meaning', (line, token) => {
    expect(read(line)).toEqual({ ok: false, reason: 'unsupported', token });
  });

  it.each([
    ['&& ls', '&&'],
    ['ls ;; ls', ';'],
    ['ls &&', 'newline'],
    ['./main >', 'newline'],
    ['./main > ; ls', ';'],
    ['> out.txt', 'newline'],
  ])('reports the token that does not fit in %s', (line, token) => {
    expect(read(line)).toEqual({ ok: false, reason: 'syntax', token });
  });

  it.each(['"', "'"])('reports an unclosed %s', (quote) => {
    expect(read(`echo ${quote}a`)).toEqual({ ok: false, reason: 'unclosed', token: quote });
  });
});

describe('expandWord', () => {
  const names = ['main.c', 'add.c', 'add.h', '.hidden.c', 'output/x.c'];
  const expand = (line: string) => {
    const parsed = parseCommandLine(line, 0);
    return parsed.ok ? parsed.commands[0]!.words.flatMap((word) => expandWord(word, names)) : null;
  };

  it('expands * and ? to the matching file names in order', () => {
    expect(expand('gcc *.c')).toEqual(['gcc', 'add.c', 'main.c']);
    expect(expand('ls add.?')).toEqual(['ls', 'add.c', 'add.h']);
    expect(expand('ls ./a*')).toEqual(['ls', './add.c', './add.h']);
  });

  it('leaves the pattern as typed when it is quoted or matches nothing', () => {
    expect(expand('echo "*.c" *.txt')).toEqual(['echo', '*.c', '*.txt']);
  });
});
