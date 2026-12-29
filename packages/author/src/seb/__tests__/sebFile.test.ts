// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { MAX_SEB_BYTES, readSebFile, type SebFileError } from '../sebFile.js';

const FIXTURE = new Uint8Array(readFileSync(join(import.meta.dirname, 'fixtures/local-exam-capture.seb')));
// この実装の出力ではない。macOS の SEB 3.7.2 (Apple silicon) がこの .seb で受験したときに実際に返した
// SHA-256(ページの URL + Config Key) と一致することを、別に確かめた値
const FIXTURE_CONFIG_KEY = 'ca3ea64236ffac923f664f6fd971c0d4680ca5571a152072d6b8e296d8fed97f';

const utf8 = (text: string) => new TextEncoder().encode(text);
const gzip = (bytes: Uint8Array) => new Uint8Array(gzipSync(bytes));
const withPrefix = (prefix: string, bytes: Uint8Array) => new Uint8Array([...utf8(prefix), ...bytes]);
const plist = (body: string) => utf8(`<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">${body}</plist>`);

async function configKeyOf(bytes: Uint8Array): Promise<string> {
  const result = await readSebFile(bytes);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.configKey;
}

async function errorOf(bytes: Uint8Array): Promise<SebFileError> {
  const result = await readSebFile(bytes);
  if (result.ok) throw new Error('expected an error');
  return result.error;
}

describe('readSebFile: readable files', () => {
  it('computes the Config Key that a real SEB used for the same file', async () => {
    expect(await configKeyOf(FIXTURE)).toBe(FIXTURE_CONFIG_KEY);
  });

  it.each([
    ['gzipped XML', gzip(FIXTURE)],
    ['plnd + XML', withPrefix('plnd', FIXTURE)],
    ['plnd + gzipped XML', withPrefix('plnd', gzip(FIXTURE))],
    ['gzipped plnd + XML', gzip(withPrefix('plnd', FIXTURE))],
    ['gzipped plnd + gzipped XML', gzip(withPrefix('plnd', gzip(FIXTURE)))],
  ])('computes the same Config Key from %s as from plain XML', async (_name, bytes) => {
    expect(await configKeyOf(bytes)).toBe(FIXTURE_CONFIG_KEY);
  });

  // happy-dom は XML 宣言の前の空白を許すので、空白を外す処理 (Chromium では要る) が消えてもここでは落ちない
  it('accepts a UTF-8 BOM and whitespace before the XML declaration', async () => {
    expect(await configKeyOf(withPrefix('\ufeff\r\n ', FIXTURE))).toBe(FIXTURE_CONFIG_KEY);
  });

  // happy-dom は CR を直さないので、値だけでは守れない。Chromium の DOMParser は生の CRLF を LF に直す
  it('keeps CRLF inside strings, as macOS does', async () => {
    const parse = vi.spyOn(DOMParser.prototype, 'parseFromString');
    const result = await readSebFile(plist('<dict>\r\n<key>a</key>\r\n<string>x\r\ny</string>\r\n</dict>'));
    expect(result.ok && result.settings.entries.get('a')).toEqual({ type: 'string', value: 'x\r\ny' });
    expect(parse.mock.calls[0]![0]).toContain('<string>x&#13;\ny</string>');
    parse.mockRestore();
  });

  it('returns the settings with their types, including originatorVersion', async () => {
    const result = await readSebFile(FIXTURE);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    const { entries } = result.settings;
    expect([entries.get('allowQuit'), entries.get('browserWindowWebView'), entries.get('originatorVersion')]).toEqual([
      { type: 'boolean', value: true },
      { type: 'integer', value: 3n },
      { type: 'string', value: 'SEB_OSX_3.7.2' },
    ]);
  });
});

describe('readSebFile: containers it cannot read', () => {
  it.each([
    ['pswd', 'password'],
    ['pwcc', 'password'],
    ['pkhs', 'public-key'],
    ['phsk', 'public-key'],
  ])('reports %s as encrypted with a %s', async (prefix, scheme) => {
    expect(await errorOf(withPrefix(prefix, new Uint8Array([1, 2, 3])))).toEqual({ kind: 'encrypted', scheme });
  });

  it('reports encryption inside the outer gzip', async () => {
    expect(await errorOf(gzip(withPrefix('pswd', new Uint8Array([1, 2, 3]))))).toEqual({
      kind: 'encrypted',
      scheme: 'password',
    });
  });

  it.each([
    ['an empty file', new Uint8Array()],
    ['a JSON file', utf8('{"startURL":"https://example.com/"}')],
    ['a gzipped text file', gzip(utf8('hello'))],
  ])('reports %s as not a .seb file', async (_name, bytes) => {
    expect(await errorOf(bytes)).toEqual({ kind: 'not-seb' });
  });

  it.each([
    ['truncated', gzip(FIXTURE).slice(0, -20)],
    ['corrupted', gzip(FIXTURE).fill(0xff, 20, 60)],
  ])('reports a %s gzip as broken', async (_name, bytes) => {
    expect(await errorOf(bytes)).toEqual({ kind: 'broken', part: 'gzip' });
  });

  it('reports a file over the size limit as too large', async () => {
    expect(await errorOf(new Uint8Array(MAX_SEB_BYTES + 1))).toEqual({ kind: 'too-large' });
  });

  it('reports a small gzip that expands over the size limit as too large', async () => {
    expect(await errorOf(gzip(new Uint8Array(MAX_SEB_BYTES + 1)))).toEqual({ kind: 'too-large' });
  });
});

describe('readSebFile: broken contents', () => {
  it.each([
    ['a truncated document', FIXTURE.slice(0, -30)],
    ['mismatched tags', plist('<dict><key>a</dict></key>')],
    ['bytes that are not UTF-8', new Uint8Array([...plist('<dict/>'), 0xff])],
  ])('reports %s as broken XML', async (_name, bytes) => {
    expect(await errorOf(bytes)).toEqual({ kind: 'broken', part: 'xml' });
  });

  it.each([
    ['a root other than plist', utf8('<?xml version="1.0"?><svg/>')],
    ['a plist without a value', plist('')],
    ['a plist whose value is not a dict', plist('<array/>')],
    ['a plist with two values', plist('<dict/><dict/>')],
    ['a key without a value', plist('<dict><key>a</key></dict>')],
    ['a value without a key', plist('<dict><true/><true/></dict>')],
    ['the same key twice in a dict', plist('<dict><key>a</key><true/><key>a</key><false/></dict>')],
    ['an unknown element', plist('<dict><key>a</key><float>1</float></dict>')],
    ['text between elements', plist('<dict>x<key>a</key><true/></dict>')],
    ['an element inside a string', plist('<dict><key>a</key><string>x<b/></string></dict>')],
    ['a boolean with contents', plist('<dict><key>a</key><true>false</true></dict>')],
    ['an integer that is not a number', plist('<dict><key>a</key><integer>1.5</integer></dict>')],
    ['a real that is not a number', plist('<dict><key>a</key><real>1,5</real></dict>')],
    ['data that is not base64', plist('<dict><key>a</key><data>@@@</data></dict>')],
    ['extremely deep nesting', plist(`<dict><key>a</key>${'<array>'.repeat(500)}${'</array>'.repeat(500)}</dict>`)],
  ])('reports %s as a broken plist', async (_name, bytes) => {
    expect(await errorOf(bytes)).toEqual({ kind: 'broken', part: 'plist' });
  });

  it('allows the same key in different dicts', async () => {
    const result = await readSebFile(plist('<dict><key>a</key><dict><key>a</key><true/></dict></dict>'));
    expect(result.ok).toBe(true);
  });
});

describe('readSebFile: values with no single canonical form', () => {
  it('reports where a date is', async () => {
    const bytes = plist(
      '<dict><key>a</key><array><true/><dict><key>b</key><date>2026-01-01T00:00:00Z</date></dict></array></dict>'
    );
    expect(await errorOf(bytes)).toEqual({ kind: 'unsupported-value', path: 'a[1].b', type: 'date' });
  });

  it.each(['9223372036854775808', '-9223372036854775809'])('reports integer %s outside 64 bits', async (text) => {
    expect(await errorOf(plist(`<dict><key>a</key><integer>${text}</integer></dict>`))).toEqual({
      kind: 'unsupported-value',
      path: 'a',
      type: 'integer',
    });
  });

  it.each(['nan', '-inf', '1e999'])('reports real %s, which is not finite', async (text) => {
    expect(await errorOf(plist(`<dict><key>a</key><real>${text}</real></dict>`))).toEqual({
      kind: 'unsupported-value',
      path: 'a',
      type: 'real',
    });
  });
});
