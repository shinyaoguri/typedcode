/**
 * SEB の調査用 echo `/api/dev/seb-probe` (#1043)。
 *
 * development でだけ要求 URL と許可リストのヘッダを返し、結果の POST をログに出す。それ以外の環境では
 * 未知の経路と同じ 404 にする。
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import worker from '../index.js';
import { MAX_JSON_BODY_BYTES } from '../body.js';

type TestEnv = Parameters<typeof worker.fetch>[1];

const PROBE_URL = 'https://workers.test/api/dev/seb-probe?nonce=abc';
const DEV_ORIGIN = 'http://localhost:5173';

function envFor(environment: string | undefined): TestEnv {
  return { TURNSTILE_SECRET_KEY: 'secret', ENVIRONMENT: environment } as unknown as TestEnv;
}

const devEnv = envFor('development');

function probeGet(headers: Record<string, string> = {}): Request {
  return new Request(PROBE_URL, { headers });
}

function probePost(body: string, headers: Record<string, string> = {}): Request {
  return new Request(PROBE_URL, {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/json', Origin: DEV_ORIGIN, ...headers },
  });
}

afterEach(() => vi.restoreAllMocks());

describe('/api/dev/seb-probe in development', () => {
  it('echoes the request URL and the allowlisted headers, including the SEB hash headers', async () => {
    const res = await worker.fetch(
      probeGet({
        'X-SafeExamBrowser-ConfigKeyHash': 'c'.repeat(64),
        'X-SafeExamBrowser-RequestHash': 'r'.repeat(64),
        'User-Agent': 'Mozilla/5.0 SEB/3.7.2',
        Origin: DEV_ORIGIN,
        'Sec-Fetch-Mode': 'cors',
      }),
      devEnv
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({
      requestUrl: PROBE_URL,
      headers: {
        'x-safeexambrowser-configkeyhash': 'c'.repeat(64),
        'x-safeexambrowser-requesthash': 'r'.repeat(64),
        'user-agent': 'Mozilla/5.0 SEB/3.7.2',
        origin: DEV_ORIGIN,
        'sec-fetch-mode': 'cors',
      },
    });
  });

  it('logs the echo too, so a top-level navigation inside SEB leaves a record outside SEB', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await worker.fetch(
      probeGet({ 'X-SafeExamBrowser-ConfigKeyHash': 'c'.repeat(64), 'Sec-Fetch-Mode': 'navigate' }),
      devEnv
    );
    expect(log).toHaveBeenCalledWith(
      '[seb-probe] echo',
      JSON.stringify({
        requestUrl: PROBE_URL,
        headers: { 'x-safeexambrowser-configkeyhash': 'c'.repeat(64), 'sec-fetch-mode': 'navigate' },
      })
    );
  });

  it('never echoes Cookie or Authorization', async () => {
    const res = await worker.fetch(probeGet({ Cookie: 'session=secret', Authorization: 'Bearer secret' }), devEnv);
    const body = (await res.json()) as { headers: Record<string, string> };
    expect(body.headers).toEqual({});
    expect(JSON.stringify(body)).not.toContain('secret');
  });

  it('lets the localhost editor read the echo cross-origin', async () => {
    const res = await worker.fetch(probeGet({ Origin: DEV_ORIGIN }), devEnv);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(DEV_ORIGIN);
  });

  it('logs a posted report and answers ok', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await worker.fetch(probePost(JSON.stringify({ sections: { env: { isSeb: true } } })), devEnv);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(DEV_ORIGIN);
    expect(log).toHaveBeenCalledWith('[seb-probe] report', '{"sections":{"env":{"isSeb":true}}}');
  });

  it('rejects a report over the body limit with the shared 400 message, without logging it', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await worker.fetch(probePost(JSON.stringify({ pad: 'x'.repeat(MAX_JSON_BODY_BYTES) })), devEnv);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, message: `Request body exceeds ${MAX_JSON_BODY_BYTES} bytes` });
    expect(log).not.toHaveBeenCalled();
  });
});

describe('/api/dev/seb-probe outside development', () => {
  it.each([
    ['production', 'GET'],
    ['production', 'POST'],
    ['staging', 'GET'],
    ['staging', 'POST'],
    [undefined, 'GET'],
    [undefined, 'POST'],
  ])('answers ENVIRONMENT=%s %s with the same 404 as an unknown route', async (environment, method) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const env = envFor(environment);
    const init = method === 'POST' ? { method, body: '{"a":1}' } : { method };
    const res = await worker.fetch(new Request(PROBE_URL, init), env);
    const unknown = await worker.fetch(new Request('https://workers.test/api/dev/no-such-route', init), env);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe(await unknown.text());
    expect(res.headers.get('Content-Type')).toBe(unknown.headers.get('Content-Type'));
    expect(log).not.toHaveBeenCalled();
  });
});
