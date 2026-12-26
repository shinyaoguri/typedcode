/**
 * `sessionId` ごとの Durable Object (ADR-1416)。中身は sessionSigning.ts で、ここは実行環境につなぐ殻だけ。
 *
 * `cloudflare:workers` を import するのはこのファイルだけにする。index.ts が名前付きで export し、配信の設定
 * (`wrangler.<環境>.toml` の `[exports.CheckpointSession]`) が同じ名前で宣言する。名前を変えると、保存済みの記録が
 * 見えなくなる (変えるには配信の設定で rename を宣言する)。
 */

import { DurableObject } from 'cloudflare:workers';
import { CHECKPOINT_PUBLIC_KEYS } from '@typedcode/shared/checkpoint';
import type { CheckpointPublicKey } from '@typedcode/shared/checkpoint';
import { resolveSigningKey, type CheckpointEnv } from './checkpoint.js';
import type { StageResult } from './signingDecisions.js';
import { SessionSigning, type SessionSignOutcome, type SessionSignRequest } from './sessionSigning.js';
import { readRecord, sessionRecordKey } from './signingSteps.js';

/** テスト用の差し替え。実行環境は `(ctx, env)` だけで作るので、配信では常に既定 */
export interface CheckpointSessionOverrides {
  registry?: readonly CheckpointPublicKey[];
  now?: () => number;
}

export class CheckpointSession extends DurableObject<CheckpointEnv> {
  private readonly signing: SessionSigning;

  constructor(
    ctx: DurableObjectState,
    env: CheckpointEnv,
    { registry = CHECKPOINT_PUBLIC_KEYS, now = Date.now }: CheckpointSessionOverrides = {}
  ) {
    super(ctx, env);
    this.signing = new SessionSigning({
      storage: ctx.storage,
      now,
      // 秘密鍵は要求に載せず、オブジェクトが自分の env から読む
      resolveSigner: () => resolveSigningKey(env, registry),
      readKvRecord: (sessionId, tabId) => readRecord(env.CHECKPOINT_SESSIONS, sessionRecordKey(sessionId, tabId)),
    });
  }

  /** RPC: Worker が検査を済ませた cp に署名する */
  sign(request: SessionSignRequest): Promise<StageResult<SessionSignOutcome>> {
    return this.signing.sign(request);
  }

  override alarm(): Promise<void> {
    return this.signing.expire();
  }
}
