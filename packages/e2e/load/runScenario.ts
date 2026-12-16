/**
 * 署名の負荷の 3 つのシナリオ (#1013)。1 回の呼び出しで 1 つを流し、集計と正しさの検査の結果を返す。
 *
 * 時計は本物を使う (10 秒間隔なら実際に 10 秒待つ)。再送・バックオフ・timeout・待ち時間は、editor と workers の
 * 本物のコードがそのまま動いた結果で、ここでは書き写さない。
 */

import { setTimeout as sleep } from 'node:timers/promises';
import type { SigningFlushOutcome, SigningFlushResult } from '../../editor/src/services/SignedCheckpointService.js';
import type { BenchConfig, Scenario } from './benchConfig.js';
import { checkSignedRecords, type ChainCheckResult, type ChainProblemCode } from './chainCheck.js';
import { loadAverage, watchEventLoop, type LoopLag } from './hostProbe.js';
import { emptyKvStats, type KvProfile, type KvStats } from './mockKv.js';
import { summarize, type Percentiles } from './percentiles.js';
import { seededUnit } from './seededRandom.js';
import { createBenchKeys, SigningServer } from './signingServer.js';
import { VirtualSession } from './virtualSession.js';

export interface SubmitResult {
  /** `waitForFlush` が返した時点で、最後の cp に署名が付いていたセッションの割合 */
  tailSignedWithinTimeout: number;
  /** `waitForFlush` の結果の区分ごとのセッション数 */
  outcomes: Record<SigningFlushOutcome, number>;
}

export interface RecoveryGroup {
  sessions: number;
  /** 通信が戻ってから、溜めた cp の最後に署名が付くまで (ms) */
  catchUpMs: Percentiles;
}

export interface RecoveryGroups {
  /** 断に気付き、`online` イベントで送り始めたセッション */
  onlineEvent: RecoveryGroup;
  /** onLine が true のままで、予約した再送の時刻に送り始めたセッション */
  scheduledRetry: RecoveryGroup;
}

export interface ScenarioResult {
  scenario: Scenario;
  config: BenchConfig;
  /** 測定の間に発生した cp (準備で作った履歴は含めない) */
  checkpointsCreated: number;
  checkpointsSigned: number;
  requests: {
    sent: number;
    /** 同じ cp への 2 回目以降の送信の実測 */
    resent: number;
    outcomes: Record<string, number>;
    /** サーバが応答した要求の往復 (ms) */
    roundTripMs: Percentiles;
    /** 応答した件数 ÷ (最初に届いた要求から最後の応答までの秒数) */
    respondedPerSecond: number | null;
    /** 1 秒の枠ごとの応答数の最大 */
    peakRespondedPerSecond: number;
  };
  kv: KvStats;
  /** 再送が落ち着いた後に、最後の cp に署名が付いているセッションの割合 */
  tailSignedAfterSettle: number;
  /** 署名を断念した cp (editor の再送の上限) */
  abandoned: number;
  /** 待つ上限 (`settleMs`) が来ても待ち行列に残っていた cp */
  stillPending: number;
  submit?: SubmitResult;
  recovery?: RecoveryGroups;
  /** 本物のコードが console に出した行の、固定部分ごとの件数 */
  logs: Record<string, number>;
  check: Omit<ChainCheckResult, 'problems'> & {
    ok: boolean;
    problems: Partial<Record<ChainProblemCode, number>>;
    examples: string[];
  };
  host: LoopLag & { loadAverageBefore: number[]; loadAverageAfter: number[] };
  elapsedMs: number;
}

/** 準備 (履歴作り) の間の KV。遅延も拒否も失敗も無い */
const PREPARATION_PROFILE: KvProfile = {
  readNewMs: 0,
  readExistingMs: 0,
  writeMs: 0,
  sameKeyWindowMs: 0,
  firstWriteFailureRate: 0,
  laterWriteFailureRate: 0,
};

/** 準備を同時に走らせるセッションの数 */
const PREPARATION_BATCH = 500;

export async function runScenario(scenario: Scenario, config: BenchConfig): Promise<ScenarioResult> {
  const captured = captureConsole();
  try {
    return await run(scenario, config, captured.counts);
  } finally {
    captured.restore();
  }
}

async function run(scenario: Scenario, config: BenchConfig, logs: Record<string, number>): Promise<ScenarioResult> {
  const keys = await createBenchKeys();
  const server = new SigningServer(keys, PREPARATION_PROFILE, config.seed);
  const sessions = await createSessions(server, config);
  if (scenario !== 'steady') await signHistory(server, sessions, config);

  server.kv.profile = config.kv;
  server.kv.stats = emptyKvStats();
  server.resetStats();
  const createdBefore = sum(sessions, (s) => s.checkpointCount);
  const signedBefore = sum(sessions, (s) => s.signedCount);
  const loadAverageBefore = loadAverage();
  const stopWatching = watchEventLoop();
  const startedAt = performance.now();

  let submit: SubmitResult | undefined;
  let recoveryGroups: (() => RecoveryGroups) | undefined;
  if (scenario === 'steady') await runSteady(sessions, config, config.durationMs);
  else if (scenario === 'submit') submit = await runSubmit(sessions, config.submitTimeoutMs);
  else recoveryGroups = await runRecovery(sessions, config);

  await settle(server, sessions, config.settleMs);
  const elapsedMs = performance.now() - startedAt;
  const loop = stopWatching();
  const loadAverageAfter = loadAverage();

  // timeout 0 の waitForFlush は送信を起こさず、残りと断念した数だけを返す
  const finals = await Promise.all(sessions.map((s) => s.service.waitForFlush(0)));
  for (const session of sessions) session.service.dispose();
  const checked = await checkSignedRecords(
    sessions.map((s) => s.signedRecord()),
    keys.registry
  );

  return {
    scenario,
    config,
    checkpointsCreated: sum(sessions, (s) => s.checkpointCount) - createdBefore,
    checkpointsSigned: sum(sessions, (s) => s.signedCount) - signedBefore,
    requests: summarizeRequests(server),
    kv: server.kv.stats,
    tailSignedAfterSettle: tailSignedRatio(sessions),
    abandoned: sum(finals, (f) => f.abandoned),
    stillPending: sum(finals, (f) => f.remaining),
    ...(submit ? { submit } : {}),
    ...(recoveryGroups ? { recovery: recoveryGroups() } : {}),
    logs: { ...logs },
    check: describeCheck(checked),
    host: { ...loop, loadAverageBefore, loadAverageAfter },
    elapsedMs,
  };
}

/** `steady`: 開始を 1 間隔の中に散らし、各セッションが間隔ごとに cp を出し続ける。タブの初回の保存を含む */
async function runSteady(sessions: readonly VirtualSession[], config: BenchConfig, durationMs: number): Promise<void> {
  const origin = performance.now();
  await Promise.all(
    sessions.map(async (session, i) => {
      const offset = seededUnit(config.seed, `start:${i}`) * config.intervalMs;
      // 次の時刻は原点から数える (タイマーの遅れを積み重ねない)
      for (let due = offset; due < durationMs; due += config.intervalMs) {
        await sleep(Math.max(0, origin + due - performance.now()));
        session.createCheckpoint();
      }
    })
  );
}

/** `submit`: 署名済みの履歴を持つ全セッションが、最終 cp を同時に作り、export と同じように署名を待つ */
async function runSubmit(sessions: readonly VirtualSession[], timeoutMs: number): Promise<SubmitResult> {
  const waits = sessions.map(async (session) => {
    session.createCheckpoint();
    const result: SigningFlushResult = await session.service.waitForFlush(timeoutMs);
    return { result, tailSigned: session.tail.signedAt !== null };
  });
  const waited = await Promise.all(waits);
  const outcomes: SubmitResult['outcomes'] = { complete: 0, timeout: 0, abandoned: 0, unavailable: 0 };
  for (const { result } of waited) outcomes[result.outcome]++;
  return {
    tailSignedWithinTimeout: waited.filter((w) => w.tailSigned).length / waited.length,
    outcomes,
  };
}

/**
 * `recovery`: 通信断の間も各セッションは間隔ごとに cp を作り、全員が同じ瞬間に復帰する。
 *
 * 復帰の契機は本物のクライアントの 2 つの経路に任せる:
 * - onLine が false になったセッション: 断の間は送らずに溜め、`online` イベントの flush で一斉に送り始める
 * - onLine が true のまま fetch だけが失敗したセッション: 断の間も backoff で再送し続け (送信の回数を使う)、
 *   復帰の後は、予約済みの次の再送の時刻が来てから送り始める
 *
 * 復帰の後に新しい cp は作らない (溜めた分が片付く時間だけを見る)。戻り値は、再送が落ち着いた後に呼ぶ集計。
 */
async function runRecovery(sessions: readonly VirtualSession[], config: BenchConfig): Promise<() => RecoveryGroups> {
  const onlineEvent: VirtualSession[] = [];
  const scheduledRetry: VirtualSession[] = [];
  for (const [i, session] of sessions.entries()) {
    session.connected = false;
    const detected = seededUnit(config.seed, `offline-detected:${i}`) < config.offlineDetectedRate;
    session.onLine = !detected;
    (detected ? onlineEvent : scheduledRetry).push(session);
  }
  await runSteady(sessions, config, config.outageMs);

  const recoveredAt = performance.now();
  for (const session of sessions) session.connected = true;
  for (const session of onlineEvent) session.goOnline();

  const group = (members: readonly VirtualSession[]): RecoveryGroup => ({
    sessions: members.length,
    catchUpMs: summarize(
      members.flatMap(({ tail }) => (tail.signedAt === null ? [] : [Math.max(0, tail.signedAt - recoveredAt)]))
    ),
  });
  return () => ({ onlineEvent: group(onlineEvent), scheduledRetry: group(scheduledRetry) });
}

async function createSessions(server: SigningServer, config: BenchConfig): Promise<VirtualSession[]> {
  const sessions: VirtualSession[] = [];
  await inBatches(config.sessions, async (i) => {
    sessions[i] = await VirtualSession.create(server, config.seed, i);
  });
  return sessions;
}

/**
 * 署名済みの履歴を、測定と同じ経路 (本物のクライアントとハンドラ) で作る。最後に書いた時刻は、測定の始まりの前の
 * 1 間隔の中に散らす: 提出の直前に定期の cp が書けていたセッションは、最終 cp の保存が連続書き込みで拒否されうる。
 */
async function signHistory(
  server: SigningServer,
  sessions: readonly VirtualSession[],
  config: BenchConfig
): Promise<void> {
  await inBatches(sessions.length, async (i) => {
    const session = sessions[i]!;
    for (let n = 0; n < config.historyCheckpoints; n++) session.createCheckpoint();
    while (session.service.pendingCount() > 0) await sleep(1);
    if (session.signedCount !== config.historyCheckpoints) throw new Error('failed to prepare the signed history');
  });
  for (const [i, session] of sessions.entries()) {
    server.kv.setLastWriteAge(
      `session:${session.sessionId}:${session.tabId}`,
      seededUnit(config.seed, `last-write-age:${i}`) * config.intervalMs
    );
  }
}

async function inBatches(total: number, work: (i: number) => Promise<void>): Promise<void> {
  for (let from = 0; from < total; from += PREPARATION_BATCH) {
    const size = Math.min(PREPARATION_BATCH, total - from);
    await Promise.all(Array.from({ length: size }, (_, n) => work(from + n)));
  }
}

/** 待ち行列が空になり、サーバの処理も終わるまで待つ (上限つき) */
async function settle(server: SigningServer, sessions: readonly VirtualSession[], limitMs: number): Promise<void> {
  const deadline = performance.now() + limitMs;
  while (performance.now() < deadline) {
    if (server.inFlight === 0 && sessions.every((s) => s.service.pendingCount() === 0)) return;
    await sleep(50);
  }
}

function summarizeRequests(server: SigningServer): ScenarioResult['requests'] {
  const { sent, resent, outcomes, roundTripsMs, respondedAt, firstReachedAt } = server.requests;
  const perSecond = new Map<number, number>();
  let last = 0;
  for (const at of respondedAt) {
    last = Math.max(last, at);
    const second = Math.floor((at - firstReachedAt!) / 1_000);
    perSecond.set(second, (perSecond.get(second) ?? 0) + 1);
  }
  return {
    sent,
    resent,
    outcomes,
    roundTripMs: summarize(roundTripsMs),
    respondedPerSecond: respondedAt.length === 0 ? null : respondedAt.length / ((last - firstReachedAt!) / 1_000),
    peakRespondedPerSecond: Math.max(0, ...perSecond.values()),
  };
}

function tailSignedRatio(sessions: readonly VirtualSession[]): number {
  return sessions.filter((s) => s.tail.signedAt !== null).length / sessions.length;
}

function describeCheck({ records, envelopes, problems }: ChainCheckResult): ScenarioResult['check'] {
  const counts: Partial<Record<ChainProblemCode, number>> = {};
  for (const { code } of problems) counts[code] = (counts[code] ?? 0) + 1;
  return {
    records,
    envelopes,
    // 1 件も署名が付かなければ、何も確かめていない。通ったとは言わない
    ok: problems.length === 0 && envelopes > 0,
    problems: counts,
    examples: problems.slice(0, 10).map((p) => `${p.sessionId} の ${p.position} 番目: ${p.code}`),
  };
}

/**
 * ハンドラと service の警告・エラーを、画面に流さず固定部分ごとに数える (失敗を注入すると数千行になる)。
 * 数字は `N` に畳む (cp ごとに違う行にしない)。
 */
function captureConsole(): { counts: Record<string, number>; restore: () => void } {
  const counts: Record<string, number> = {};
  const { warn, error } = console;
  const record = (...args: unknown[]) => {
    const text = args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ');
    const key = text.replace(/\d+/g, 'N').slice(0, 160);
    counts[key] = (counts[key] ?? 0) + 1;
  };
  console.warn = record;
  console.error = record;
  return {
    counts,
    restore: () => {
      console.warn = warn;
      console.error = error;
    },
  };
}

function sum<T>(items: readonly T[], of: (item: T) => number): number {
  return items.reduce((total, item) => total + of(item), 0);
}
