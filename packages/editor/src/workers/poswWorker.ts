/**
 * PoSW (Proof of Sequential Work) Web Worker
 * 重い暗号計算をメインスレッドから分離
 *
 * NOTE: このファイルは @typedcode/shared/src/poswWorker.ts のコピーです。
 * Viteがsymlinkedパッケージ内のWorkerを正しく解決できないため、
 * editorパッケージに配置しています。
 */

// メッセージタイプ定義
export interface ComputePoSWRequest {
  type: 'compute-posw';
  requestId: number;
  previousHash: string;
  eventDataString: string;
  iterations: number;
}

export interface ComputePoSWResponse {
  type: 'posw-result';
  requestId: number;
  iterations: number;
  nonce: string;
  intermediateHash: string;
  computeTimeMs: number;
}

/**
 * 新仕様 typing-proof@1 の PoSW 要求 (#914、system-spec §4.11)。種別 `seed` があるものだけがこの形。
 * 種の正準文字列 (`seedInput`) と nonce は主スレッドが作り、Worker は正準化を持たずに
 * `SHA-256(UTF-8(seedInput))` から `iterations` 回の反復だけをする (= `iterateSha256HexSync(seedInput, iterations)`)。
 */
export interface ComputePoSWV1Request {
  type: 'compute-posw';
  requestId: number;
  seed: 'typing-proof@1';
  seedInput: string;
  nonce: string;
  iterations: number;
}

/** 新仕様の応答。`seed` と `nonce` を返して、種別を解さない古い Worker の応答と区別させる */
export interface ComputePoSWV1Response extends ComputePoSWResponse {
  seed: 'typing-proof@1';
}

export type WorkerRequest = ComputePoSWRequest | ComputePoSWV1Request;
export type WorkerResponse = ComputePoSWResponse | ComputePoSWV1Response;

// ArrayBufferを16進数文字列に変換
function arrayBufferToHex(buffer: ArrayBuffer): string {
  const uint8Array = new Uint8Array(buffer);
  return Array.from(uint8Array)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// 文字列からSHA-256ハッシュを計算
async function computeHash(data: string): Promise<string> {
  const encoder = new TextEncoder();
  const dataBuffer = encoder.encode(data);
  const hashBuffer = await crypto.subtle.digest('SHA-256', dataBuffer);
  return arrayBufferToHex(hashBuffer);
}

// ランダムなnonce（16バイト）を生成
export function generateNonce(): string {
  const nonceData = new Uint8Array(16);
  crypto.getRandomValues(nonceData);
  return arrayBufferToHex(nonceData.buffer);
}

// PoSW計算。createNonce はテストが固定ベクタの seed を組むために差し替える (#587)
export async function handleComputePoSW(
  request: ComputePoSWRequest,
  createNonce: () => string = generateNonce
): Promise<ComputePoSWResponse> {
  const startTime = performance.now();
  const nonce = createNonce();

  // 初期入力: 前のハッシュ + イベントデータ + nonce
  const hash = await iterateSha256Hex(request.previousHash + request.eventDataString + nonce, request.iterations);

  const computeTimeMs = performance.now() - startTime;

  return {
    type: 'posw-result',
    requestId: request.requestId,
    iterations: request.iterations,
    nonce,
    intermediateHash: hash,
    computeTimeMs,
  };
}

// SHA-256(UTF-8(seed)) を 1 回目に数え、前回ハッシュの 16 進文字列を入力に計 iterations 回反復する（逐次計算を強制）
async function iterateSha256Hex(seed: string, iterations: number): Promise<string> {
  let hash = await computeHash(seed);
  for (let i = 1; i < iterations; i++) {
    hash = await computeHash(hash);
  }
  return hash;
}

// typing-proof@1 の PoSW。種の正準文字列と nonce は主スレッドが作る (Worker は正準化を持たない)
export async function handleComputePoSWV1(request: ComputePoSWV1Request): Promise<ComputePoSWV1Response> {
  const startTime = performance.now();
  const hash = await iterateSha256Hex(request.seedInput, request.iterations);
  return {
    type: 'posw-result',
    requestId: request.requestId,
    seed: request.seed,
    iterations: request.iterations,
    nonce: request.nonce,
    intermediateHash: hash,
    computeTimeMs: performance.now() - startTime,
  };
}

// リクエストの振り分け (Worker の外からも呼べる。固定ベクタのテストは __tests__/poswWorker.test.ts)
export async function handleWorkerRequest(request: WorkerRequest): Promise<WorkerResponse> {
  switch (request.type) {
    case 'compute-posw':
      // 種別が無い要求は legacy の計算のまま。知らない種別は計算しない (呼び出し側はフォールバックする)
      if (!('seed' in request)) return handleComputePoSW(request);
      if (request.seed === 'typing-proof@1') return handleComputePoSWV1(request);
      throw new Error(`Unsupported PoSW seed: ${String((request as { seed: unknown }).seed)}`);
  }
}

// メッセージハンドラ。本物の Worker の中でだけ張る (テストで import したときに window へ張らない)
if (typeof (globalThis as { WorkerGlobalScope?: unknown }).WorkerGlobalScope !== 'undefined') {
  self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
    self.postMessage(await handleWorkerRequest(event.data));
  };
}
