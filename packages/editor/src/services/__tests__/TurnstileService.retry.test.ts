/**
 * TurnstileService のリトライと失敗の分類のテスト (#931)。
 *
 * Turnstile の結果は Event #0 (humanAttestation) と export 前の attestation になる (不変条件 1 / 6)。
 * 失敗の理由 (`challenge_failed` = bot 判定 / `network_error` = 通信) は、export を止めるか・
 * 失敗の attestation を記録して進めるかの分かれ目なので、HTTP の状態と通信の失敗を正しく分類し、
 * 通信の失敗だけをリトライすることを確かめる。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RetryStatusCallback } from '../TurnstileService.js';

type RetryStatus = Parameters<RetryStatusCallback>[0];

type TurnstileModule = typeof import('../TurnstileService.js');

/** env を読むのはモジュール評価時なので、stubEnv してから毎回読み直す。 */
async function loadService(env: { siteKey?: string; apiUrl?: string } = {}): Promise<TurnstileModule> {
  vi.resetModules();
  vi.stubEnv('VITE_TURNSTILE_SITE_KEY', env.siteKey ?? 'test-site-key');
  vi.stubEnv('VITE_API_URL', env.apiUrl ?? 'http://api.test');
  return import('../TurnstileService.js');
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** 順に返す応答。Error を置くと fetch がその Error で reject する */
function stubFetch(...responses: Array<Response | Error>) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
    const next = responses.shift();
    if (!next) throw new Error('unexpected fetch');
    if (next instanceof Error) throw next;
    return next;
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** スクリプトの読込: `load` なら次の microtask で onload、`error` なら onerror */
function stubDocument(script: 'load' | 'error'): void {
  vi.stubGlobal('document', {
    createElement: () => ({ remove: () => {} }),
    head: {
      appendChild: (el: { onload?: () => void; onerror?: () => void }) => {
        queueMicrotask(() => (script === 'load' ? el.onload?.() : el.onerror?.()));
      },
    },
    documentElement: { getAttribute: () => null },
    getElementById: () => null,
  });
}

/** Turnstile の widget: `token` なら描画と同時に token、`error` なら error-callback、`throw` なら render が投げる */
function stubTurnstile(challenge: 'token' | 'error' | 'throw') {
  const render = vi.fn(
    (_container: unknown, options: { callback?: (token: string) => void; 'error-callback'?: () => void }) => {
      if (challenge === 'throw') throw new Error('render failed');
      if (challenge === 'token') options.callback?.('turnstile-token');
      else options['error-callback']?.();
      return 'widget-1';
    }
  );
  vi.stubGlobal('window', { turnstile: { render, remove: () => {} } });
  return render;
}

const widgetOptions = () => ({
  widgetContainer: { innerHTML: '' } as unknown as HTMLElement,
  parentContainer: { classList: { add: () => {}, remove: () => {} } } as unknown as HTMLElement,
});

beforeEach(() => {
  vi.useFakeTimers();
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('verifyTurnstileToken', () => {
  it('returns the worker result after a single request when the token is accepted', async () => {
    const { verifyTurnstileToken, setRetryStatusCallback } = await loadService();
    const fetchMock = stubFetch(json(200, { success: true, score: 1, action: 'export_proof' }));
    const statuses: RetryStatus[] = [];
    setRetryStatusCallback((s) => statuses.push(s));

    await expect(verifyTurnstileToken('tok')).resolves.toEqual({ success: true, score: 1, action: 'export_proof' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://api.test/api/verify-captcha');
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({ token: 'tok' });
    expect(statuses).toEqual([{ attempt: 1, maxRetries: 3, nextDelayMs: 0, isRetrying: false }]);
  });

  it.each([403, 429])('classifies HTTP %i as challenge_failed (bot detection) without retrying', async (status) => {
    const { verifyTurnstileToken } = await loadService();
    const fetchMock = stubFetch(new Response('blocked', { status }));

    await expect(verifyTurnstileToken('tok')).resolves.toEqual({
      success: false,
      error: `HTTP ${status}`,
      failureReason: 'challenge_failed',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('classifies another 4xx as network_error without retrying', async () => {
    const { verifyTurnstileToken } = await loadService();
    const fetchMock = stubFetch(new Response('bad', { status: 400 }));

    await expect(verifyTurnstileToken('tok')).resolves.toMatchObject({
      success: false,
      failureReason: 'network_error',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries a 5xx with a 1s backoff and returns the later success', async () => {
    const { verifyTurnstileToken, setRetryStatusCallback } = await loadService();
    const fetchMock = stubFetch(new Response('down', { status: 503 }), json(200, { success: true }));
    const statuses: RetryStatus[] = [];
    setRetryStatusCallback((s) => statuses.push(s));

    const pending = verifyTurnstileToken('tok');
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);

    await expect(pending).resolves.toEqual({ success: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(statuses[0]).toEqual({ attempt: 1, maxRetries: 3, nextDelayMs: 1000, isRetrying: true });
  });

  it('gives up after three 5xx responses with exponential backoff and reports the last status', async () => {
    const { verifyTurnstileToken, setRetryStatusCallback } = await loadService();
    const fetchMock = stubFetch(
      new Response('', { status: 502 }),
      new Response('', { status: 503 }),
      new Response('', { status: 500 })
    );
    const statuses: RetryStatus[] = [];
    setRetryStatusCallback((s) => statuses.push(s));

    const pending = verifyTurnstileToken('tok');
    await vi.advanceTimersByTimeAsync(3000);

    await expect(pending).resolves.toEqual({ success: false, error: 'HTTP 500', failureReason: 'network_error' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(statuses.map((s) => s.nextDelayMs)).toEqual([1000, 2000, 0]);
    expect(statuses.at(-1)).toMatchObject({ attempt: 3, isRetrying: false });
  });

  it('retries a request that fails to connect and reports the connection error', async () => {
    const { verifyTurnstileToken } = await loadService();
    const fetchMock = stubFetch(new TypeError('offline'), new TypeError('offline'), new TypeError('still offline'));

    const pending = verifyTurnstileToken('tok');
    await vi.advanceTimersByTimeAsync(3000);

    await expect(pending).resolves.toEqual({ success: false, error: 'still offline', failureReason: 'network_error' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not call the network when the API URL is not configured', async () => {
    const { verifyTurnstileToken } = await loadService({ apiUrl: '' });
    const fetchMock = stubFetch();

    await expect(verifyTurnstileToken('tok')).resolves.toMatchObject({
      success: false,
      error: 'API not configured',
      failureReason: 'network_error',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('performTurnstileVerification', () => {
  it('allows the action without any network call when Turnstile is not configured', async () => {
    const { performTurnstileVerification, setPhaseCallback } = await loadService({ siteKey: '' });
    const fetchMock = stubFetch();
    const phases: string[] = [];
    setPhaseCallback((phase, status) => phases.push(`${phase}:${status}`));

    await expect(performTurnstileVerification('create_tab')).resolves.toEqual({
      success: true,
      score: 1.0,
      action: 'create_tab',
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(phases).toEqual(['prepare:done', 'challenge:done', 'verify:done']);
  });

  it('verifies the widget token via /api/verify-captcha and walks every phase to done', async () => {
    const { performTurnstileVerification, setPhaseCallback } = await loadService();
    stubDocument('load');
    stubTurnstile('token');
    const fetchMock = stubFetch(json(200, { success: true, score: 1, action: 'export_proof' }));
    const phases: string[] = [];
    setPhaseCallback((phase, status) => phases.push(`${phase}:${status}`));

    const pending = performTurnstileVerification('export_proof', widgetOptions());
    await vi.advanceTimersByTimeAsync(1500);

    await expect(pending).resolves.toMatchObject({ success: true });
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({ token: 'turnstile-token' });
    expect(phases).toEqual([
      'prepare:active',
      'prepare:done',
      'challenge:active',
      'challenge:done',
      'verify:active',
      'verify:done',
    ]);
  });

  it('fails in the prepare phase after three script load failures without rendering a widget', async () => {
    const { performTurnstileVerification, setPhaseCallback } = await loadService();
    stubDocument('error');
    const render = stubTurnstile('token');
    const fetchMock = stubFetch();
    const phases: string[] = [];
    setPhaseCallback((phase, status) => phases.push(`${phase}:${status}`));

    const pending = performTurnstileVerification('create_tab', widgetOptions());
    await vi.advanceTimersByTimeAsync(3000);

    await expect(pending).resolves.toEqual({
      success: false,
      error: 'Failed to load Turnstile script',
      failureReason: 'network_error',
    });
    expect(render).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(phases.at(-1)).toBe('prepare:error');
  });

  it('retries a widget network error three times, then fails the challenge phase as network_error', async () => {
    const { performTurnstileVerification, setPhaseCallback } = await loadService();
    stubDocument('load');
    const render = stubTurnstile('error');
    const fetchMock = stubFetch();
    const phases: string[] = [];
    setPhaseCallback((phase, status) => phases.push(`${phase}:${status}`));

    const pending = performTurnstileVerification('create_tab', widgetOptions());
    await vi.advanceTimersByTimeAsync(3000);

    await expect(pending).resolves.toEqual({
      success: false,
      error: 'Failed to acquire Turnstile token',
      failureReason: 'network_error',
    });
    expect(render).toHaveBeenCalledTimes(3);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(phases.at(-1)).toBe('challenge:error');
  });

  it('reports token_acquisition_failed when the widget cannot be rendered', async () => {
    const { performTurnstileVerification } = await loadService();
    stubDocument('load');
    stubTurnstile('throw');
    stubFetch();

    const pending = performTurnstileVerification('create_tab', widgetOptions());
    await vi.advanceTimersByTimeAsync(3000);

    await expect(pending).resolves.toMatchObject({ success: false, failureReason: 'token_acquisition_failed' });
  });

  it('returns the signed session token from /api/session/start and sends proofSpec only for typing-proof@1', async () => {
    const { performTurnstileVerification } = await loadService();
    stubDocument('load');
    stubTurnstile('token');
    const token = { payload: { action: 'create_tab' } };
    const fetchMock = stubFetch(json(200, { success: true, token }), json(200, { success: true, token }));

    const v1 = performTurnstileVerification('create_tab', {
      ...widgetOptions(),
      sessionStart: { sessionId: 's-1', fingerprintHash: 'f'.repeat(64), proofSpec: 'typing-proof@1' },
    });
    await vi.advanceTimersByTimeAsync(1500);
    await expect(v1).resolves.toEqual({ success: true, score: 1.0, action: 'create_tab', sessionToken: token });

    const legacy = performTurnstileVerification('create_tab', {
      ...widgetOptions(),
      sessionStart: { sessionId: 's-2', fingerprintHash: 'e'.repeat(64), proofSpec: 'legacy' },
    });
    await vi.advanceTimersByTimeAsync(1500);
    await legacy;

    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://api.test/api/session/start');
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      turnstileToken: 'turnstile-token',
      sessionId: 's-1',
      fingerprintHash: 'f'.repeat(64),
      proofSpec: 'typing-proof@1',
    });
    expect(JSON.parse(fetchMock.mock.calls[1]?.[1]?.body as string)).toEqual({
      turnstileToken: 'turnstile-token',
      sessionId: 's-2',
      fingerprintHash: 'e'.repeat(64),
    });
  });

  it.each([
    [403, 'challenge_failed'],
    [500, 'network_error'],
  ] as const)(
    'maps a session/start HTTP %i to %s in a single request and marks verify as error',
    async (status, reason) => {
      const { performTurnstileVerification, setPhaseCallback } = await loadService();
      stubDocument('load');
      stubTurnstile('token');
      const fetchMock = stubFetch(new Response('', { status }));
      const phases: string[] = [];
      setPhaseCallback((phase, s) => phases.push(`${phase}:${s}`));

      const pending = performTurnstileVerification('create_tab', {
        ...widgetOptions(),
        sessionStart: { sessionId: 's-1', fingerprintHash: 'f'.repeat(64) },
      });
      await vi.advanceTimersByTimeAsync(1500);

      await expect(pending).resolves.toEqual({ success: false, error: `HTTP ${status}`, failureReason: reason });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(phases.at(-1)).toBe('verify:error');
    }
  );

  it('fails as network_error when session/start answers without a token', async () => {
    const { performTurnstileVerification } = await loadService();
    stubDocument('load');
    stubTurnstile('token');
    stubFetch(json(200, { success: true }));

    const pending = performTurnstileVerification('create_tab', {
      ...widgetOptions(),
      sessionStart: { sessionId: 's-1', fingerprintHash: 'f'.repeat(64) },
    });
    await vi.advanceTimersByTimeAsync(1500);

    await expect(pending).resolves.toEqual({
      success: false,
      error: 'session/start did not return a token',
      failureReason: 'network_error',
    });
  });
});
