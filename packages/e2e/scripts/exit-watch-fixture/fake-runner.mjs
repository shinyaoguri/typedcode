/**
 * exit-watch.test.mjs が見張りの子として起こす、Playwright のランナーの代わり (#1068)。本物のレポーター
 * (../exit-watch-reporter.mjs) で段階を書き、`argv[2]` の終わり方をする:
 *   - `pass` / `fail`: onEnd → onExit の後、0 / 1 で終わる
 *   - `no-end`: 段階を書かずに 3 で終わる (config の読み込みに失敗したときなど)
 *   - `trap-term`: 段階を書かずに待ち、SIGTERM を受けたら 42 で終わる (見張りがシグナルを子へ渡すこと)
 *   - `drain`: onEnd → onExit の後、`process.exit` を呼ばずにイベントループが空になって終わる (記録のタイマーが引き止めないこと)
 *   - `loop-alive`: onEnd → onExit の後、イベントループを生かしたまま終わらない (返らない await の形)
 *   - `main-blocked`: onEnd の後、主スレッドを止めて終わらない (同期の処理か syscall で止まった形)
 */

import ExitWatchReporter from '../exit-watch-reporter.mjs';

const mode = process.argv[2];
console.log(`fake-runner pid=${process.pid} mode=${mode}`);
if (mode === 'no-end') process.exit(3);
if (mode === 'trap-term') {
  process.on('SIGTERM', () => process.exit(42));
  // 受け口を付けてから名乗り直す (テストはこの行を待ってから送る)
  console.log('fake-runner trapping SIGTERM');
  await new Promise(() => setInterval(() => {}, 1_000));
}

const reporter = new ExitWatchReporter();
reporter.onEnd({ status: mode === 'fail' ? 'failed' : 'passed', startTime: new Date(), duration: 0 });
if (mode === 'main-blocked') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
reporter.onExit();
if (mode === 'pass') process.exit(0);
if (mode === 'fail') process.exit(1);
if (mode === 'loop-alive') setInterval(() => {}, 1_000);
