// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { parseSebPlist, type SebDict } from '../plist.js';
import { sebStartHost, sebWarnings } from '../sebWarnings.js';
import { MOODLE_SETTINGS, type SebInput, sebText } from './sebText.js';

const EDITOR = 'https://typedcode.example';

function dict(settings: Record<string, SebInput>): SebDict {
  const parsed = parseSebPlist(sebText(settings));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  return parsed.settings;
}

const warningsOf = (settings: Record<string, SebInput>, languages: readonly string[] = ['c']) =>
  sebWarnings(dict(settings), { editorOrigin: EDITOR, languages });
const kindsOf = (settings: Record<string, SebInput>) => warningsOf(settings).map(({ kind }) => kind);

describe('sebWarnings', () => {
  it('gives no warning for the settings that a Moodle quiz hands out', () => {
    expect(warningsOf(MOODLE_SETTINGS)).toEqual([]);
  });

  it('warns only about uploads for a Moodle quiz configured by hand, which leaves allowUploads out', () => {
    const { allowUploads: _allowUploads, ...manual } = MOODLE_SETTINGS;
    expect(kindsOf(manual)).toEqual(['uploads']);
  });

  it.each<[string, Record<string, SebInput>, string]>([
    ['another WebView policy', { browserWindowWebView: 1 }, 'legacy-webview'],
    ['the content filter', { URLFilterEnableContentFilter: true }, 'content-filter'],
    ['downloads turned off', { allowDownloads: false }, 'downloads'],
    ['downloads and uploads turned off together', { allowDownUploads: false }, 'downloads'],
    ['uploads turned off', { allowUploads: false }, 'uploads'],
    ['screen capture', { allowScreenCapture: true }, 'screen-capture'],
    ['screen capture in the browser', { browserMediaCaptureScreen: true }, 'screen-capture'],
    ['a TypedCode start URL outside /seb', { startURL: `${EDITOR}/exam` }, 'start-url'],
  ])('warns about %s', (_name, change, kind) => {
    expect(kindsOf({ ...MOODLE_SETTINGS, ...change })).toEqual([kind]);
  });

  it('warns about the legacy WebView when the policy is not written', () => {
    const { browserWindowWebView: _browserWindowWebView, ...rest } = MOODLE_SETTINGS;
    expect(kindsOf(rest)).toEqual(['legacy-webview']);
  });

  it('gives no warning when every checked setting is written with a value that works', () => {
    const written = {
      URLFilterEnableContentFilter: false,
      allowDownloads: true,
      allowDownUploads: true,
      allowScreenCapture: false,
      browserMediaCaptureScreen: false,
      URLFilterEnable: false,
    };
    expect(warningsOf({ ...MOODLE_SETTINGS, ...written })).toEqual([]);
  });

  it.each([
    [`${EDITOR}/seb`, []],
    [`${EDITOR}/seb/exam`, []],
    [`${EDITOR}/sebastian`, ['start-url']],
    ['not a URL', []],
  ])('judges the start URL %s', (startURL, expected) => {
    expect(kindsOf({ ...MOODLE_SETTINGS, startURL })).toEqual(expected);
  });
});

describe('sebWarnings: URL filter', () => {
  const rule = (expression: string, rest: Record<string, SebInput> = {}) => ({
    active: true,
    action: 1,
    regex: false,
    expression,
    ...rest,
  });
  const blocked = (rules: readonly SebInput[], languages: readonly string[] = []) => {
    const [warning] = warningsOf({ ...MOODLE_SETTINGS, URLFilterEnable: true, URLFilterRules: rules }, languages);
    return warning?.kind === 'url-filter' ? warning.hosts : [];
  };
  const COMMON = [rule('typedcode.example'), rule('challenges.cloudflare.com')];

  it('lists the editor and the human verification when no rule allows them', () => {
    expect(blocked([])).toEqual(['typedcode.example', 'challenges.cloudflare.com']);
  });

  it.each([
    [['javascript'], []],
    [['c'], ['assets.typedcode.dev']],
    [['c', 'cpp'], ['assets.typedcode.dev']],
    [['python'], ['cdn.jsdelivr.net', 'pypi.org', 'files.pythonhosted.org']],
  ])('lists the hosts that running %j needs', (languages, expected) => {
    expect(blocked(COMMON, languages)).toEqual(expected);
  });

  it.each([
    ['a host', rule('typedcode.example')],
    ['a URL with a path', rule('https://typedcode.example/*')],
    ['a host and a port', rule('typedcode.example:443')],
    ['a parent domain', rule('example')],
    ['a wildcard host', rule('*code.example')],
    ['every host', rule('*')],
    ['any scheme', rule('*://typedcode.example')],
    ['an exact host', rule('.typedcode.example')],
    ['a regular expression', rule('^https://typedcode\\.example/', { regex: true })],
  ])('accepts %s as allowing the editor', (_name, allowing) => {
    expect(blocked([allowing, COMMON[1]!])).toEqual([]);
  });

  it.each([
    ['is not active', rule('typedcode.example', { active: false })],
    ['blocks', rule('typedcode.example', { action: 0 })],
    ['is for another scheme', rule('http://typedcode.example')],
    ['only ends with the same letters', rule('code.example')],
    ['allows exactly a parent domain', rule('.example')],
    ['is a regular expression for another host', rule('^https://other\\.example/', { regex: true })],
    ['is a broken regular expression', rule('(', { regex: true })],
    ['is empty', rule('')],
  ])('does not count a rule that %s', (_name, other) => {
    expect(blocked([other, COMMON[1]!])).toEqual(['typedcode.example']);
  });
});

describe('sebStartHost', () => {
  it.each([
    ['https://moodle.example.ac.jp/quiz', 'moodle.example.ac.jp'],
    ['http://localhost:5173/seb/exam', 'localhost:5173'],
    ['not a URL', null],
  ])('reads the host of %s', (startURL, host) => {
    expect(sebStartHost(dict({ startURL }))).toBe(host);
  });
});
