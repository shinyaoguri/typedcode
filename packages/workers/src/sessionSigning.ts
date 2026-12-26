/**
 * 1 つの `sessionId` の署名の記録を持ち、判定・署名・保存を 1 件ずつ行う (ADR-1416)。
 *
 * Durable Object `CheckpointSession` (checkpointSession.ts) の中身。保存先・時計・署名鍵・KV の読み取りを引数で受け取り、
 * `cloudflare:workers` を import しないので、Node のテストで動かせる。判定の規則は KV の経路と同じ `signingDecisions.ts`、
 * 署名と record の形は `signingSteps.ts`。
 *
 * 守ること (理由は docs/durable-object.md):
 * - **すべての要求とアラームを 1 本の待ち行列に通す**。Durable Object が自動で割り込みを防ぐのは保存先の操作の間だけで、
 *   署名 (`crypto.subtle`) と KV の読み取りの間には別の要求が入る。同じ cp に 2 つの署名が出る (ADR-0003 の事故)
 * - **待ち行列のほかに、メモリに状態を持たない**。オブジェクトはいつでも追い出される。毎回、保存先から読む
 * - **書き込みの確定を待たずに応答する設定 (`allowUnconfirmed`) を使わない**。応答した署名は必ず保存済みにする
 */

import { SESSION_TOKEN_MAX_AGE_MS } from '@typedcode/shared/checkpoint';
import type { IssuableSpecId, SignedCheckpointInput } from '@typedcode/shared/checkpoint';
import {
  judgeAgainstRecord,
  judgeContinuation,
  type IssuedCheckpointEnvelope,
  type SessionRecord,
  type StageResult,
} from './signingDecisions.js';
import {
  MAX_TABS_PER_SESSION,
  isSessionRecord,
  rejectStateUnavailable,
  rejectTabLimit,
  signNextCheckpoint,
  type ResolvedSigner,
} from './signingSteps.js';

/** Worker がオブジェクトへ渡す要求。本文の形・token・頻度の検査を通ったもの */
export interface SessionSignRequest {
  input: SignedCheckpointInput;
  /** 検証した token の種類 (= cp の種類。#915) */
  tokenSpec: IssuableSpecId;
}

/** 署名できたときの結果 (RPC で渡すので、複製できる値だけを持つ) */
export interface SessionSignOutcome {
  envelope: IssuedCheckpointEnvelope;
  /** タブの最初の署名のときだけ: Worker が KV に控えとして置く記録 */
  backup?: SessionRecord;
}

/** Worker から見た binding。使うのは名前で引くことと RPC 1 つだけなので、その形だけを書く */
export interface CheckpointSessionNamespace {
  getByName(name: string): { sign(request: SessionSignRequest): Promise<StageResult<SessionSignOutcome>> };
}

/** `ctx.storage` のうち使う部分 (SQLite の Durable Object の同期 KV API とアラーム) */
export interface SessionStorage {
  kv: {
    get(key: string): unknown;
    put(key: string, value: SessionRecord): void;
    delete(key: string): boolean;
    list(options: { prefix: string; limit?: number }): Iterable<[string, unknown]>;
  };
  setAlarm(scheduledTimeMs: number): Promise<void>;
  deleteAlarm(): Promise<void>;
  deleteAll(): Promise<void>;
}

export interface SessionSigningDeps {
  storage: SessionStorage;
  /** 現在時刻 (ms) */
  now: () => number;
  /** 署名鍵の解決。要求ごとに呼ぶ (鍵の有効期間はオブジェクトの寿命の間にも切れうる) */
  resolveSigner: () => Promise<StageResult<ResolvedSigner>>;
  /** 移行の間だけ: KV にある記録を読む。無ければ null */
  readKvRecord: (sessionId: string, tabId: string) => Promise<StageResult<SessionRecord | null>>;
}

/** 記録の行のキーの接頭辞。ほかの種別の行を足すときは別の接頭辞にする (#297 と同じ理由) */
const TAB_PREFIX = 'tab:';

/** 記録の期限: 最後の署名から 30 日 (KV の TTL と同じ長さ。#1010) */
const RECORD_LIFETIME_MS = SESSION_TOKEN_MAX_AGE_MS;

/** 記録の期限の時刻 (ms)。最後の署名の時刻が読めなければ NaN */
function expiresAtOf(record: unknown): number {
  const last = (record as { lastServerTimestamp?: unknown } | null)?.lastServerTimestamp;
  return typeof last === 'string' ? Date.parse(last) + RECORD_LIFETIME_MS : Number.NaN;
}

export class SessionSigning {
  /** 待ち行列の末尾。メモリに持つのはこれだけで、追い出されて消えても困らない */
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: SessionSigningDeps) {}

  /** cp に署名して保存する。保存先の失敗は例外のまま投げる (Worker が 503 にする) */
  sign(request: SessionSignRequest): Promise<StageResult<SessionSignOutcome>> {
    return this.enqueue(() => this.signNow(request));
  }

  /** アラーム: 期限の切れた記録を消す。同じ回が 2 度動いても結果は変わらない */
  expire(): Promise<void> {
    return this.enqueue(() => this.expireNow());
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const result = this.tail.then(job);
    // 失敗は呼び出し側にだけ返し、次の要求は続ける
    this.tail = result.catch(() => undefined);
    return result;
  }

  private async signNow({ input, tokenSpec }: SessionSignRequest): Promise<StageResult<SessionSignOutcome>> {
    const { deps } = this;
    const key = `${TAB_PREFIX}${input.tabId}`;

    // 記録の読み取り。不正形は「無い」に倒さない (別の firstSeenAt で署名してしまう。#151)
    const row = deps.storage.kv.get(key);
    if (row !== undefined && !isSessionRecord(row)) {
      console.error('[checkpoint] malformed session record in the session object');
      return rejectStateUnavailable();
    }
    // アラームが遅れても、期限を過ぎた記録では続けない。時刻が読めない (NaN) 記録は生きているとみなす
    const live = row !== undefined && !(expiresAtOf(row) <= deps.now()) ? row : null;

    // 移行の間だけ: ここに無ければ、KV の記録を 1 回読んで引き継ぐ。「KV にも無い」ことは保存しない
    // (伝播の遅れで見えないだけかもしれず、覚えると再送しても見つからない)
    let existing = live;
    if (!existing) {
      const imported = await deps.readKvRecord(input.sessionId, input.tabId);
      if (!imported.ok) return imported;
      existing = imported.value;
    }

    const nowIso = new Date(deps.now()).toISOString();
    const continuation = judgeContinuation(existing, input.checkpointIndex, tokenSpec, nowIso);
    if (!continuation.ok) return continuation;

    // タブ数の上限 (ADR-0027) は、新しいタブだけに掛ける。KV から引き継ぐタブは、切り替えの前に署名を始めているので
    // 断らない。期限切れの行が残っているタブは、上書きするだけで行が増えないので通す
    if (!existing && row === undefined && this.tabCount() >= MAX_TABS_PER_SESSION) return rejectTabLimit();

    const verdict = judgeAgainstRecord(input, existing);
    if (verdict.kind === 'reject') return { ok: false, rejection: verdict.rejection };
    if (verdict.kind === 'replay') {
      // KV の記録での再送は、引き継いだ記録を保存して、次から KV を読まないようにする
      if (existing && !live) await this.save(key, existing);
      return { ok: true, value: { envelope: verdict.envelope } };
    }

    const signer = await deps.resolveSigner();
    if (!signer.ok) return signer;
    const signed = await signNextCheckpoint(tokenSpec, input, existing, nowIso, signer.value);
    if (!signed.ok) return signed;
    const { envelope, record } = signed.value;
    await this.save(key, record);
    return { ok: true, value: existing ? { envelope } : { envelope, backup: record } };
  }

  private tabCount(): number {
    return [...this.deps.storage.kv.list({ prefix: TAB_PREFIX, limit: MAX_TABS_PER_SESSION })].length;
  }

  /**
   * 1 行を書く。オブジェクトの最初の行のときだけ、30 日後にアラームを置く (以後の署名では置き直さない。置き直すと
   * 行の書き込みが 2 倍になる)。put と setAlarm の間に await を挟まない: 1 つの書き込みとして確定し、
   * アラームの無い行が残らない。
   */
  private async save(key: string, record: SessionRecord): Promise<void> {
    const { storage, now } = this.deps;
    const [anyRow] = storage.kv.list({ prefix: TAB_PREFIX, limit: 1 });
    storage.kv.put(key, record);
    if (!anyRow) await storage.setAlarm(now() + RECORD_LIFETIME_MS);
  }

  private async expireNow(): Promise<void> {
    const { storage, now } = this.deps;
    const nowMs = now();
    const expired: string[] = [];
    let latestExpiry: number | null = null;
    for (const [key, row] of storage.kv.list({ prefix: TAB_PREFIX })) {
      // 時刻が読めない記録は、生きているとみなして今から 30 日残す (消すと、続きの署名が別の firstSeenAt になりうる)
      const expiresAt = expiresAtOf(row) || nowMs + RECORD_LIFETIME_MS;
      if (expiresAt <= nowMs) expired.push(key);
      else latestExpiry = Math.max(latestExpiry ?? expiresAt, expiresAt);
    }

    if (latestExpiry === null) {
      // compatibility_date が 2026-02-24 より前なので、deleteAll() はアラームを消さない。間に await を挟まない:
      // アラームだけを消した状態で止まると、残った記録を消す機会が無くなる
      await Promise.all([storage.deleteAlarm(), storage.deleteAll()]);
      return;
    }
    // 最後に署名したタブの期限まで置き直す。先に切れたタブは今消す (次のアラームまで置いておく理由が無い)
    for (const key of expired) storage.kv.delete(key);
    await storage.setAlarm(latestExpiry);
  }
}
