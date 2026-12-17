/**
 * 終了の見張り (exit-watch.mjs) に段階を知らせる Playwright のレポーター (#1068)。
 *
 * 見張りが `E2E_EXIT_WATCH_FILE` を渡したときだけ、playwright.config.ts / playwright.build.config.ts の reporter の
 * **先頭**に入る。Playwright 1.65 はレポーターの onEnd を並びの順に 1 つずつ待ってから、onExit を同じ順に呼ぶ。
 * 先頭に置くと、onEnd は他のレポーターの onEnd より前 (テストと Web サーバの片付けは済んでいる) に、onExit は
 * 全レポーターの onEnd (json と .last-run.json の書き込みを含む) が返った後に呼ばれるので、記録の有無で
 * 「他のレポーターの途中」と「レポーターの後」を分けられる。
 *
 * 書き込みは同期 (`appendFileSync`)。非同期の fs は libuv のスレッドプールを通るので、プールが詰まっていると
 * 記録そのものが書けなくなる。記録に失敗してもテストの結果は変えない。
 */

import { appendFileSync } from 'node:fs';
import { countResources, DEFAULT_HEARTBEAT_MS, HEARTBEAT_ENV, WATCH_FILE_ENV } from './exit-watch.mjs';

/** @implements {import('@playwright/test/reporter').Reporter} */
export default class ExitWatchReporter {
  #file = process.env[WATCH_FILE_ENV];
  #heartbeatMs = Number(process.env[HEARTBEAT_ENV]) || DEFAULT_HEARTBEAT_MS;

  /**
   * @param {string} phase
   * @param {Record<string, unknown>} [extra]
   */
  #write(phase, extra = {}) {
    if (!this.#file) return;
    const record = {
      phase,
      atMs: Date.now(),
      pid: process.pid,
      resources: countResources(process.getActiveResourcesInfo()),
      ...extra,
    };
    try {
      appendFileSync(this.#file, `${JSON.stringify(record)}\n`);
    } catch {
      // 記録できなくても、テストの結果と終了は変えない
    }
  }

  printsToStdio() {
    return false;
  }

  /** @param {import('@playwright/test/reporter').FullResult} result */
  onEnd(result) {
    this.#write('end', { status: result.status });
    // イベントループが回っている間だけ書かれる。unref なので、これが終了を引き止めることはない
    setInterval(() => this.#write('heartbeat'), this.#heartbeatMs).unref();
    process.once('exit', (code) => this.#write('process-exit', { exitCode: code }));
  }

  onExit() {
    this.#write('exit');
  }
}
