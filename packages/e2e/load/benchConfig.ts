/**
 * 署名の測定の設定値と、コマンドラインの読み取り (#1013)。既定値の正本はここ。
 */

import { parseArgs } from 'node:util';
import { SIGNING_FLUSH_TIMEOUT_MS } from '../../editor/src/config/timeouts.js';
import { DEFAULT_MAX_CHECKPOINT_INTERVAL_MS } from '../../shared/src/typingProof/CheckpointManager.js';
import type { KvProfile } from './mockKv.js';

export const SCENARIOS = ['steady', 'submit', 'recovery'] as const;
export type Scenario = (typeof SCENARIOS)[number];

export interface BenchConfig {
  sessions: number;
  seed: number;
  /** 1 セッションが cp を出す間隔 (ms)。既定は shared の時間トリガと同じ */
  intervalMs: number;
  /** `steady` で cp を出し続ける時間 (ms) */
  durationMs: number;
  /** `submit` で署名を待つ上限 (ms)。既定は editor の export と同じ */
  submitTimeoutMs: number;
  /** `recovery` の通信断の長さ (ms) */
  outageMs: number;
  /**
   * `recovery` で、ブラウザが通信断に気付く (`navigator.onLine` が false になる) セッションの割合。
   * 残りは onLine が true のまま fetch だけが失敗する
   */
  offlineDetectedRate: number;
  /** `submit` と `recovery` の準備で、測定の前に 1 セッションが済ませておく署名の数 */
  historyCheckpoints: number;
  /** cp を出し終えた (通信が戻った) 後、裏の再送が落ち着くのを待つ上限 (ms) */
  settleMs: number;
  kv: KvProfile;
}

/**
 * 既定値。KV の遅延は #1013 で決めた固定値 (予備測定と同じ)。
 *
 * `settleMs` は、editor の再送を上限の 10 回まで使い切る時間 (backoff の合計 241 秒 + 送信の timeout) より長くする。
 */
export const DEFAULT_CONFIG: BenchConfig = {
  sessions: 100,
  seed: 1,
  intervalMs: DEFAULT_MAX_CHECKPOINT_INTERVAL_MS,
  durationMs: 60_000,
  submitTimeoutMs: SIGNING_FLUSH_TIMEOUT_MS,
  outageMs: 60_000,
  offlineDetectedRate: 0.5,
  historyCheckpoints: 2,
  settleMs: 360_000,
  kv: {
    readNewMs: 234,
    readExistingMs: 4,
    writeMs: 444,
    sameKeyWindowMs: 1_000,
    firstWriteFailureRate: 0.01,
    laterWriteFailureRate: 0,
  },
};

export interface CliOptions {
  config: BenchConfig;
  scenarios: Scenario[];
  /** JSON の書き出し先 */
  out: string | undefined;
}

export const USAGE = `使い方: npm run bench:signing -w @typedcode/e2e -- [オプション]

  --sessions <n>                  同時のセッション数 (100 / 1000 / 10000 など。既定 ${DEFAULT_CONFIG.sessions})
  --scenario <steady|submit|recovery|all>  (既定 all。別々に実行して集計する)
  --seed <n>                      合成データ・開始時刻・再送の散らし方・失敗の注入の seed (既定 ${DEFAULT_CONFIG.seed})
  --out <file>                    結果の JSON の書き出し先
  --interval-ms <ms>              1 セッションが cp を出す間隔 (既定 ${DEFAULT_CONFIG.intervalMs})
  --duration-ms <ms>              steady の計測時間 (既定 ${DEFAULT_CONFIG.durationMs})
  --submit-timeout-ms <ms>        submit で署名を待つ上限 (既定 ${DEFAULT_CONFIG.submitTimeoutMs} = editor の export と同じ)
  --outage-ms <ms>                recovery の通信断の長さ (既定 ${DEFAULT_CONFIG.outageMs})
  --offline-detected-rate <0..1>  recovery で onLine が false になるセッションの割合 (既定 ${DEFAULT_CONFIG.offlineDetectedRate})
  --history <n>                   submit / recovery の前に済ませておく署名の数 (既定 ${DEFAULT_CONFIG.historyCheckpoints})
  --settle-ms <ms>                裏の再送が落ち着くのを待つ上限 (既定 ${DEFAULT_CONFIG.settleMs})
  --kv-read-new-ms <ms>           KV の読み取り (キー無し) の遅延 (既定 ${DEFAULT_CONFIG.kv.readNewMs})
  --kv-read-existing-ms <ms>      KV の読み取り (キーあり) の遅延 (既定 ${DEFAULT_CONFIG.kv.readExistingMs})
  --kv-write-ms <ms>              KV の書き込みの遅延 (既定 ${DEFAULT_CONFIG.kv.writeMs})
  --kv-same-key-window-ms <ms>    同じキーへの次の書き込みを拒否する時間 (既定 ${DEFAULT_CONFIG.kv.sameKeyWindowMs})
  --first-write-failure-rate <0..1>  初回の保存が失敗する割合 (既定 ${DEFAULT_CONFIG.kv.firstWriteFailureRate})
  --later-write-failure-rate <0..1>  2 回目以降の保存が失敗する割合 (既定 ${DEFAULT_CONFIG.kv.laterWriteFailureRate})
`;

/** 引数の誤り。CLI は使い方を添えて終わる */
export class UsageError extends Error {}

export function parseCliArgs(argv: string[]): CliOptions {
  const option = { type: 'string' } as const;
  let values: Record<string, string | undefined>;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        sessions: option,
        scenario: option,
        seed: option,
        out: option,
        'interval-ms': option,
        'duration-ms': option,
        'submit-timeout-ms': option,
        'outage-ms': option,
        'offline-detected-rate': option,
        history: option,
        'settle-ms': option,
        'kv-read-new-ms': option,
        'kv-read-existing-ms': option,
        'kv-write-ms': option,
        'kv-same-key-window-ms': option,
        'first-write-failure-rate': option,
        'later-write-failure-rate': option,
      },
    }));
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }

  const integer = (name: string, fallback: number, min: number): number => {
    const raw = values[name];
    if (raw === undefined) return fallback;
    if (!/^\d+$/.test(raw) || Number(raw) < min) throw new UsageError(`--${name} は ${min} 以上の整数: ${raw}`);
    return Number(raw);
  };
  const rate = (name: string, fallback: number): number => {
    const raw = values[name];
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (raw.trim() === '' || !(value >= 0 && value <= 1)) throw new UsageError(`--${name} は 0 以上 1 以下: ${raw}`);
    return value;
  };

  const d = DEFAULT_CONFIG;
  const intervalMs = integer('interval-ms', d.intervalMs, 1);
  return {
    config: {
      sessions: integer('sessions', d.sessions, 1),
      seed: integer('seed', d.seed, 0),
      intervalMs,
      // 1 間隔より短いと、cp を 1 つも作らないセッションが出て、末尾の署名率の分母が崩れる
      durationMs: integer('duration-ms', d.durationMs, intervalMs),
      submitTimeoutMs: integer('submit-timeout-ms', d.submitTimeoutMs, 0),
      outageMs: integer('outage-ms', d.outageMs, intervalMs),
      offlineDetectedRate: rate('offline-detected-rate', d.offlineDetectedRate),
      historyCheckpoints: integer('history', d.historyCheckpoints, 1),
      settleMs: integer('settle-ms', d.settleMs, 0),
      kv: {
        readNewMs: integer('kv-read-new-ms', d.kv.readNewMs, 0),
        readExistingMs: integer('kv-read-existing-ms', d.kv.readExistingMs, 0),
        writeMs: integer('kv-write-ms', d.kv.writeMs, 0),
        sameKeyWindowMs: integer('kv-same-key-window-ms', d.kv.sameKeyWindowMs, 0),
        firstWriteFailureRate: rate('first-write-failure-rate', d.kv.firstWriteFailureRate),
        laterWriteFailureRate: rate('later-write-failure-rate', d.kv.laterWriteFailureRate),
      },
    },
    scenarios: parseScenarios(values.scenario ?? 'all'),
    out: values.out,
  };
}

function parseScenarios(value: string): Scenario[] {
  if (value === 'all') return [...SCENARIOS];
  const scenario = SCENARIOS.find((s) => s === value);
  if (!scenario) throw new UsageError(`--scenario は ${SCENARIOS.join(' / ')} / all: ${value}`);
  return [scenario];
}
