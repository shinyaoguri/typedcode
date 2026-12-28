/** C の本文から取り出す構造 (#1022) */

import { readFileSync, readdirSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadCParser, type ParsedSource, type StructureParser } from '../index.js';

let parser: StructureParser;
beforeAll(async () => {
  parser = await loadCParser();
});

/** 構造を 1 行に。見分ける文字から後ろの語を `@` で示す */
function linesOf(source: string, { constructs }: ParsedSource = parser.parse(source)): string[] {
  return constructs.map(({ kind, path, parts, anchor, intact }) =>
    [
      [...path, kind].join('>'),
      `@${/^(?:\w+|.)/s.exec(source.slice(anchor))?.[0]}`,
      ...parts.map((part) => `[${source.slice(part.start, part.end)}]`),
      ...(intact ? [] : ['broken']),
    ].join(' ')
  );
}

describe('constructs of valid C', () => {
  it('finds every kind of compound statement with the parts it tracks', () => {
    const source = `int f(void) {
  if (a) b(); else { c(); }
  for (;;) break;
  while (d) continue;
  do e(); while (g);
  switch (h) { case 1: i(); break; default: j(); }
  goto end;
end: return 0;
}`;
    expect(linesOf(source)).toEqual([
      'function @f [int f(void)]',
      'f>if @if [a]',
      'f>if>expression @b [b();]',
      'f>if>else @else',
      'f>if>else>expression @c [c();]',
      'f>for @for',
      'f>for>jump @break [break;]',
      'f>while @while [d]',
      'f>while>jump @continue [continue;]',
      'f>do @do [g]',
      'f>do>expression @e [e();]',
      'f>switch @switch [h]',
      'f>switch>case @case [1]',
      'f>switch>case>expression @i [i();]',
      'f>switch>case>jump @break [break;]',
      'f>switch>case @default',
      'f>switch>case>expression @j [j();]',
      'f>jump @goto [goto end;]',
      'f>label @end [end]',
      'f>label>return @return [return 0;]',
    ]);
  });

  it('identifies functions and declarations by their name, not by their type', () => {
    const source = `static int *find(int *a, int n) { return a; }
int (*handler)(int);
const char *names[2] = {"a", "b"}, *other;
typedef struct node { int v; } Node;
struct point { int x; };
int max(int a, int b);`;
    expect(linesOf(source).map((line) => line.replace(/ \[.*/s, ''))).toEqual([
      'function @find',
      'find>return @return',
      'declaration @handler',
      'declaration @names',
      'type @Node',
      'type @struct',
      'declaration @max',
    ]);
  });

  it('reads directives and the code inside conditional ones', () => {
    const source =
      '#include <stdio.h>\n#define N 10\n#define SQ(x) ((x)*(x))\n#ifdef A\nint a;\n#else\nint b;\n#endif\n';
    expect(linesOf(source)).toEqual([
      'directive @# [#include <stdio.h>]',
      'directive @# [#define N 10]',
      'directive @# [#define SQ(x) ((x)*(x))]',
      'declaration @a [int a;]',
      'declaration @b [int b;]',
    ]);
  });

  it('accepts names that are reserved only in C++', () => {
    const source = 'int main(void) { struct node *new = 0; int class = 1; return class; }';
    expect(parser.parse(source).complete).toBe(true);
  });

  it('gives positions in UTF-16 code units after Japanese text and surrogate pairs', () => {
    expect(linesOf('int main(void) { puts("あ😀"); /* 日本語 */ return 0; }').at(-1)).toBe(
      'main>return @return [return 0;]'
    );
  });

  it('reads every C program of the class material without a syntax error', () => {
    const root = new URL('../../../../docs/examples/c-native/', import.meta.url);
    const files = readdirSync(root, { recursive: true, encoding: 'utf-8' }).filter((name) => name.endsWith('.c'));
    const incomplete = files.filter((name) => !parser.parse(readFileSync(new URL(name, root), 'utf-8')).complete);

    expect(files.length).toBeGreaterThan(5);
    expect(incomplete).toEqual([]);
  });
});

describe('constructs of unfinished C', () => {
  it('marks only the statement with the missing semicolon as broken', () => {
    const source = 'int main(void) {\n  int a = 1\n  int b = 2;\n  return b;\n}';
    const parsed = parser.parse(source);

    expect(parsed.complete).toBe(false);
    expect(linesOf(source, parsed).filter((line) => line.endsWith('broken'))).toEqual([
      'main>declaration @a [int a = 1] broken',
    ]);
  });

  it('keeps the finished statements of a function that is not closed', () => {
    const lines = linesOf('int main(void) {\n  int a = 1;\n  if (a) {\n    f();\n');

    expect(lines.some((line) => line.endsWith('[int a = 1;]'))).toBe(true);
    expect(lines.some((line) => line.endsWith('[f();]'))).toBe(true);
  });

  it('marks a condition with a missing operand as broken', () => {
    expect(linesOf('int main(void) { if (x > ) { f(); } }')).toContain('main>if @if [x >] broken');
  });

  it('returns no construct for an empty document', () => {
    expect(parser.parse('')).toEqual({ constructs: [], complete: true });
  });
});
