/**
 * 署名の測定用の模擬 KV (#1013)。`handleSignCheckpoint` が使う get / put だけを持つ。
 *
 * 模擬するもの: 読み書きの遅延 (固定値)、同じキーへの連続書き込みの拒否、session record の保存の失敗の注入。
 *
 * **模擬しないもの** (docs は packages/workers/docs/load.md「模擬したものと、していないもの」):
 * - 他の拠点への伝播の遅れ (最大 60 秒ほど)。ここでは書き込みが終わった値を次の読み取りが必ず見る
 * - KV 全体・アカウント全体の混雑と上限、混んだときに遅延が伸びること。遅延はいつも固定
 * - 読み取りの失敗、TTL による失効、値や要求の大きさの上限
 */

import { setTimeout as sleep } from 'node:timers/promises';
import { seededUnit } from './seededRandom.js';

export interface KvProfile {
  /** キーが無いときの読み取りの遅延 (ms) */
  readNewMs: number;
  /** キーがあるときの読み取りの遅延 (ms) */
  readExistingMs: number;
  /** 書き込みの遅延 (ms)。拒否と注入した失敗も、この時間の後に返る */
  writeMs: number;
  /** 同じキーへの書き込みが受け付けられてから、次を拒否する時間 (ms)。0 で無効 */
  sameKeyWindowMs: number;
  /** session record の初回の保存が失敗する割合 (`[0, 1]`) */
  firstWriteFailureRate: number;
  /** session record の 2 回目以降の保存が失敗する割合 (`[0, 1]`) */
  laterWriteFailureRate: number;
}

/** 失敗の内訳: 同じキーへの連続書き込みの拒否 (429 相当) と、割合で注入した失敗 */
export interface KvFailureCount {
  rateLimited: number;
  injected: number;
}

export interface KvStats {
  readsNew: number;
  readsExisting: number;
  writesAccepted: number;
  /** session record の初回の保存の失敗 (Worker は 503 `SESSION_PERSIST_FAILED`) */
  firstWriteFailures: KvFailureCount;
  /** session record の 2 回目以降の保存の失敗 (Worker は 200 のまま) */
  laterWriteFailures: KvFailureCount;
  /** タブ台帳 (`tabs:`) の保存の失敗。失敗は注入しないので、数えるのは拒否だけ */
  ledgerWriteFailures: KvFailureCount;
}

export function emptyKvStats(): KvStats {
  return {
    readsNew: 0,
    readsExisting: 0,
    writesAccepted: 0,
    firstWriteFailures: { rateLimited: 0, injected: 0 },
    laterWriteFailures: { rateLimited: 0, injected: 0 },
    ledgerWriteFailures: { rateLimited: 0, injected: 0 },
  };
}

/** session record のキーの接頭辞 (workers の `sessionRecordKey`)。台帳 (`tabs:`) と数え分けるためだけに読む */
const SESSION_RECORD_PREFIX = 'session:';

export class MockKv implements KVNamespace {
  stats = emptyKvStats();
  private readonly store = new Map<string, string>();
  /** 最後に書き込みを受け付けた時刻 (キーごと) */
  private readonly acceptedAt = new Map<string, number>();
  /** session record の保存の試行回数 (キーごと)。失敗の注入を、到着順ではなく「そのキーの何回目か」で決める */
  private readonly recordWriteAttempts = new Map<string, number>();

  constructor(
    public profile: KvProfile,
    private readonly seed: number,
    private readonly now: () => number = () => performance.now()
  ) {}

  async get<T = unknown>(key: string, _type: 'json'): Promise<T | null> {
    const known = this.store.has(key);
    if (known) this.stats.readsExisting++;
    else this.stats.readsNew++;
    await delay(known ? this.profile.readExistingMs : this.profile.readNewMs);
    const text = this.store.get(key);
    return text === undefined ? null : (JSON.parse(text) as T);
  }

  async put(key: string, value: string): Promise<void> {
    const failures = this.failureCountFor(key);
    // 拒否は書き込みが届いた時刻で決める。受け付けなかった書き込みは、次の書き込みを拒否する理由にしない
    const at = this.now();
    const previous = this.acceptedAt.get(key);
    const limited = previous !== undefined && at - previous < this.profile.sameKeyWindowMs;
    const injected = !limited && this.shouldInjectFailure(key);
    if (!limited && !injected) this.acceptedAt.set(key, at);
    await delay(this.profile.writeMs);
    if (limited) {
      failures.rateLimited++;
      throw new Error('KV PUT failed: 429 Too Many Requests (mock: same key within the write window)');
    }
    if (injected) {
      failures.injected++;
      throw new Error('KV PUT failed: injected failure (mock)');
    }
    this.stats.writesAccepted++;
    this.store.set(key, value);
  }

  /** 準備で作った履歴の「最後に書いた時刻」を、測定の始まりから `ageMs` 前に置き直す */
  setLastWriteAge(key: string, ageMs: number): void {
    if (!this.store.has(key)) throw new Error('setLastWriteAge: no such key');
    this.acceptedAt.set(key, this.now() - ageMs);
  }

  private failureCountFor(key: string): KvFailureCount {
    if (!key.startsWith(SESSION_RECORD_PREFIX)) return this.stats.ledgerWriteFailures;
    return this.store.has(key) ? this.stats.laterWriteFailures : this.stats.firstWriteFailures;
  }

  private shouldInjectFailure(key: string): boolean {
    if (!key.startsWith(SESSION_RECORD_PREFIX)) return false;
    const attempt = this.recordWriteAttempts.get(key) ?? 0;
    this.recordWriteAttempts.set(key, attempt + 1);
    const rate = this.store.has(key) ? this.profile.laterWriteFailureRate : this.profile.firstWriteFailureRate;
    return seededUnit(this.seed, `kv-write:${key}:${attempt}`) < rate;
  }
}

async function delay(ms: number): Promise<void> {
  if (ms > 0) await sleep(ms);
}
