/**
 * SEB の記録の手順 (#1052)。
 *
 * SEB は、URL が変わってから `latencyMs` 後に、その URL の鍵のハッシュへ差し替わる偽物にする (実機と同じく、終わりは
 * 知らされない)。時刻は `wait` と API の往復 (`ROUND_TRIP_MS`) でだけ進む。API の偽物は、届いたハッシュが届いた URL のものかを毎回確かめる。
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEB_KEY_CHANGE_TIMEOUT_MS } from '../../config/timeouts.js';
import type { SebApiResult, SebAttestRequest, SebAttestation } from '../SebAttestationClient.js';
import { SebAttestationRecorder, type SebAttestationTarget } from '../SebAttestationRecorder.js';
import type { SessionTokenV2 } from '../sessionToken.js';

/** SEB の計算し直し (`latencyMs`) より短くする。往復の間に、前の URL の値が遅れて届く場面を作るため */
const ROUND_TRIP_MS = 70;
const PAGE_URL = 'https://editor.test/seb/w/exam/e1?lang=ja#top';
const token = (name: string) => ({ signature: name, payload: { sessionId: 's1' } }) as unknown as SessionTokenV2;
/** SEB が、fragment を除いた URL から計算する値の代わり */
const hashOf = (key: 'config' | 'browser', url: string) =>
  createHash('sha256')
    .update(`${url.split('#')[0]}${key}`)
    .digest('hex');

class Harness {
  url = PAGE_URL;
  latencyMs = 120;
  now = 0;
  configKey: string | null = hashOf('config', PAGE_URL);
  browserExamKey: string | null = hashOf('browser', PAGE_URL);
  browserExamKeyFor: (url: string) => string | null = (url) => hashOf('browser', url);
  recording = true;
  readonly tabs = new Map<string, SebAttestationTarget>();
  readonly recorded: Array<[tabId: string, attestation: SebAttestation]> = [];
  readonly nonceRequests: Array<[signature: string, chainHash: string]> = [];
  readonly attestRequests: SebAttestRequest[] = [];
  readonly history: string[] = [];
  readonly expiredTokens: SessionTokenV2[] = [];
  /** 待っている試し直し (`SigningTokenRetry` の時計) */
  retryTimer: (() => void) | null = null;
  /** `wait` の中で 1 回だけ起こす割り込み */
  duringWait: (() => void) | null = null;
  duringNonce: (() => void) | null = null;
  duringAttest: (() => void) | null = null;
  nonceAnswer: SebApiResult<string> | null = null;
  attestAnswer: SebApiResult<SebAttestation> | null = null;
  private updates: Array<{ at: number; url: string }> = [];
  private issued = 0;

  /** ページの URL を変える。SEB の値は `latencyMs` 後に変わる */
  moveTo(url: string): void {
    this.url = url;
    this.history.push(url);
    this.updates.push({ at: this.now + this.latencyMs, url });
  }

  private advance(ms: number): void {
    this.now += ms;
    for (const update of this.updates.filter(({ at }) => at <= this.now)) {
      this.configKey = hashOf('config', update.url);
      this.browserExamKey = this.browserExamKeyFor(update.url);
    }
    this.updates = this.updates.filter(({ at }) => at > this.now);
  }

  private take(name: 'duringWait' | 'duringNonce' | 'duringAttest'): void {
    const action = this[name];
    this[name] = null;
    action?.();
  }

  create(staleConfigKey: string | null = null): SebAttestationRecorder {
    return new SebAttestationRecorder(
      {
        client: {
          requestNonce: async (sent, chainHash) => {
            this.nonceRequests.push([sent.signature, chainHash]);
            this.advance(ROUND_TRIP_MS);
            this.take('duringNonce');
            return this.nonceAnswer ?? { ok: true, value: `nonce-${++this.issued}` };
          },
          requestAttestation: async (_sent, chainHash, request) => {
            this.attestRequests.push(request);
            this.advance(ROUND_TRIP_MS);
            this.take('duringAttest');
            return this.attestAnswer ?? { ok: true, value: { payload: { ...request, chainHash } } as SebAttestation };
          },
        },
        page: {
          href: () => this.url,
          push: (url) => this.moveTo(url),
          replace: (url) => this.moveTo(url),
        },
        seb: {
          readKeys: () => ({ configKey: this.configKey, browserExamKey: this.browserExamKey }),
          requestKeyUpdate: () => {},
        },
        target: (tabId) => this.tabs.get(tabId) ?? null,
        isRecording: () => this.recording,
        onTokenExpired: (expired) => this.expiredTokens.push(expired),
        record: (tabId, attestation) => this.recorded.push([tabId, attestation]),
        wait: async (ms) => {
          this.advance(ms);
          this.take('duringWait');
        },
        retry: {
          random: () => 0,
          isOnline: () => true,
          setTimer: (callback) => {
            this.retryTimer = callback;
            return 1 as unknown as ReturnType<typeof setTimeout>;
          },
          clearTimer: () => {
            this.retryTimer = null;
          },
        },
      },
      staleConfigKey
    );
  }

  /** 進行中の手順が、記録し終わるか試し直しを待つところまで進める */
  async settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  async fireRetry(): Promise<void> {
    const timer = this.retryTimer;
    if (!timer) throw new Error('No retry is scheduled');
    this.retryTimer = null;
    timer();
    await this.settle();
  }

  /** 送った値がどれも、送った URL (= nonce の入った URL) で SEB が計算したものか */
  expectOnlyMatchingReadings(): void {
    for (const { url, nonce, configKeyHash } of this.attestRequests) {
      expect(url).toContain(`sebNonce=${nonce}`);
      expect(configKeyHash).toBe(hashOf('config', url));
    }
  }
}

const closeTabs = (harness: Harness): void => harness.tabs.clear();
const stopRecording = (harness: Harness): void => {
  harness.recording = false;
};

describe('SebAttestationRecorder', () => {
  let h: Harness;

  beforeEach(() => {
    h = new Harness();
    h.tabs.set('tab-1', { token: token('t1'), chainHash: 'hash-1' });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('records the values SEB computed for the URL carrying the nonce, and takes the nonce out of the URL', async () => {
    h.create().start(['tab-1']);
    await h.settle();

    const url = 'https://editor.test/seb/w/exam/e1?lang=ja&sebNonce=nonce-1';
    const reading = {
      nonce: 'nonce-1',
      url,
      configKeyHash: hashOf('config', url),
      browserExamKeyHash: hashOf('browser', url),
    };
    expect(h.recorded).toEqual([['tab-1', { payload: { ...reading, chainHash: 'hash-1' } }]]);
    expect(h.history).toEqual([`${url}#top`, PAGE_URL]);
    expect(h.retryTimer).toBeNull();
  });

  it('records every tab once, one at a time, never sending a value computed for another URL', async () => {
    h.tabs.set('tab-2', { token: token('t2'), chainHash: 'hash-2' });
    h.create().start(['tab-1', 'tab-2']);
    await h.settle();

    expect(h.recorded.map(([tabId]) => tabId)).toEqual(['tab-1', 'tab-2']);
    expect(h.nonceRequests).toEqual([
      ['t1', 'hash-1'],
      ['t2', 'hash-2'],
    ]);
    h.expectOnlyMatchingReadings();
  });

  it('waits for the values of the cleaned URL when a stale nonce was removed at startup', async () => {
    // 起動時に外した直後: SEB の値はまだ古い nonce の URL のもので、少し後に外した URL の値になる
    const stale = hashOf('config', 'https://editor.test/seb/w/exam/e1?lang=ja&sebNonce=old');
    h.configKey = stale;
    const recorder = h.create(stale);
    h.moveTo(PAGE_URL);
    recorder.start(['tab-1']);
    await h.settle();

    expect(h.recorded).toHaveLength(1);
    h.expectOnlyMatchingReadings();
  });

  it('sends nothing and tries again later when the value does not change within the limit', async () => {
    h.latencyMs = SEB_KEY_CHANGE_TIMEOUT_MS + 1_000;
    h.create().start(['tab-1']);
    await h.settle();

    expect(h.attestRequests).toEqual([]);
    expect(h.recorded).toEqual([]);
    expect(h.url).toBe(PAGE_URL);
    expect(h.retryTimer).not.toBeNull();
  });

  it.each([
    ['gives none', () => null],
    ['gives something else than a hash', () => 'none'],
    ['still gives the one of the previous URL', () => hashOf('browser', PAGE_URL)],
  ])('sends no browser exam key hash when SEB %s', async (_label, browserExamKeyFor) => {
    h.browserExamKeyFor = browserExamKeyFor;
    h.create().start(['tab-1']);
    await h.settle();

    expect(h.recorded[0]?.[1].payload.browserExamKeyHash).toBeNull();
  });

  it.each([
    ['the tab is closed while waiting for SEB', 'duringWait', closeTabs],
    ['recording stops while waiting for the nonce', 'duringNonce', stopRecording],
    ['recording stops while waiting for the signature', 'duringAttest', stopRecording],
  ] as const)('records nothing when %s, and still cleans the URL', async (_label, moment, act) => {
    h[moment] = () => act(h);
    h.create().start(['tab-1']);
    await h.settle();

    expect(h.recorded).toEqual([]);
    expect(h.url).toBe(PAGE_URL);
  });

  it('records nothing and never starts again after stop, which still cleans the URL', async () => {
    const recorder = h.create();
    h.duringAttest = () => recorder.stop();
    recorder.start(['tab-1']);
    await h.settle();
    recorder.resume();
    recorder.notifyOnline();
    await h.settle();

    expect(h.recorded).toEqual([]);
    expect(h.url).toBe(PAGE_URL);
    expect(h.retryTimer).toBeNull();
    expect(h.nonceRequests).toHaveLength(1);
  });

  it('waits without a request for a tab whose token has not arrived, and starts when it does', async () => {
    h.tabs.set('tab-1', { token: null, chainHash: 'hash-1' });
    const recorder = h.create();
    recorder.start(['tab-1']);
    await h.settle();
    expect(h.nonceRequests).toEqual([]);
    expect(h.retryTimer).toBeNull();

    h.tabs.set('tab-1', { token: token('late'), chainHash: 'hash-9' });
    recorder.resume();
    await h.settle();

    expect(h.nonceRequests).toEqual([['late', 'hash-9']]);
    expect(h.recorded).toHaveLength(1);
  });

  it('retries with a new nonce after a failure that can recover', async () => {
    h.nonceAnswer = { ok: false, failure: 'retry', reason: 'no response' };
    h.create().start(['tab-1']);
    await h.settle();
    expect(h.recorded).toEqual([]);

    h.nonceAnswer = null;
    h.attestAnswer = { ok: false, failure: 'retry', reason: 'HTTP 503' };
    await h.fireRetry();
    expect(h.url).toBe(PAGE_URL);

    h.attestAnswer = null;
    await h.fireRetry();

    expect(h.recorded.map(([, { payload }]) => payload.nonce)).toEqual(['nonce-2']);
    h.expectOnlyMatchingReadings();
  });

  it('retries only the tab that failed', async () => {
    h.tabs.set('tab-2', { token: token('t2'), chainHash: 'hash-2' });
    h.nonceAnswer = { ok: false, failure: 'retry', reason: 'no response' };
    h.duringNonce = () => {
      h.duringNonce = () => {
        h.nonceAnswer = null;
      };
    };
    h.create().start(['tab-1', 'tab-2']);
    await h.settle();
    expect(h.recorded.map(([tabId]) => tabId)).toEqual(['tab-2']);

    await h.fireRetry();

    expect(h.recorded.map(([tabId]) => tabId)).toEqual(['tab-2', 'tab-1']);
    expect(h.retryTimer).toBeNull();
  });

  it('does not ask again in this startup after a failure that a retry cannot fix', async () => {
    h.nonceAnswer = { ok: false, failure: 'give-up', reason: 'HTTP 404' };
    const recorder = h.create();
    recorder.start(['tab-1']);
    await h.settle();
    recorder.resume();
    recorder.notifyOnline();
    await h.settle();

    expect(h.nonceRequests).toHaveLength(1);
    expect(h.retryTimer).toBeNull();
  });

  it('reports an expired token and waits for the new one', async () => {
    h.nonceAnswer = { ok: false, failure: 'token-expired', reason: 'HTTP 401 TOKEN_EXPIRED' };
    h.duringNonce = () => h.tabs.set('tab-1', { token: null, chainHash: 'hash-1' });
    const recorder = h.create();
    recorder.start(['tab-1']);
    await h.settle();
    expect(h.expiredTokens.map(({ signature }) => signature)).toEqual(['t1']);
    expect(h.retryTimer).toBeNull();

    h.nonceAnswer = null;
    h.tabs.set('tab-1', { token: token('t2'), chainHash: 'hash-1' });
    recorder.resume();
    await h.settle();

    expect(h.recorded).toHaveLength(1);
  });

  it('writes neither the nonce nor the token to the console', async () => {
    h.attestAnswer = { ok: false, failure: 'retry', reason: 'attest: HTTP 503' };
    h.create().start(['tab-1']);
    await h.settle();

    const logged = JSON.stringify(vi.mocked(console.warn).mock.calls);
    expect(logged).toContain('HTTP 503');
    expect(logged).not.toMatch(/nonce-1|t1"/);
  });
});
