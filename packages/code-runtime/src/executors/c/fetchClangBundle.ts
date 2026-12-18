/**
 * clang の bundle を、本文を読みながら取得する (#1069)。C / C++ の実行系の Worker の中で `CExecutor` が呼ぶ。
 *
 * - 量はブラウザが展開した本文の累積量で数える。配信は `Content-Encoding: br` なので、`Content-Length` は圧縮後の
 *   量で、展開後の量を割ると途中で 100% を超える。総量には、版・ハッシュと一緒に持つ展開後の大きさ
 *   (`origins.ts` の `CLANG_BUNDLE_SIZE`) を渡す。受け取った量がそれを超えたら (定数が古い) 総量を「不明」に落とす
 * - 経過時間では打ち切らない (#717 の決定: 初回の取得は取得できるまで待つ。止めるのは利用者の停止 = Worker の terminate)
 * - 失敗は `ClangFetchError` にする: 2xx 以外は `http`、応答を受け取れなければ `network`、本文の途中で切れたら
 *   `interrupted`。途中まで読んだデータは返さない (呼び出し側は次の初期化で取り直す)
 * - 進み具合は、開始 (0)・割合が 1% 変わるごと (総量が分からなければ 1 MiB ごと)・終わりにだけ渡す。本文の塊ごとに
 *   渡すと、Worker からメインへのメッセージと画面の更新が塊の数だけ起きる
 *
 * このモジュールは `@wasmer/sdk` を import しない (#617。単体テストが node で読む)
 */

import type { DownloadProgress } from '../interfaces/ILanguageExecutor.js';
import { ClangFetchError } from './errors.js';

/** 総量が分からないときに進み具合を渡す間隔 (受け取った量) */
export const UNKNOWN_TOTAL_PROGRESS_STEP = 1024 * 1024;

export interface FetchClangBundleOptions {
  /** 展開後の総量の見込み (`CLANG_BUNDLE_SIZE`)。分からなければ null */
  expectedBytes: number | null;
  /** 進み具合 (間引いて渡す) */
  onProgress?: (progress: DownloadProgress) => void;
  /** 取得の関数 (テストで差し替える。既定は global の fetch) */
  fetch?: (url: string) => Promise<Response>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 受け取った量と見込みから、画面に出す進み具合を作る (見込みを超えたら総量は不明) */
export function downloadProgress(receivedBytes: number, expectedBytes: number | null): DownloadProgress {
  return { receivedBytes, totalBytes: expectedBytes !== null && receivedBytes <= expectedBytes ? expectedBytes : null };
}

/**
 * 進み具合の間引きの単位。総量が分かれば割合 (0〜100)、分からなければ 1 MiB の段 (負の数にして割合と区別する。
 * 総量が分かる状態から不明に変わったときも必ず渡す)
 */
function progressStep({ receivedBytes, totalBytes }: DownloadProgress): number {
  if (totalBytes !== null && totalBytes > 0) return Math.floor((receivedBytes * 100) / totalBytes);
  return -1 - Math.floor(receivedBytes / UNKNOWN_TOTAL_PROGRESS_STEP);
}

/** 受け取った塊を貯める。見込みがあればその大きさを先に確保し、超えたら塊の列に切り替える */
class ChunkSink {
  private buffer: Uint8Array;
  private overflow: Uint8Array[] | null = null;
  length = 0;

  constructor(expectedBytes: number | null) {
    this.buffer = new Uint8Array(expectedBytes ?? 0);
  }

  push(chunk: Uint8Array): void {
    if (!this.overflow && this.length + chunk.byteLength <= this.buffer.byteLength) {
      this.buffer.set(chunk, this.length);
    } else {
      this.overflow ??= [this.buffer.subarray(0, this.length)];
      this.overflow.push(chunk);
    }
    this.length += chunk.byteLength;
  }

  bytes(): Uint8Array {
    if (!this.overflow) {
      return this.length === this.buffer.byteLength ? this.buffer : this.buffer.slice(0, this.length);
    }
    const out = new Uint8Array(this.length);
    let offset = 0;
    for (const chunk of this.overflow) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  }
}

export async function fetchClangBundle(url: string, options: FetchClangBundleOptions): Promise<Uint8Array> {
  const { expectedBytes, onProgress } = options;
  const doFetch = options.fetch ?? ((target: string) => fetch(target));

  let lastStep: number | null = null;
  let lastReported = -1;
  const report = (receivedBytes: number, force: boolean): void => {
    const progress = downloadProgress(receivedBytes, expectedBytes);
    const step = progressStep(progress);
    if (!force && step === lastStep) return;
    if (force && receivedBytes === lastReported) return;
    lastStep = step;
    lastReported = receivedBytes;
    onProgress?.(progress);
  };

  // 応答の前から取得の段階に入る (授業で集中すると、応答の頭が来るまでも待ちうる)
  report(0, true);

  let response: Response;
  try {
    response = await doFetch(url);
  } catch (error) {
    throw new ClangFetchError({ kind: 'network' }, `Failed to download the C/C++ compiler: ${messageOf(error)}`);
  }
  if (!response.ok) {
    const status = `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
    throw new ClangFetchError(
      { kind: 'http', status: response.status },
      `Failed to download the C/C++ compiler: ${status}`
    );
  }

  const sink = new ChunkSink(expectedBytes);
  try {
    if (response.body) {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        sink.push(value);
        report(sink.length, false);
      }
    } else {
      // 本文をストリームで読めない環境 (進み具合は終わりだけ)
      sink.push(new Uint8Array(await response.arrayBuffer()));
    }
  } catch (error) {
    throw new ClangFetchError(
      { kind: 'interrupted' },
      `The C/C++ compiler download was interrupted: ${messageOf(error)}`
    );
  }
  report(sink.length, true);
  return sink.bytes();
}
