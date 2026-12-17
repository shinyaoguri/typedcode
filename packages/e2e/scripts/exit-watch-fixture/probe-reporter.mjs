/**
 * 見張りのレポーターの後ろに置く手先 (#1068)。onEnd / onExit が呼ばれたことを同じファイルに `probe-end` /
 * `probe-exit` として書き、Playwright がレポーターをどの順に呼ぶかを exit-watch.test.mjs が確かめる。
 * `EXIT_WATCH_FIXTURE_HANG=on-end` のときは onEnd が返らない (イベントループは生きたまま。書き込みが返らない形)。
 */
import { appendFileSync } from 'node:fs';

export default class ProbeReporter {
  printsToStdio() {
    return false;
  }

  /** @param {string} phase */
  #write(phase) {
    const file = process.env.E2E_EXIT_WATCH_FILE;
    if (file) appendFileSync(file, `${JSON.stringify({ phase, atMs: Date.now() })}\n`);
  }

  onEnd() {
    this.#write('probe-end');
    if (process.env.EXIT_WATCH_FIXTURE_HANG === 'on-end') {
      return new Promise(() => {
        setInterval(() => {}, 1_000);
      });
    }
  }

  onExit() {
    this.#write('probe-exit');
  }
}
