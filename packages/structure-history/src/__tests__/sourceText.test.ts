import { describe, expect, it } from 'vitest';
import { comparisonKeyOf, displayTextOf } from '../sourceText.js';

describe('comparisonKeyOf', () => {
  it.each([
    ['whitespace', 'a=-1;', 'a = -1;'],
    ['comments', 'f(a);', 'f( /* first */ a); // call'],
  ])('ignores %s', (_, one, other) => {
    expect(comparisonKeyOf(one)).toBe(comparisonKeyOf(other));
  });

  it.each([
    ['spaces inside a string', 'puts("a b")', 'puts("ab")'],
    ['a comment marker inside a string', 'puts("//a")', 'puts("//b")'],
    ['how operators are grouped', 'a+ ++b', 'a++ +b'],
    ['a relational operator', 'i <= n', 'i < n'],
    ['a character literal', "c == ' '", "c == '  '"],
  ])('keeps %s', (_, one, other) => {
    expect(comparisonKeyOf(one)).not.toBe(comparisonKeyOf(other));
  });
});

describe('displayTextOf', () => {
  it('shows a statement written over several lines on one line', () => {
    expect(displayTextOf('f(a,\n    b);')).toBe('f(a, b);');
  });
});
