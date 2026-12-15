/** SEB の調査ページの純関数 (#1043)。 */
import { describe, it, expect } from 'vitest';
import {
  buildProbeReport,
  callUpdateKeys,
  coepModeOf,
  coepModeUrl,
  compareSebHash,
  detectSebUserAgent,
  nonceOf,
  normalizeKeyInput,
  randomNonceHex,
  readSebJsApi,
  sebKeyHash,
  sebProbeCoepOverride,
  stripFragment,
  withNonce,
} from '../sebProbeCore.js';

const URL_ = 'https://exam.example.com/seb-probe.html?nonce=abc';
const KEY = '0f'.repeat(32);
// node -e "require('crypto').createHash('sha256').update(URL_ + KEY).digest('hex')" で一度だけ求めた値
const EXPECTED_HASH = '56bc53da7ea8703d17ef5db1149d4b6948b31980802175d36bb70a2d28310b13';

const SEB_MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15 SEB/3.7.2';
const CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

describe('sebKeyHash', () => {
  it('is the lowercase hex SHA-256 of the URL concatenated with the key', async () => {
    expect(await sebKeyHash(URL_, KEY)).toBe(EXPECTED_HASH);
  });

  it('ignores the URL fragment, as SEB does', async () => {
    expect(await sebKeyHash(`${URL_}#section-4`, KEY)).toBe(EXPECTED_HASH);
  });
});

describe('stripFragment', () => {
  it('removes everything from the first # and leaves fragment-less URLs untouched', () => {
    expect(stripFragment('https://a.test/p?q=1#x#y')).toBe('https://a.test/p?q=1');
    expect(stripFragment('https://a.test/p?q=1')).toBe('https://a.test/p?q=1');
  });
});

describe('detectSebUserAgent', () => {
  it('finds the SEB token and its version in a macOS SEB user agent', () => {
    expect(detectSebUserAgent(SEB_MAC_UA)).toEqual({ isSeb: true, version: '3.7.2' });
  });

  it('reports a plain Chrome user agent as not SEB', () => {
    expect(detectSebUserAgent(CHROME_UA)).toEqual({ isSeb: false, version: null });
  });
});

describe('compareSebHash', () => {
  it('matches when the value SEB sent equals the locally computed hash, regardless of case', async () => {
    const result = await compareSebHash(`${URL_}#frag`, KEY, EXPECTED_HASH.toUpperCase());
    expect(result).toEqual({
      status: 'match',
      url: URL_,
      expected: EXPECTED_HASH,
      actual: EXPECTED_HASH.toUpperCase(),
    });
  });

  it('reports a mismatch when the value SEB sent differs', async () => {
    expect((await compareSebHash(URL_, KEY, 'f'.repeat(64))).status).toBe('mismatch');
  });

  it('reports no-value when either the key or the SEB value is missing', async () => {
    expect(await compareSebHash(URL_, '', EXPECTED_HASH)).toMatchObject({ status: 'no-value', expected: null });
    expect(await compareSebHash(URL_, KEY, null)).toMatchObject({ status: 'no-value', expected: EXPECTED_HASH });
    expect(await compareSebHash(URL_, KEY, '')).toMatchObject({ status: 'no-value', actual: null });
  });
});

describe('normalizeKeyInput', () => {
  it('trims surrounding whitespace and lowercases the pasted key', () => {
    expect(normalizeKeyInput('  ABcd01\n')).toBe('abcd01');
  });
});

describe('readSebJsApi', () => {
  it('reads version, keys and updateKeys from a SafeExamBrowser object', () => {
    const seb = {
      version: 'SEB_macOS_3.7.2',
      security: { configKey: 'c1', browserExamKey: 'b1', appVersion: '3.7.2', updateKeys: () => {} },
    };
    expect(readSebJsApi(seb)).toEqual({
      present: true,
      version: 'SEB_macOS_3.7.2',
      configKey: 'c1',
      browserExamKey: 'b1',
      appVersion: '3.7.2',
      hasUpdateKeys: true,
    });
  });

  it('reports absence for undefined and fills malformed fields with null', () => {
    expect(readSebJsApi(undefined)).toMatchObject({ present: false, configKey: null, hasUpdateKeys: false });
    expect(readSebJsApi({ version: 3, security: 'x' })).toEqual({
      present: true,
      version: null,
      configKey: null,
      browserExamKey: null,
      appVersion: null,
      hasUpdateKeys: false,
    });
  });
});

describe('callUpdateKeys', () => {
  const never = (): void => {};

  it('resolves updated once SEB calls the callback', async () => {
    const seb = { security: { updateKeys: (cb: () => void) => cb() } };
    expect(await callUpdateKeys(seb, 2000, never)).toBe('updated');
  });

  it('resolves timeout when SEB never calls back', async () => {
    const seb = { security: { updateKeys: () => {} } };
    expect(await callUpdateKeys(seb, 2000, (fn) => fn())).toBe('timeout');
  });

  it('resolves unavailable without updateKeys and error when it throws', async () => {
    expect(await callUpdateKeys(undefined, 2000, never)).toBe('unavailable');
    const throwing = {
      security: {
        updateKeys: () => {
          throw new Error('boom');
        },
      },
    };
    expect(await callUpdateKeys(throwing, 2000, never)).toBe('error');
  });
});

describe('nonce helpers', () => {
  it('replaces an existing nonce, keeps other query and fragment, and reads it back', () => {
    const next = withNonce('http://localhost:5173/seb-probe.html?a=1&nonce=old#x', 'new');
    expect(next).toBe('http://localhost:5173/seb-probe.html?a=1&nonce=new#x');
    expect(nonceOf(next)).toBe('new');
    expect(nonceOf('http://localhost:5173/seb-probe.html')).toBeNull();
  });

  it('formats the injected random bytes as hex', () => {
    expect(randomNonceHex(3, (bytes) => bytes.fill(0xa))).toBe('0a0a0a');
  });
});

describe('COEP mode helpers', () => {
  it('reads require-corp only from an exact coep=require-corp query and defaults to credentialless', () => {
    expect(coepModeOf('?coep=require-corp')).toBe('require-corp');
    expect(coepModeOf('nonce=1&coep=require-corp')).toBe('require-corp');
    expect(coepModeOf('')).toBe('credentialless');
    expect(coepModeOf('?coep=REQUIRE-CORP')).toBe('credentialless');
    expect(coepModeOf('?coep=unsafe-none')).toBe('credentialless');
  });

  it('overrides the dev server COEP only for the probe page requested with coep=require-corp', () => {
    expect(sebProbeCoepOverride('/seb-probe.html?coep=require-corp')).toBe('require-corp');
    expect(sebProbeCoepOverride('/seb-probe.html?nonce=ab&coep=require-corp')).toBe('require-corp');
    expect(sebProbeCoepOverride('/seb-probe.html')).toBeNull();
    expect(sebProbeCoepOverride('/seb-probe.html?coep=credentialless')).toBeNull();
    expect(sebProbeCoepOverride('/?coep=require-corp')).toBeNull();
    expect(sebProbeCoepOverride('/index.html?coep=require-corp')).toBeNull();
    expect(sebProbeCoepOverride('/src/dev/sebProbe.ts?coep=require-corp')).toBeNull();
    expect(sebProbeCoepOverride('/seb-probe.html/x?coep=require-corp')).toBeNull();
    expect(sebProbeCoepOverride(undefined)).toBeNull();
  });

  it('builds the URL to reopen the page in the other mode, dropping the nonce and fragment', () => {
    expect(coepModeUrl('http://localhost:5173/seb-probe.html?nonce=ab#x', 'require-corp')).toBe(
      'http://localhost:5173/seb-probe.html?coep=require-corp'
    );
    expect(coepModeUrl('http://localhost:5173/seb-probe.html?coep=require-corp&nonce=ab&a=1', 'credentialless')).toBe(
      'http://localhost:5173/seb-probe.html?a=1'
    );
  });
});

describe('buildProbeReport', () => {
  it('wraps the sections with the probe kind, issue, timestamp and location', () => {
    const sections = { environment: { isSeb: false }, features: { webAssembly: 'object' } };
    expect(
      buildProbeReport(sections, 'http://localhost:5173/seb-probe.html', new Date('2026-12-15T00:00:00Z'))
    ).toEqual({
      kind: 'typedcode-seb-probe',
      issue: 1043,
      generatedAt: '2026-12-15T00:00:00.000Z',
      location: 'http://localhost:5173/seb-probe.html',
      sections,
    });
  });
});
