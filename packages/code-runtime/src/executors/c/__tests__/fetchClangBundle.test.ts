/**
 * clang の bundle の取得 (#1069)。本文はテストが塊ごとに流す ReadableStream で、`fetch` は差し替える。
 * 見るのは、本文の完了を待たずに受け取った量 (展開後) が進むこと、割合が総量の見込みに対して決まり 100% を超えないこと、
 * 進み具合を間引くこと、時間では打ち切らないこと、失敗の分類 (HTTP・通信断・途中切断) と途中のデータを返さないこと。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DownloadProgress } from '../../interfaces/ILanguageExecutor.js';
import { ClangFetchError } from '../errors.js';
import { fetchClangBundle, UNKNOWN_TOTAL_PROGRESS_STEP } from '../fetchClangBundle.js';

const BUNDLE_URL = 'https://assets.example/clang.br.bin';

/** テストが塊を流す本文 */
function controlledBody() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    response: new Response(stream),
    push: (bytes: number[] | Uint8Array) =>
      controller.enqueue(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)),
    close: () => controller.close(),
    fail: (error: Error) => controller.error(error),
  };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

function start(expectedBytes: number | null, response: Response | Promise<Response>) {
  const progress: DownloadProgress[] = [];
  const fetch = vi.fn(async () => response);
  let settled = false;
  const promise = fetchClangBundle(BUNDLE_URL, { expectedBytes, onProgress: (p) => progress.push(p), fetch });
  void promise.then(
    () => (settled = true),
    () => (settled = true)
  );
  return { progress, fetch, promise, isSettled: () => settled };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('fetchClangBundle (#1069)', () => {
  it('reports the bytes received so far before the body completes, against the uncompressed total', async () => {
    const body = controlledBody();
    const { progress, isSettled } = start(1000, body.response);
    await flush();
    expect(progress).toEqual([{ receivedBytes: 0, totalBytes: 1000 }]);

    body.push(new Uint8Array(100));
    await flush();
    body.push(new Uint8Array(400));
    await flush();

    expect(progress).toEqual([
      { receivedBytes: 0, totalBytes: 1000 },
      { receivedBytes: 100, totalBytes: 1000 },
      { receivedBytes: 500, totalBytes: 1000 },
    ]);
    expect(isSettled()).toBe(false);
  });

  it('passes progress only when the whole percentage changes, not for every chunk', async () => {
    const body = controlledBody();
    const { progress, promise } = start(1000, body.response);
    for (let i = 0; i < 100; i++) body.push([i]);
    body.close();
    await promise;

    // 0% の開始と 1%〜10% の 10 回 (塊は 100 個)
    expect(progress.map((p) => p.receivedBytes)).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  });

  it('drops the total once more bytes than expected arrive, instead of reporting more than 100%', async () => {
    const body = controlledBody();
    const { progress, promise } = start(100, body.response);
    body.push(new Uint8Array(80));
    await flush();
    body.push(new Uint8Array(40));
    body.close();
    const bytes = await promise;

    expect(progress).toEqual([
      { receivedBytes: 0, totalBytes: 100 },
      { receivedBytes: 80, totalBytes: 100 },
      { receivedBytes: 120, totalBytes: null },
    ]);
    expect(bytes.byteLength).toBe(120);
  });

  it('reports the bytes received every MiB when the total is unknown', async () => {
    const body = controlledBody();
    const { progress, promise } = start(null, body.response);
    const half = new Uint8Array(UNKNOWN_TOTAL_PROGRESS_STEP / 2);
    for (let i = 0; i < 5; i++) body.push(half);
    body.close();
    await promise;

    expect(progress).toEqual([
      { receivedBytes: 0, totalBytes: null },
      { receivedBytes: UNKNOWN_TOTAL_PROGRESS_STEP, totalBytes: null },
      { receivedBytes: UNKNOWN_TOTAL_PROGRESS_STEP * 2, totalBytes: null },
      { receivedBytes: UNKNOWN_TOTAL_PROGRESS_STEP * 2.5, totalBytes: null },
    ]);
  });

  it('returns exactly the bytes it received, in order, whether or not they fit the expected size', async () => {
    for (const expected of [8, 6, 4, null]) {
      const body = controlledBody();
      const { promise } = start(expected, body.response);
      body.push([1, 2]);
      body.push([3]);
      body.push([4, 5, 6]);
      body.close();
      expect(await promise).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6]));
    }
  });

  it('keeps waiting for a slow body without a time limit', async () => {
    vi.useFakeTimers();
    const body = controlledBody();
    const { promise, isSettled } = start(10, body.response);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    body.push([1]);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(isSettled()).toBe(false);

    body.close();
    expect(await promise).toEqual(new Uint8Array([1]));
  });

  it('reports a non-2xx response as an http failure with its status code', async () => {
    const { promise } = start(10, new Response('unavailable', { status: 503, statusText: 'Service Unavailable' }));
    const error = await promise.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ClangFetchError);
    expect((error as ClangFetchError).failure).toEqual({ kind: 'http', status: 503 });
  });

  it('reports a fetch that gets no response as a network failure', async () => {
    const { promise } = start(10, Promise.reject(new TypeError('Failed to fetch')));
    const error = await promise.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ClangFetchError);
    expect((error as ClangFetchError).failure).toEqual({ kind: 'network' });
  });

  it('reports a body that breaks off midway as an interrupted download and returns none of it', async () => {
    const body = controlledBody();
    const { promise } = start(10, body.response);
    body.push([1, 2, 3]);
    await flush();
    body.fail(new TypeError('network error'));

    const error = await promise.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ClangFetchError);
    expect((error as ClangFetchError).failure).toEqual({ kind: 'interrupted' });
  });
});
