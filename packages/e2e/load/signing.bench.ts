/**
 * 署名の負荷の測定の入口 (#1013)。`npm run bench:signing -w @typedcode/e2e -- --help`
 *
 * 公開環境にも手元のサーバにも送信しない。手順と結果の読み方は packages/workers/docs/load.md。
 * 終了コード: 0 = 測定できて検査も通った / 1 = 署名か連鎖が崩れた / 2 = 引数の誤り。
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseCliArgs, USAGE, UsageError } from './benchConfig.js';
import { hostInfo, loadAverage } from './hostProbe.js';
import { formatReport, type BenchReport } from './report.js';
import { runScenario, type ScenarioResult } from './runScenario.js';

/** `npm run -w` は cwd をパッケージに移す。`--out` は打った場所からの相対パスとして読む */
const invokedFrom = process.env.INIT_CWD ?? process.cwd();

async function main(argv: string[]): Promise<number> {
  if (argv.includes('--help')) {
    console.log(USAGE);
    return 0;
  }
  const { config, scenarios, out } = parseCliArgs(argv);

  const startedAt = new Date().toISOString();
  const loadAverageAtStart = loadAverage();
  const results: ScenarioResult[] = [];
  for (const scenario of scenarios) {
    console.error(`[bench:signing] ${scenario}: ${config.sessions} セッションを測っています…`);
    results.push(await runScenario(scenario, config));
  }
  const report: BenchReport = {
    startedAt,
    finishedAt: new Date().toISOString(),
    host: {
      ...hostInfo(),
      loadAverageAtStart,
      loadAverageAtEnd: loadAverage(),
      uvThreadpoolSize: process.env.UV_THREADPOOL_SIZE ?? '既定 (4)',
    },
    config,
    results,
  };

  console.log(formatReport(report));
  if (out) {
    const path = resolve(invokedFrom, out);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
    console.error(`[bench:signing] JSON: ${path}`);
  }
  return results.every((r) => r.check.ok) ? 0 : 1;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  console.error(`${error.message}\n\n${USAGE}`);
  process.exitCode = 2;
}
