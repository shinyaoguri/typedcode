/** 測定結果を、文書にそのまま貼れる Markdown の表にする (#1013) */

import type { BenchConfig, Scenario } from './benchConfig.js';
import type { HostInfo } from './hostProbe.js';
import type { KvFailureCount } from './mockKv.js';
import type { Percentiles } from './percentiles.js';
import type { ScenarioResult } from './runScenario.js';

export interface BenchReport {
  startedAt: string;
  finishedAt: string;
  host: HostInfo & {
    /** 測定の開始時と終了時の load average (1・5・15 分) */
    loadAverageAtStart: number[];
    loadAverageAtEnd: number[];
    uvThreadpoolSize: string;
  };
  config: BenchConfig;
  results: ScenarioResult[];
}

const SCENARIO_LABELS: Record<Scenario, string> = {
  steady: '定常 (steady)',
  submit: '一斉提出 (submit)',
  recovery: '通信復旧 (recovery)',
};

export function formatReport(report: BenchReport): string {
  const { host, config, results } = report;
  return [
    `署名の負荷の測定 (#1013): ${config.sessions} セッション / seed ${config.seed}`,
    '手元の 1 プロセスでの処理件数で、公開環境で使える人数の保証ではない。',
    '',
    `- 開始 ${report.startedAt} / 終了 ${report.finishedAt}`,
    `- Node ${host.node} / ${host.os} / ${host.cpu} (${host.logicalCpus} 論理 CPU、${host.memoryGiB} GiB) / UV_THREADPOOL_SIZE ${host.uvThreadpoolSize}`,
    `- commit ${host.commit}`,
    `- load average (1・5・15 分): 開始時 ${host.loadAverageAtStart.join(' / ')}、終了時 ${host.loadAverageAtEnd.join(' / ')}`,
    `- 設定: ${JSON.stringify(config)}`,
    '',
    ...table(results),
    '',
    ...results.map(checkLine),
  ].join('\n');
}

function table(results: readonly ScenarioResult[]): string[] {
  const rows: Array<[string, (r: ScenarioResult) => string]> = [
    ['発生した cp', (r) => int(r.checkpointsCreated)],
    ['署名が付いた cp', (r) => int(r.checkpointsSigned)],
    ['送信 (要求) の数', (r) => int(r.requests.sent)],
    ['うち再送', (r) => int(r.requests.resent)],
    ['結果ごとの件数', (r) => outcomes(r.requests.outcomes)],
    ['往復 p50 / 95 / 99 / 最大 (ms)', (r) => percentiles(r.requests.roundTripMs)],
    ['応答した件数/秒 (平均 / 1 秒の最大)', (r) => `${rate(r)} / ${int(r.requests.peakRespondedPerSecond)}`],
    ['KV の読み取り (新規 / 既存)', (r) => `${int(r.kv.readsNew)} / ${int(r.kv.readsExisting)}`],
    ['KV の書き込みの成功', (r) => int(r.kv.writesAccepted)],
    ['初回の保存の失敗 (拒否 / 注入)', (r) => failures(r.kv.firstWriteFailures)],
    ['2 回目以降の保存の失敗 (拒否 / 注入)', (r) => failures(r.kv.laterWriteFailures)],
    [
      '末尾の署名率 (提出の待ちの中)',
      (r) => (r.submit ? `${percent(r.submit.tailSignedWithinTimeout)} (${outcomes(r.submit.outcomes)})` : '—'),
    ],
    ['末尾の署名率 (再送が落ち着いた後)', (r) => percent(r.tailSignedAfterSettle)],
    ['復帰から末尾の署名まで p50 / 95 / 99 / 最大 (ms)', recoveryCell],
    ['署名を断念した cp', (r) => int(r.abandoned)],
    ['待ち行列に残った cp', (r) => int(r.stillPending)],
    ['イベントループの遅れ p50 / 95 / 99 / 最大 (ms)', (r) => percentiles(r.host.lagMs)],
    ['イベントループの使用率', (r) => percent(r.host.utilization)],
    ['load average (1 分。前 → 後)', (r) => `${r.host.loadAverageBefore[0]} → ${r.host.loadAverageAfter[0]}`],
    ['検査した envelope / 崩れ', (r) => `${int(r.check.envelopes)} / ${int(total(r.check.problems))}`],
    ['所要時間 (秒)', (r) => (r.elapsedMs / 1_000).toFixed(1)],
  ];
  return [
    `| 項目 | ${results.map((r) => SCENARIO_LABELS[r.scenario]).join(' | ')} |`,
    `|---|${results.map(() => '---').join('|')}|`,
    ...rows.map(([label, cell]) => `| ${label} | ${results.map(cell).join(' | ')} |`),
  ];
}

function checkLine(r: ScenarioResult): string {
  const verdict = r.check.ok ? '通過' : `**不合格** ${JSON.stringify(r.check.problems)} ${r.check.examples.join('、')}`;
  return `正しさの検査 (${r.scenario}): ${verdict} (${int(r.check.records)} セッション、${int(r.check.envelopes)} envelope)`;
}

function recoveryCell({ recovery }: ScenarioResult): string {
  if (!recovery) return '—';
  const { onlineEvent, scheduledRetry } = recovery;
  return [
    `online イベント (${int(onlineEvent.sessions)} 人): ${percentiles(onlineEvent.catchUpMs)}`,
    `予約した再送 (${int(scheduledRetry.sessions)} 人): ${percentiles(scheduledRetry.catchUpMs)}`,
  ].join('<br>');
}

const int = (n: number) => n.toLocaleString('en-US');
const percent = (ratio: number) => `${(ratio * 100).toFixed(2)}%`;
const failures = (f: KvFailureCount) => `${int(f.rateLimited)} / ${int(f.injected)}`;
const total = (counts: Partial<Record<string, number>>) =>
  Object.values(counts).reduce<number>((n, c) => n + (c ?? 0), 0);
const rate = (r: ScenarioResult) => r.requests.respondedPerSecond?.toFixed(1) ?? '—';

function percentiles({ p50, p95, p99, max }: Percentiles): string {
  return [p50, p95, p99, max].map((v) => (v === null ? '—' : int(Math.round(v)))).join(' / ');
}

function outcomes(counts: Record<string, number>): string {
  return (
    Object.entries(counts)
      .filter(([, n]) => n > 0)
      .map(([name, n]) => `${name}: ${int(n)}`)
      .join('、') || '—'
  );
}
