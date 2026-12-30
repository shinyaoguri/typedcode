import { describe, expect, it } from 'vitest';
import { MODE_CAPABILITIES, resolveEditorLocation } from '../../core/mode.js';
import { defaultLanguageSearch, resolveDefaultLanguage } from '../defaultLanguage.js';

function resolve(search: string, path = '/') {
  const location = resolveEditorLocation(path)!;
  return resolveDefaultLanguage(search, location, MODE_CAPABILITIES[location.mode]);
}

const C = { language: 'c', rejected: false };
const REJECTED = { language: 'c', rejected: true };

describe('resolveDefaultLanguage (#1620)', () => {
  it('is C, without a notice, when the url does not name a language', () => {
    expect(resolve('')).toEqual(C);
    expect(resolve('?proof=v2')).toEqual(C);
  });

  it.each([
    ['python', 'python'],
    ['Python', 'python'],
    ['py', 'python'],
    ['cpp', 'cpp'],
    ['c++', 'cpp'],
    ['C%2B%2B', 'cpp'],
    ['js', 'javascript'],
    ['ts', 'typescript'],
    ['p5.js', 'p5js'],
    ['Plain%20Text', 'plaintext'],
  ])('reads %s as %s', (value, language) => {
    expect(resolve(`?language=${value}`)).toEqual({ language, rejected: false });
  });

  it.each(['', 'pyhton', 'ja', 'html', 'css'])('falls back to C and says so for "%s"', (value) => {
    expect(resolve(`?language=${value}`)).toEqual(REJECTED);
  });

  it('works on every entry but offers p5.js only where sketches run', () => {
    expect(resolve('?language=python', '/class')).toEqual({ language: 'python', rejected: false });
    expect(resolve('?language=python', '/seb/assignment')).toEqual({ language: 'python', rejected: false });
    expect(resolve('?language=p5js')).toEqual({ language: 'p5js', rejected: false });
    expect(resolve('?language=p5js', '/class')).toEqual(REJECTED);
  });

  it('is not read where the problem file decides the languages', () => {
    for (const path of ['/exam', '/w/exam/midterm/A', '/w/class/week-1/classroom']) {
      expect(resolve('?language=python', path)).toEqual(C);
      expect(resolve('?language=unknown', path)).toEqual(C);
    }
  });
});

describe('defaultLanguageSearch (#1620)', () => {
  it('keeps the language and nothing else', () => {
    expect(defaultLanguageSearch('?reset=1&language=c++&x=2')).toBe('?language=c%2B%2B');
    expect(defaultLanguageSearch('?reset=1')).toBe('');
  });
});
