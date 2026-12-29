/**
 * SEB の記録の API (`POST /api/seb/nonce`・`/api/seb/attest`。#1052) のクライアント。
 *
 * 失敗を、呼び出し側の次の動きで 3 つに分ける: 後で取り直す (`retry`。届かない・5xx・429・nonce の期限切れ)、token を
 * 取り直してもらう (`token-expired`)、この起動ではやめる (`give-up`。古い API の 404 や、送り直しても同じ 4xx)。
 */

import { typingProofV2, type typingProofV1 } from '@typedcode/shared';
import { WORKERS_FETCH_TIMEOUT_MS } from '../config/timeouts.js';
import type { SessionTokenV2 } from './sessionToken.js';

/** seb-attestation@1 (`sebAttestation` イベントの `data` にこのまま入る) */
export type SebAttestation = typingProofV1.SignedEnvelopeV1<typingProofV2.SebAttestationPayloadV1>;

/** nonce を入れた URL で読んだ値 */
export type SebAttestRequest = Pick<
  typingProofV2.SebAttestationPayloadV1,
  'nonce' | 'url' | 'configKeyHash' | 'browserExamKeyHash'
>;

export type SebApiFailure = 'retry' | 'token-expired' | 'give-up';

export type SebApiResult<T> = { ok: true; value: T } | { ok: false; failure: SebApiFailure; reason: string };

function classifyRefusal(status: number, code: string | undefined): SebApiFailure {
  if (code === 'TOKEN_EXPIRED') return 'token-expired';
  // nonce は次の手順で新しく取るので、期限切れは 4xx でも試し直せる
  if (status >= 500 || status === 429 || code === 'NONCE_EXPIRED') return 'retry';
  return 'give-up';
}

const giveUp = (reason: string) => ({ ok: false as const, failure: 'give-up' as const, reason });

export class SebAttestationClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: { apiUrl: string; fetchImpl?: typeof fetch }) {
    this.baseUrl = options.apiUrl.replace(/\/$/, '');
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  /** チェーンの hash に結びついた nonce を求める */
  async requestNonce(token: SessionTokenV2, chainHash: string): Promise<SebApiResult<string>> {
    const response = await this.post('nonce', { sessionStartToken: token, chainHash });
    if (!response.ok) return response;
    const nonce = (response.value as { nonce?: unknown } | null)?.nonce;
    // URL にそのまま入れるので、書き換わる文字があれば使わない
    if (typeof nonce !== 'string' || !/^[\w.-]+$/.test(nonce)) return giveUp('malformed nonce response');
    return { ok: true, value: nonce };
  }

  /**
   * 読んだ値への署名を求める。返った記録の形と、頼んだ値がそのまま入っていることを見る (食い違う記録をチェーンに
   * 入れると、検証で proof 全体が落ちるため)。署名が正しいかは見ない (検証器が見る)
   */
  async requestAttestation(
    token: SessionTokenV2,
    chainHash: string,
    request: SebAttestRequest
  ): Promise<SebApiResult<SebAttestation>> {
    const response = await this.post('attest', { sessionStartToken: token, ...request });
    if (!response.ok) return response;
    let attestation: SebAttestation;
    try {
      attestation = typingProofV2.validateSignedEnvelopeV2(
        (response.value as { attestation?: unknown } | null)?.attestation,
        typingProofV2.validateSebAttestationPayloadV1,
        'attestation'
      );
    } catch {
      return giveUp('malformed attestation response');
    }
    const { payload } = attestation;
    const asked = { ...request, chainHash, sessionId: token.payload.sessionId };
    const differs = (Object.keys(asked) as Array<keyof typeof asked>).some((key) => payload[key] !== asked[key]);
    return differs ? giveUp('the attestation does not match the request') : { ok: true, value: attestation };
  }

  private async post(path: 'nonce' | 'attest', body: object): Promise<SebApiResult<unknown>> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/api/seb/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(WORKERS_FETCH_TIMEOUT_MS),
      });
    } catch {
      return { ok: false, failure: 'retry', reason: `${path}: no response` };
    }
    try {
      const json = (await response.json()) as unknown;
      if (response.ok) return { ok: true, value: json };
      const code = (json as { code?: string } | null)?.code;
      return {
        ok: false,
        failure: classifyRefusal(response.status, code),
        reason: `${path}: HTTP ${response.status} ${code ?? ''}`.trimEnd(),
      };
    } catch {
      // 本文が JSON でない (途中で切れた・プロキシの画面など)。受け取れた 4xx だけは、送り直しても同じとみなす
      const failure = response.ok ? 'retry' : classifyRefusal(response.status, undefined);
      return { ok: false, failure, reason: `${path}: HTTP ${response.status}` };
    }
  }
}
