/** SEB の調査ページの純関数 (#1043 / #1046)。 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { FONT_AWESOME_ORIGIN } from '../../config/deliveryHeaders.js';
import {
  applyTurnstileEvent,
  buildProbeReport,
  callUpdateKeys,
  classifyTurnstileSiteKey,
  FONT_AWESOME_CSS_PATH,
  initialTurnstileProbe,
  partsSectionStatus,
  runTimedPart,
  turnstileSectionStatus,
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
  type PartResult,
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

describe('FONT_AWESOME_CSS_PATH', () => {
  it('is the Font Awesome stylesheet that the editor index.html loads', () => {
    const html = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');
    expect(html).toContain(`href="${FONT_AWESOME_ORIGIN}${FONT_AWESOME_CSS_PATH}"`);
  });
});

describe('runTimedPart', () => {
  /** 呼ぶたびに times の値を順に返す時計 */
  const clock =
    (...times: number[]) =>
    () =>
      times.shift() ?? Number.NaN;

  it('reports the check result with its HTTP status, detail and rounded duration', async () => {
    const result = await runTimedPart(async () => ({ ok: true, httpStatus: 200, detail: 'd' }), clock(10, 52.6));
    expect(result).toEqual({ status: 'ok', httpStatus: 200, detail: 'd', error: null, ms: 43 });
  });

  it('reports a check that resolves not ok as an error without an exception', async () => {
    expect(await runTimedPart(async () => ({ ok: false, httpStatus: 404 }), clock(0, 5))).toEqual({
      status: 'error',
      httpStatus: 404,
      detail: null,
      error: null,
      ms: 5,
    });
  });

  it('turns a thrown exception into an error result instead of rethrowing', async () => {
    const result = await runTimedPart(
      async () => {
        throw new TypeError('Load failed');
      },
      clock(0, 7)
    );
    expect(result).toEqual({ status: 'error', httpStatus: null, detail: null, error: 'TypeError: Load failed', ms: 7 });
  });
});

describe('partsSectionStatus', () => {
  const ok: PartResult = { status: 'ok', httpStatus: 200, detail: null, error: null, ms: 1 };
  const failed: PartResult = { ...ok, status: 'error' };

  it('is pending before any part is checked, ok when all pass and error when any part fails', () => {
    expect(partsSectionStatus({})).toBe('pending');
    expect(partsSectionStatus({ clang: ok, pypi: ok })).toBe('ok');
    expect(partsSectionStatus({ clang: ok, pypi: failed })).toBe('error');
  });
});

describe('classifyTurnstileSiteKey', () => {
  it('recognises each Cloudflare test site key by its fixed behaviour', () => {
    expect(classifyTurnstileSiteKey('1x00000000000000000000AA')).toEqual({
      siteKey: '1x00000000000000000000AA',
      kind: 'test-always-pass',
      isTestKey: true,
    });
    expect(classifyTurnstileSiteKey('1x00000000000000000000BB').kind).toBe('test-always-pass');
    expect(classifyTurnstileSiteKey('2x00000000000000000000AB').kind).toBe('test-always-block');
    expect(classifyTurnstileSiteKey('2x00000000000000000000BB').kind).toBe('test-always-block');
    expect(classifyTurnstileSiteKey('3x00000000000000000000FF').kind).toBe('test-force-interactive');
  });

  it('treats any other non-empty key as real, after trimming the input', () => {
    expect(classifyTurnstileSiteKey('  0x4AAAAAAABkMYinukE8nzYS \n')).toEqual({
      siteKey: '0x4AAAAAAABkMYinukE8nzYS',
      kind: 'real',
      isTestKey: false,
    });
    // テストキーと 1 文字違えば本物扱い (前方一致で判定しない)
    expect(classifyTurnstileSiteKey('1x00000000000000000000AB').isTestKey).toBe(false);
  });

  it('reports an empty or blank input as empty, not as a test key', () => {
    expect(classifyTurnstileSiteKey('   ')).toEqual({ siteKey: '', kind: 'empty', isTestKey: false });
  });
});

describe('Turnstile probe state', () => {
  const TEST_KEY = '1x00000000000000000000AA';

  it('becomes ok once a token is issued and records the time from render to token', () => {
    let state = initialTurnstileProbe(TEST_KEY);
    expect(turnstileSectionStatus(state)).toBe('running');
    state = applyTurnstileEvent(state, { type: 'script-loaded' });
    state = applyTurnstileEvent(state, { type: 'rendered' });
    expect(turnstileSectionStatus(state)).toBe('running');
    state = applyTurnstileEvent(state, { type: 'token', elapsedMs: 812.4 });
    expect(state).toMatchObject({ script: 'loaded', rendered: true, tokenIssued: true, msToToken: 812 });
    expect(turnstileSectionStatus(state)).toBe('ok');
    // token の後の期限切れは ok のまま (表に出すだけ)
    state = applyTurnstileEvent(state, { type: 'expired' });
    expect(state.expired).toBe(true);
    expect(turnstileSectionStatus(state)).toBe('ok');
  });

  it('keeps the site key classification in the state sent with the report', () => {
    expect(initialTurnstileProbe(` ${TEST_KEY} `)).toMatchObject({
      siteKey: TEST_KEY,
      kind: 'test-always-pass',
      isTestKey: true,
    });
  });

  it('becomes error on a script failure, a render failure, an error code or a challenge timeout', () => {
    const base = applyTurnstileEvent(initialTurnstileProbe(TEST_KEY), { type: 'script-loaded' });
    const failures = [
      applyTurnstileEvent(initialTurnstileProbe(TEST_KEY), { type: 'script-error', error: 'load error' }),
      applyTurnstileEvent(base, { type: 'render-error', error: 'boom' }),
      applyTurnstileEvent(base, { type: 'error', code: '600010' }),
      applyTurnstileEvent(base, { type: 'timeout' }),
    ];
    expect(failures.map(turnstileSectionStatus)).toEqual(['error', 'error', 'error', 'error']);
    expect(failures[0]).toMatchObject({ script: 'error', scriptError: 'load error' });
    expect(failures[2]?.errorCode).toBe('600010');
  });

  it('is skipped when no site key is given', () => {
    expect(turnstileSectionStatus(initialTurnstileProbe(''))).toBe('skipped');
  });
});
