/**
 * TemplateParser のテスト (#931)。
 *
 * テンプレートの取り込みはタブを作り直す入口で、パーサが通したファイル名・言語・内容が
 * そのまま新しいタブ (と証明の初期内容) になる。受け付けてはいけない入力を
 * TemplateValidationError で止めること、既定値と正規化を確かめる。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TemplateParser, TemplateValidationError } from '../TemplateParser.js';

const parser = new TemplateParser();

/** files の 1 要素だけを差し替えたテンプレートの YAML を作る */
function withFile(file: string): string {
  return `version: "1.0"\nfiles:\n${file}`;
}

function expectRejects(content: string, message: RegExp): void {
  let caught: unknown;
  try {
    parser.parse(content);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(TemplateValidationError);
  expect((caught as Error).message).toMatch(message);
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('TemplateParser.parse — accepted templates', () => {
  it('returns version, metadata and files exactly as written in a complete template', () => {
    const parsed = parser.parse(
      [
        'version: "2.0"',
        'metadata:',
        '  name: 課題1',
        '  author: teacher',
        '  description: はじめての C',
        'files:',
        '  - filename: main.c',
        '    language: c',
        '    content: "int main(void) { return 0; }\\n"',
        '  - filename: util.py',
        '    language: python',
        '    content: "x = 1"',
      ].join('\n')
    );

    expect(parsed).toEqual({
      version: '2.0',
      metadata: { name: '課題1', author: 'teacher', description: 'はじめての C' },
      files: [
        { filename: 'main.c', language: 'c', content: 'int main(void) { return 0; }\n' },
        { filename: 'util.py', language: 'python', content: 'x = 1' },
      ],
    });
  });

  it('defaults version to 1.0, metadata to {} and content to an empty string when they are omitted', () => {
    const parsed = parser.parse('files:\n  - filename: a.js\n    language: javascript\n');

    expect(parsed).toEqual({
      version: '1.0',
      metadata: {},
      files: [{ filename: 'a.js', language: 'javascript', content: '' }],
    });
  });

  it('treats explicit null version and metadata the same as omitted ones', () => {
    const parsed = parser.parse('version: null\nmetadata: null\nfiles:\n  - filename: a.c\n    language: c\n');

    expect(parsed.version).toBe('1.0');
    expect(parsed.metadata).toEqual({});
  });

  it('trims the filename and lower-cases and trims the language', () => {
    const parsed = parser.parse(withFile('  - filename: "  Main.java  "\n    language: "  JAVA "\n'));

    expect(parsed.files[0]).toMatchObject({ filename: 'Main.java', language: 'java' });
  });

  it('falls back to plaintext for a language the editor does not support', () => {
    const parsed = parser.parse(withFile('  - filename: a.hs\n    language: haskell\n'));

    expect(parsed.files[0]?.language).toBe('plaintext');
  });

  it('keeps only the metadata keys that are present', () => {
    const parsed = parser.parse('metadata:\n  author: only-author\nfiles:\n  - filename: a.c\n    language: c\n');

    expect(parsed.metadata).toEqual({ author: 'only-author' });
  });

  it('accepts exactly 20 files and content of exactly 100KB (the limits are inclusive)', () => {
    const files = Array.from({ length: 20 }, (_, i) => `  - filename: f${i}.c\n    language: c\n`).join('');
    expect(parser.parse(`files:\n${files}`).files).toHaveLength(20);

    const content = 'a'.repeat(100 * 1024);
    const parsed = parser.parse(withFile(`  - filename: big.c\n    language: c\n    content: "${content}"\n`));
    expect(parsed.files[0]?.content).toHaveLength(100 * 1024);
  });

  it('accepts a 255-character filename (the limit is inclusive)', () => {
    const name = `${'a'.repeat(253)}.c`;
    const parsed = parser.parse(withFile(`  - filename: ${name}\n    language: c\n`));

    expect(parsed.files[0]?.filename).toBe(name);
  });
});

describe('TemplateParser.parse — rejected templates', () => {
  it('rejects empty and whitespace-only input as an empty template, not as a YAML error', () => {
    expectRejects('', /^テンプレートファイルが空です$/);
    expectRejects('   \n  ', /^テンプレートファイルが空です$/);
  });

  it('wraps a YAML syntax error in TemplateValidationError', () => {
    expectRejects('files: [unclosed', /YAMLパースエラー/);
  });

  it('rejects a document that is not a mapping', () => {
    expectRejects('42', /オブジェクトである必要があります/);
    expectRejects('null', /オブジェクトである必要があります/);
  });

  it('rejects a non-string version', () => {
    expectRejects('version: 2\nfiles:\n  - filename: a.c\n    language: c\n', /versionは文字列/);
  });

  it('rejects metadata that is not an object', () => {
    expectRejects('metadata: hello\nfiles:\n  - filename: a.c\n    language: c\n', /metadataはオブジェクト/);
  });

  it.each([
    ['name', /metadata\.nameは文字列/],
    ['author', /metadata\.authorは文字列/],
    ['description', /metadata\.descriptionは文字列/],
  ])('rejects a non-string metadata.%s', (key, message) => {
    expectRejects(`metadata:\n  ${key}: 1\nfiles:\n  - filename: a.c\n    language: c\n`, message);
  });

  it('rejects missing, non-array and empty files', () => {
    expectRejects('version: "1.0"\n', /filesは配列/);
    expectRejects('files: main.c\n', /filesは配列/);
    expectRejects('files: []\n', /少なくとも1つのファイル/);
  });

  it('rejects more than 20 files', () => {
    const files = Array.from({ length: 21 }, (_, i) => `  - filename: f${i}.c\n    language: c\n`).join('');
    expectRejects(`files:\n${files}`, /ファイル数が上限（20）/);
  });

  it('rejects two files with the same filename after trimming', () => {
    expectRejects(
      'files:\n  - filename: a.c\n    language: c\n  - filename: " a.c "\n    language: c\n',
      /重複したファイル名: a\.c/
    );
  });

  it('rejects a file entry that is not an object, naming its index', () => {
    expectRejects('files:\n  - filename: a.c\n    language: c\n  - just-a-string\n', /files\[1\]はオブジェクト/);
    expectRejects('files:\n  - null\n', /files\[0\]はオブジェクト/);
  });

  it('rejects a missing, non-string or blank filename', () => {
    expectRejects(withFile('  - language: c\n'), /files\[0\]\.filenameは空でない文字列/);
    expectRejects(withFile('  - filename: 1\n    language: c\n'), /files\[0\]\.filenameは空でない文字列/);
    expectRejects(withFile('  - filename: "   "\n    language: c\n'), /files\[0\]\.filenameは空でない文字列/);
  });

  it('rejects a filename longer than 255 characters', () => {
    expectRejects(
      withFile(`  - filename: ${'a'.repeat(256)}\n    language: c\n`),
      /filenameが長すぎます（最大255文字）/
    );
  });

  it.each([
    ['path traversal', '"../etc/passwd"'],
    ['a reserved character', '"a<b.c"'],
    ['a control character', '"a\\tb.c"'],
  ])('rejects a filename containing %s', (_label, filename) => {
    expectRejects(withFile(`  - filename: ${filename}\n    language: c\n`), /filenameに無効な文字/);
  });

  it('rejects a missing, non-string or blank language', () => {
    expectRejects(withFile('  - filename: a.c\n'), /files\[0\]\.languageは空でない文字列/);
    expectRejects(withFile('  - filename: a.c\n    language: 3\n'), /files\[0\]\.languageは空でない文字列/);
    expectRejects(withFile('  - filename: a.c\n    language: "  "\n'), /files\[0\]\.languageは空でない文字列/);
  });

  it('rejects non-string content', () => {
    expectRejects(withFile('  - filename: a.c\n    language: c\n    content: 12\n'), /files\[0\]\.contentは文字列/);
  });

  it('rejects content larger than 100KB', () => {
    const content = 'a'.repeat(100 * 1024 + 1);
    expectRejects(
      withFile(`  - filename: a.c\n    language: c\n    content: "${content}"\n`),
      /contentが大きすぎます（最大100KB）/
    );
  });
});
