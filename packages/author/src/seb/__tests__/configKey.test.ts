// @vitest-environment happy-dom
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { canonicalSettings, computeConfigKey } from '../configKey.js';
import { parseSebPlist, type SebDict } from '../plist.js';

function settings(body: string): SebDict {
  const parsed = parseSebPlist(
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>${body}</dict></plist>`
  );
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  return parsed.settings;
}

/** 期待する文字列は、どのテストも規則から手で書いたもの */
const canonical = (body: string) => canonicalSettings(settings(body));
const canonicalReal = (text: string) => canonical(`<key>r</key><real>${text}</real>`).slice('{"r":'.length, -1);

describe('canonicalSettings: key order', () => {
  it('orders keys ignoring case', () => {
    expect(canonical('<key>b</key><true/><key>C</key><true/><key>a</key><true/><key>B2</key><true/>')).toBe(
      '{"a":true,"b":true,"B2":true,"C":true}'
    );
  });

  it('puts the upper-case spelling first when keys differ only in case', () => {
    expect(canonical('<key>url</key><true/><key>Url</key><false/><key>URL</key><true/>')).toBe(
      '{"URL":true,"Url":false,"url":true}'
    );
  });

  it('orders keys by character code and not by locale rules', () => {
    // ロケールの照合順だと、記号と ä が先に来る
    expect(canonical('<key>ä</key><true/><key>z</key><true/><key>a_b</key><true/><key>a1</key><true/>')).toBe(
      '{"a1":true,"a_b":true,"z":true,"ä":true}'
    );
  });

  it('keeps array items in the order they are written', () => {
    expect(canonical('<key>a</key><array><string>z</string><string>A</string><string>m</string></array>')).toBe(
      '{"a":["z","A","m"]}'
    );
  });
});

describe('canonicalSettings: removed keys', () => {
  it('drops originatorVersion at every depth', () => {
    const version = '<key>originatorVersion</key><string>SEB_OSX_3.7.2</string>';
    expect(
      canonical(
        `${version}<key>a</key><array><dict>${version}<key>x</key><true/></dict></array>` +
          `<key>d</key><dict><key>y</key><true/>${version}</dict>`
      )
    ).toBe('{"a":[{"x":true}],"d":{"y":true}}');
  });

  it('drops only the exact spelling of originatorVersion', () => {
    expect(canonical('<key>OriginatorVersion</key><true/>')).toBe('{"OriginatorVersion":true}');
  });

  it('drops a key whose value is an empty dict', () => {
    expect(canonical('<key>a</key><dict/><key>b</key><true/>')).toBe('{"b":true}');
  });

  it('drops a dict that becomes empty after its own keys are removed', () => {
    expect(
      canonical(
        '<key>a</key><dict><key>b</key><dict><key>originatorVersion</key><string>x</string></dict></dict><key>c</key><true/>'
      )
    ).toBe('{"c":true}');
  });

  it('keeps an empty dict inside an array', () => {
    expect(canonical('<key>a</key><array><dict/><dict/></array>')).toBe('{"a":[{},{}]}');
  });

  it('keeps a key whose value is an empty array', () => {
    expect(canonical('<key>a</key><array/>')).toBe('{"a":[]}');
  });
});

describe('canonicalSettings: values', () => {
  it('writes strings without escaping quotes, backslashes or control characters', () => {
    expect(canonical('<key>s</key><string>a"b\\c\td\ne/é&amp;&lt;</string>')).toBe('{"s":"a"b\\c\td\ne/é&<"}');
  });

  it('writes keys without escaping', () => {
    expect(canonical('<key>k"\\</key><true/>')).toBe('{"k"\\":true}');
  });

  it('keeps leading and trailing whitespace of strings', () => {
    expect(canonical('<key>s</key><string>  a \n</string>')).toBe('{"s":"  a \n"}');
  });

  it('writes booleans as true and false', () => {
    expect(canonical('<key>a</key><true/><key>b</key><false/>')).toBe('{"a":true,"b":false}');
  });

  it('writes data as base64 without line breaks', () => {
    expect(canonical('<key>d</key><data>\n\tAAEC\n\t/v8=\n</data>')).toBe('{"d":"AAEC/v8="}');
  });

  it('writes empty data as an empty string', () => {
    expect(canonical('<key>d</key><data>\n</data>')).toBe('{"d":""}');
  });

  it('writes 64-bit integers without losing digits', () => {
    expect(
      canonical(
        '<key>a</key><integer>9007199254740993</integer><key>b</key><integer>9223372036854775807</integer>' +
          '<key>c</key><integer>-9223372036854775808</integer>'
      )
    ).toBe('{"a":9007199254740993,"b":9223372036854775807,"c":-9223372036854775808}');
  });

  // 期待値は C の printf("%.15g") の出力で、指数の e だけ E にしたもの
  it.each([
    ['0', '0'],
    ['-0.0', '0'],
    ['100', '100'],
    ['-2.5', '-2.5'],
    ['0.1', '0.1'],
    ['0.30000000000000004', '0.3'],
    ['0.3333333333333333', '0.333333333333333'],
    ['0.0001', '0.0001'],
    ['0.00001', '1E-05'],
    ['1.5e-7', '1.5E-07'],
    ['100000000000000', '100000000000000'],
    ['1e15', '1E+15'],
    ['999999999999999.9', '1E+15'],
    ['123456789012345678', '1.23456789012346E+17'],
    ['1e20', '1E+20'],
    ['1e100', '1E+100'],
  ])('writes real %s with 15 significant digits as %s', (source, expected) => {
    expect(canonicalReal(source)).toBe(expected);
  });

  it('rounds a real exactly halfway between two values to the even digit', () => {
    expect([canonicalReal('1000000000000.125'), canonicalReal('1000000000000.375')]).toEqual([
      '1000000000000.12',
      '1000000000000.38',
    ]);
  });
});

describe('computeConfigKey', () => {
  it('returns the lower-case hex SHA-256 of the UTF-8 canonical string', async () => {
    const expected = createHash('sha256').update('{"a":"試験","B":1}', 'utf8').digest('hex');
    expect(await computeConfigKey(settings('<key>B</key><integer>1</integer><key>a</key><string>試験</string>'))).toBe(
      expected
    );
  });
});
