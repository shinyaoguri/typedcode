/**
 * 本物の実行環境 (workerd) で動かすテスト用の Worker (`checkpointSession.workerd.test.ts` が起こす)。
 *
 * 本番の `handleSignCheckpoint` と `CheckpointSession` をそのまま使い、差し替えるのは公開鍵の registry (テストごとの
 * 使い捨ての鍵) と、オブジェクトの時計だけ。ほかに、テストが状態を見る・壊すための経路を足す。
 */

import type { CheckpointPublicKey } from '@typedcode/shared/checkpoint';
import { handleSignCheckpoint, type CheckpointEnv } from '../../checkpoint.js';
import { CheckpointSession as ProductionCheckpointSession } from '../../checkpointSession.js';

interface TestEnv extends CheckpointEnv {
  /** 公開鍵の registry (JSON) */
  TEST_REGISTRY: string;
}

/** オブジェクトの保存先の状態 */
export interface ObjectState {
  alarm: number | null;
  rows: [string, Record<string, unknown>][];
  /** オブジェクトが起きてから書いた行の累計 (SQLite の `total_changes()`)。アラームを置くのも 1 行に数える */
  totalChanges: number;
  /** このオブジェクトがメモリに載ってから受けた署名の要求の数。追い出されると 0 に戻る */
  callsSinceStart: number;
}

// 次の 3 つはモジュールの変数なので、オブジェクトを追い出しても残る
/** オブジェクトの時計のずれ (ms) */
let clockOffsetMs = 0;
/** 次の署名の要求を終えたところで、結果を返す前にオブジェクトを落とす */
let abortNext = false;
/** この数の署名の要求がオブジェクトに届くまで、KV の読み取りの結果を渡さない。同時の要求が確実に重なるようにする */
let holdKvUntilCalls = 0;

const registryOf = (env: TestEnv) => JSON.parse(env.TEST_REGISTRY) as CheckpointPublicKey[];

export class CheckpointSession extends ProductionCheckpointSession {
  private callsSinceStart = 0;

  constructor(ctx: DurableObjectState, env: TestEnv) {
    const kv = {
      get: async (key: string, type: 'json') => {
        // 読んでから待つ。先に待つと、1 件目の控えが KV に入った後に読み、直列化が無くても同じ署名が返る
        const value = await env.CHECKPOINT_SESSIONS.get(key, type);
        while (this.callsSinceStart < holdKvUntilCalls) await scheduler.wait(1);
        return value;
      },
    };
    super(
      ctx,
      { ...env, CHECKPOINT_SESSIONS: kv as KVNamespace },
      { registry: registryOf(env), now: () => Date.now() + clockOffsetMs }
    );
  }

  override async sign(...args: Parameters<ProductionCheckpointSession['sign']>) {
    this.callsSinceStart++;
    const result = await super.sign(...args);
    if (abortNext) {
      abortNext = false;
      this.ctx.abort('simulated reset');
    }
    return result;
  }

  async inspect(): Promise<ObjectState> {
    const { totalChanges } = this.ctx.storage.sql.exec('SELECT total_changes() AS totalChanges').one();
    return {
      alarm: await this.ctx.storage.getAlarm(),
      rows: [...this.ctx.storage.kv.list<Record<string, unknown>>()],
      totalChanges: Number(totalChanges),
      callsSinceStart: this.callsSinceStart,
    };
  }
}

export default {
  async fetch(request: Request, env: TestEnv): Promise<Response> {
    const url = new URL(request.url);
    switch (url.pathname) {
      case '/test/clock':
        clockOffsetMs = Number(url.searchParams.get('offsetMs'));
        return new Response(null, { status: 204 });
      case '/test/hold-kv':
        holdKvUntilCalls = Number(url.searchParams.get('untilCalls'));
        return new Response(null, { status: 204 });
      case '/test/abort-next':
        abortNext = true;
        return new Response(null, { status: 204 });
      case '/test/inspect': {
        const stub = env.CHECKPOINT_SESSION_OBJECTS!.getByName(url.searchParams.get('sessionId')!);
        return Response.json(await (stub as unknown as { inspect(): Promise<ObjectState> }).inspect());
      }
      default:
        return handleSignCheckpoint(request, env, { cors: () => ({}) }, registryOf(env));
    }
  },
};
