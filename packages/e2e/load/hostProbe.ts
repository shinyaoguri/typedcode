/**
 * 手元の計算機の条件と、測定中の混み具合 (#1013)。
 *
 * 全セッションと Worker のハンドラが 1 つの Node プロセスに同居するので、計算機が詰まると、KV や再送ではなく
 * 計算機の都合で往復が伸びる。イベントループの遅れと load average を添えて、それを結果から読めるようにする。
 */

import { execFileSync } from 'node:child_process';
import { cpus, loadavg, release, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import { summarize, type Percentiles } from './percentiles.js';

export interface HostInfo {
  node: string;
  os: string;
  cpu: string;
  logicalCpus: number;
  memoryGiB: number;
  commit: string;
}

export function hostInfo(): HostInfo {
  return {
    node: process.version,
    os: `${process.platform} ${release()} ${process.arch}`,
    cpu: cpus()[0]?.model ?? 'unknown',
    logicalCpus: cpus().length,
    memoryGiB: Math.round(totalmem() / 2 ** 30),
    commit: gitCommit(),
  };
}

/** 測った commit。作業ツリーに未コミットの変更があれば `+dirty` を付ける */
function gitCommit(): string {
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: import.meta.dirname,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  try {
    const dirty = git('status', '--porcelain', '--untracked-files=no') !== '';
    return `${git('rev-parse', 'HEAD')}${dirty ? '+dirty' : ''}`;
  } catch {
    return 'unknown';
  }
}

/** 1・5・15 分の load average (小数 2 桁) */
export function loadAverage(): number[] {
  return loadavg().map((v) => Math.round(v * 100) / 100);
}

export interface LoopLag {
  /** タイマーが予定より遅れた時間 (ms) */
  lagMs: Percentiles;
  /** メインスレッドが動いていた時間の割合 (1 に近いほど計算機の限界) */
  utilization: number;
}

const LAG_SAMPLE_MS = 20;

/** 一定間隔のタイマーが予定からどれだけ遅れるかを測り続ける。戻り値を呼ぶと止めて集計する */
export function watchEventLoop(): () => LoopLag {
  const samples: number[] = [];
  const utilizationAtStart = performance.eventLoopUtilization();
  let previous = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    samples.push(Math.max(0, now - previous - LAG_SAMPLE_MS));
    previous = now;
  }, LAG_SAMPLE_MS);
  return () => {
    clearInterval(timer);
    return {
      lagMs: summarize(samples),
      utilization: performance.eventLoopUtilization(utilizationAtStart).utilization,
    };
  };
}
