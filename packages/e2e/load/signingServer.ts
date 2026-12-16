/**
 * 本物の `handleSignCheckpoint` を、模擬 KV と実行ごとの一時鍵で動かすサーバ役 (#1013)。
 *
 * HTTP は使わない。クライアントの `fetchImpl` に渡す関数が、ハンドラを直接呼ぶ。外部へは何も送らない。
 * 回線の往復・TLS・Cloudflare の受付・Rate limiting・Turnstile は通らないので、ここで測る往復は
 * 「KV の遅延 + 手元の計算機の処理時間」になる。
 */

import { issueSessionTokenV1, type CheckpointPublicKey } from '@typedcode/shared/checkpoint';
import type { SessionTokenV1 } from '../../editor/src/services/sessionToken.js';
import { handleSignCheckpoint, type CheckpointEnv } from '../../workers/src/checkpoint.js';
import { MockKv, type KvProfile } from './mockKv.js';
import { seededHex64 } from './seededRandom.js';

/** 送っても外へ出ないアドレス (`.invalid` は名前解決されない予約の TLD) */
export const BENCH_API_URL = 'https://signing-bench.invalid';

const KEY_ID = 'tcp-bench-ephemeral';
const responder = { cors: () => ({}) };

export interface BenchKeys {
  registry: readonly CheckpointPublicKey[];
  signer: { keyId: string; privateKey: CryptoKey };
  /** ハンドラの env に渡す秘密 JWK (メモリにだけ置く) */
  privateJwk: string;
}

/** 実行ごとの一時鍵を作る。ファイルにもログにも出さない */
export async function createBenchKeys(): Promise<BenchKeys> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return {
    registry: [
      {
        keyId: KEY_ID,
        algorithm: 'ECDSA-P256',
        publicKeyJwk: await crypto.subtle.exportKey('jwk', pair.publicKey),
        status: 'active',
        validFrom: '2026-01-01T00:00:00.000Z',
        environment: 'development',
      },
    ],
    signer: { keyId: KEY_ID, privateKey: pair.privateKey },
    privateJwk: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)),
  };
}

/** 測定の間の要求の集計 */
export interface RequestStats {
  /** クライアントが送った回数 (通信断で届かなかったものも含む) */
  sent: number;
  /** 同じ cp (セッションと eventIndex) への 2 回目以降の送信 */
  resent: number;
  /** 結果ごとの件数。`200`・`503 SESSION_PERSIST_FAILED` などの応答と、`network-error`・`client-timeout` */
  outcomes: Record<string, number>;
  /** サーバが応答した要求の往復 (ms) */
  roundTripsMs: number[];
  /** サーバが応答した時刻 (ms)。実測の処理件数に使う */
  respondedAt: number[];
  /** サーバに届いた最初の要求の時刻 (ms) */
  firstReachedAt: number | null;
}

function emptyRequestStats(): RequestStats {
  return { sent: 0, resent: 0, outcomes: {}, roundTripsMs: [], respondedAt: [], firstReachedAt: null };
}

export class SigningServer {
  readonly kv: MockKv;
  requests = emptyRequestStats();
  /** ハンドラがまだ処理している要求の数 (クライアントが timeout で諦めた後も処理は続く) */
  inFlight = 0;
  private readonly env: CheckpointEnv;

  constructor(
    private readonly keys: BenchKeys,
    profile: KvProfile,
    private readonly seed: number
  ) {
    this.kv = new MockKv(profile, seed);
    this.env = {
      CHECKPOINT_SESSIONS: this.kv as unknown as CheckpointEnv['CHECKPOINT_SESSIONS'],
      CHECKPOINT_SIGNING_KEY_JWK: keys.privateJwk,
      CHECKPOINT_SIGNING_KEY_ID: keys.signer.keyId,
    };
  }

  /** `/api/session/start` の代わりに、新しいタブの既定 (typing-proof@1) の token を作る。Turnstile は通らない */
  issueToken(sessionId: string): Promise<SessionTokenV1> {
    return issueSessionTokenV1(
      { sessionId, fingerprintHash: seededHex64(this.seed, `fingerprint:${sessionId}`) },
      {
        serverNonce: seededHex64(this.seed, `nonce:${sessionId}`),
        issuedAt: new Date().toISOString(),
        turnstileVerified: true,
        hostname: 'signing-bench.invalid',
        action: 'session_start',
      },
      this.keys.signer
    );
  }

  /** 準備 (履歴作り) の分を捨てて、ここから数え直す */
  resetStats(): void {
    this.requests = emptyRequestStats();
  }

  /**
   * 1 セッションの `fetchImpl`。`isConnected` が false の間は、届かずに失敗する (`fetch` の接続失敗と同じ
   * `TypeError`)。**接続失敗は即座に返る**とみなす (無応答で 10 秒の timeout まで待つ場合は模擬しない)。
   */
  fetchFor(isConnected: () => boolean): typeof fetch {
    const sends = new Map<number, number>();
    return async (input, init) => {
      const stats = this.requests;
      const body = String(init?.body);
      const { eventIndex } = JSON.parse(body) as { eventIndex: number };
      const before = sends.get(eventIndex) ?? 0;
      sends.set(eventIndex, before + 1);
      stats.sent++;
      if (before > 0) stats.resent++;

      if (!isConnected()) {
        count(stats, 'network-error');
        throw new TypeError('fetch failed (mock: network is down)');
      }
      const startedAt = performance.now();
      stats.firstReachedAt ??= startedAt;
      let response: Response;
      try {
        response = await untilAborted(this.handle(new Request(String(input), withoutSignal(init))), init?.signal);
      } catch (error) {
        count(stats, 'client-timeout');
        throw error;
      }
      const respondedAt = performance.now();
      stats.roundTripsMs.push(respondedAt - startedAt);
      stats.respondedAt.push(respondedAt);
      count(stats, await outcomeOf(response));
      return response;
    };
  }

  private async handle(request: Request): Promise<Response> {
    this.inFlight++;
    try {
      return await handleSignCheckpoint(request, this.env, responder, this.keys.registry);
    } finally {
      this.inFlight--;
    }
  }
}

function count(stats: RequestStats, outcome: string): void {
  stats.outcomes[outcome] = (stats.outcomes[outcome] ?? 0) + 1;
}

async function outcomeOf(response: Response): Promise<string> {
  if (response.ok) return String(response.status);
  const { code } = (await response.clone().json()) as { code?: string };
  return `${response.status} ${code ?? ''}`.trim();
}

/** 中断はクライアントの側だけに効かせる (本物でも、timeout で諦めた要求の処理はサーバで続く) */
function withoutSignal(init: RequestInit | undefined): RequestInit {
  const { signal: _signal, ...rest } = init ?? {};
  return rest;
}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}
