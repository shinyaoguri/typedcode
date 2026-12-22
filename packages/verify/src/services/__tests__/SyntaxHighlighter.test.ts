/**
 * SyntaxHighlighter の言語判定まわり (自動推定・対応判定・一覧) のテスト。
 */

import { describe, expect, it } from 'vitest';
import { SyntaxHighlighter } from '../SyntaxHighlighter.js';

describe('SyntaxHighlighter.highlightAuto', () => {
  it('detects a registered language and returns highlighted HTML', () => {
    const code = 'def greet(name):\n    if name is None:\n        return None\n    print(f"hello {name}")\n';
    const result = SyntaxHighlighter.highlightAuto(code);
    expect(result.language).toBe('python');
    expect(result.value).toContain('<span class="hljs-');
  });

  it('reports plaintext when no language is detected', () => {
    const result = SyntaxHighlighter.highlightAuto('');
    expect(result).toEqual({ value: '', language: 'plaintext' });
  });
});

describe('SyntaxHighlighter.isLanguageSupported', () => {
  it('accepts a directly registered language', () => {
    expect(SyntaxHighlighter.isLanguageSupported('python')).toBe(true);
  });

  it('accepts a language reachable only through the local alias table', () => {
    expect(SyntaxHighlighter.isLanguageSupported('kotlin')).toBe(true);
  });

  it('rejects a language that is neither registered nor aliased', () => {
    expect(SyntaxHighlighter.isLanguageSupported('cobol')).toBe(false);
  });
});

describe('SyntaxHighlighter.getSupportedLanguages', () => {
  it('lists the registered languages', () => {
    expect(SyntaxHighlighter.getSupportedLanguages()).toEqual(expect.arrayContaining(['javascript', 'python', 'c']));
  });
});

describe('SyntaxHighlighter with p5.js (#1295)', () => {
  it('highlights a sketch as JavaScript', () => {
    const code = 'function draw() {}';
    expect(SyntaxHighlighter.highlight(code, 'p5js')).toBe(SyntaxHighlighter.highlight(code, 'javascript'));
    expect(SyntaxHighlighter.highlight(code, 'p5js')).toContain('<span class="hljs-');
  });
});
