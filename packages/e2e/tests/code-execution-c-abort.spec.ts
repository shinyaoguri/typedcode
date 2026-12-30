import { test, expect, type Page } from '@playwright/test';
import { EditorApp } from './helpers/app.js';
import {
  FIRST_RUN_TIMEOUT_MS,
  replaceCode,
  replaceLines,
  runAndWait,
  startRun,
  terminalText,
  waitOutcome,
} from './helpers/cExecution.js';

/**
 * 実物の clang のコンパイル中・利用者のプログラムの実行中に停止したときの nightly 検査 (#711 / #870)。
 *
 * C / C++ の実行系 (Wasmer の SDK・その worker pool・clang の wasm) は専用の Worker (`executors/c/clangWorker.ts`) の中で動き、
 * 停止はその Worker の `terminate()` で行う (Wasmer の `Process.kill()` は走っている wasm を止めない)。ここでは本物の
 * clang (Wasmer。ドライバの子プロセスの cc1 と wasm-ld は実行器が起こす = #573) で、次を確かめる:
 * - コンパイル中に停止すると aborted で終わり、利用者のプログラムは起動されない (出力も出ない)
 * - 停止直後の再実行が新しい Worker で成功し、停止した run の出力・結果が混ざらない
 * - 停止の後に、塞がった (応答しない) Wasmer の worker も、止めた run の Worker も残らない
 *
 * 画面の状態契約 (`data-exec-*`) とターミナルだけでは足りない所がある: controller は停止した run の出力を捨てるので、
 * executor が利用者のプログラムを起動したかはターミナルからは見えない。Worker の中は page から import できないので、
 * dev 限定のトレース `window.__tcClangTrace` (`ClangWorkerExecutor.ts`。packages/editor/docs/state-contract.md) を置き、
 * 代理が受け取った run ごとの進み具合・stdout・利用者のプログラムの起動 (`programStarted`)・結果と、Worker の生死を読む。
 *
 * コンパイル中に確実に止めるため、コンパイルに時間のかかるコード (マクロで 4^7 個の関数を生む。手元で約 40 秒) を使い、
 * 固定の sleep ではなく「run の進み具合が Compiling... に来た」と「Wasmer の worker が clang で塞がっている」を待ってから止める。
 * Wasmer の worker は Worker の中から起こす nested worker で、Playwright の `page.workers()` に並ぶ。
 *
 * clang の bundle を外部 (assets.typedcode.dev) から取るので PR ゲートには載せず `@nightly` にする
 * (playwright.config.ts の grepInvert。NIGHTLY=1 で含まれる)。重いコンパイルは C と C++ で同じマクロで作る
 * (標準ライブラリのヘッダの重さに頼らず、関数の数でコンパイルの長さを決める)。
 */

test.describe.configure({ timeout: 360_000 });

/** 実行されたら出る印。コンパイル中に止めた run の後に、これがどこにも出てはいけない (#711 の再現の文字列) */
const EXECUTED_MARK = 'EXECUTED_AFTER_COMPILE_ABORT';

/**
 * コンパイルに時間のかかるコード: F が 1 個の関数、L1..L7 がそれぞれ 4 倍にして 4^7 = 16384 個の関数を
 * コンパイルさせる (C は `-O0`、C++ は `-O2`。#710。時間は -O2 の頃の手元の clang 16 / Wasmer で約 40 秒、4^6 で約 10 秒。
 * 停止の検査はコンパイルの途中で止められれば足りるので、clang 22 で時間が変わっても長さは決め打ちしない)。
 * 外部リンケージなので最適化で消えない
 */
function slowToCompile(lang: 'c' | 'cpp'): string {
  const lines = [lang === 'c' ? '#include <stdio.h>' : '#include <cstdio>'];
  lines.push('#define F(n) int g##n(int x){int s=0;for(int i=0;i<x;i++){s+=(i*n)^(s>>3);if(s%7==n%7)s-=x;}return s;}');
  let prev = 'F';
  for (let level = 1; level <= 7; level++) {
    lines.push(`#define L${level}(n) ${prev}(n##0) ${prev}(n##1) ${prev}(n##2) ${prev}(n##3)`);
    prev = `L${level}`;
  }
  lines.push(`${prev}(1)`);
  lines.push(`int main() { ${lang === 'c' ? 'puts' : 'std::puts'}("${EXECUTED_MARK}"); return 0; }`);
  return `${lines.join('\n')}\n`;
}

/** `ClangWorkerExecutor.ts` の `ClangTraceRun` / `ClangTraceWorker` と同じ形 (dev 限定のトレース) */
interface TracedRun {
  id: number;
  workerId: number | null;
  progress: string[];
  stdout: string;
  programStarted: boolean;
  result: { outcome: string; exitCode: number } | { error: string } | null;
}

interface TracedWorker {
  id: number;
  state: 'initializing' | 'ready' | 'failed' | 'terminated';
}

interface ClangTrace {
  workers: TracedWorker[];
  runs: TracedRun[];
}

/** 代理がトレースを書く先を置く (置いた後に始めた run と起こした Worker が記録される) */
async function installClangTrace(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __tcClangTrace: ClangTrace }).__tcClangTrace = { workers: [], runs: [] };
  });
}

async function trace(page: Page): Promise<ClangTrace> {
  return page.evaluate(() => (window as unknown as { __tcClangTrace: ClangTrace }).__tcClangTrace);
}

/**
 * Wasmer の worker (clang の Worker の中の nested worker) のうち、1.5 秒以内に応答しない (clang などの wasm が同期的に
 * 走り続けて塞がっている) ものの数。何も走っていなければ 0 (手元の実測で、待機中の worker は応答する)
 */
async function busyWasmerWorkers(page: Page): Promise<number> {
  const workers = page.workers().filter((w) => /@wasmer\/sdk|wasmer|browser-worker/i.test(w.url()));
  const answers = await Promise.all(
    workers.map((w) =>
      Promise.race([
        w.evaluate(() => 'idle').catch(() => 'gone'),
        new Promise<string>((resolve) => setTimeout(() => resolve('busy'), 1_500)),
      ])
    )
  );
  return answers.filter((a) => a === 'busy').length;
}

/** まだ閉じていない、C / C++ の実行系の Worker と Wasmer の worker の数 (terminate した Worker は close で消える) */
function clangRuntimeWorkers(page: Page): number {
  return page.workers().filter((w) => /clangWorker|@wasmer\/sdk|wasmer|browser-worker/i.test(w.url())).length;
}

/** run を始め、進み具合が Compiling... に来て clang が worker を塞いでいる (= コンパイル中) ところで止める */
async function stopDuringCompile(page: Page): Promise<number> {
  const run = await startRun(page);
  await expect
    .poll(async () => (await trace(page)).runs.at(-1)?.progress ?? [], { timeout: FIRST_RUN_TIMEOUT_MS })
    .toContain('Compiling...');
  await expect.poll(() => busyWasmerWorkers(page), { timeout: 15_000 }).toBeGreaterThan(0);
  // まだコンパイル中 (executor の run が終わっていない・利用者のプログラムは起動していない)
  expect((await trace(page)).runs.at(-1)).toMatchObject({ result: null, programStarted: false });
  await page.locator('#stop-code-btn').click();
  return run;
}

for (const lang of ['c', 'cpp'] as const) {
  test(`${lang}: @nightly コンパイル中に停止すると利用者のプログラムを起動せずに aborted で終わり、直後の再実行が新しい Worker で古い run と混ざらずに成功する (#711)`, async ({
    page,
  }) => {
    const app = new EditorApp(page);
    await app.openCasualFresh();
    await app.setLanguage(lang);
    await installClangTrace(page);
    await replaceCode(app, slowToCompile(lang));

    const stopped = await stopDuringCompile(page);
    expect(await waitOutcome(page, stopped, 15_000)).toBe('aborted');
    // 代理の run も aborted で確定し、その Worker は terminate された。利用者のプログラムは起動されず、出力も届いていない
    const afterStop = await trace(page);
    expect(afterStop.runs[0]).toMatchObject({
      workerId: 1,
      stdout: '',
      programStarted: false,
      result: { outcome: 'aborted' },
    });
    expect(afterStop.workers).toEqual([expect.objectContaining({ id: 1, state: 'terminated' })]);
    expect(await terminalText(page)).not.toContain(EXECUTED_MARK);

    // 停止直後の再実行 (新しい Worker の初期化を挟む) が成功し、出力は新しい run のものだけ
    await replaceLines(
      app,
      lang === 'c'
        ? ['#include <stdio.h>', 'int main(void) {', '    printf("after-stop-%d\\n", 6 * 7);', '}']
        : ['#include <cstdio>', 'int main() {', '    std::printf("after-stop-%d\\n", 6 * 7);', '}']
    );
    const startedAt = Date.now();
    const outcome = await runAndWait(page, FIRST_RUN_TIMEOUT_MS);
    test.info().annotations.push({ type: 'rerun-after-stop-ms', description: String(Date.now() - startedAt) });
    expect(outcome, `terminal:\n${await terminalText(page)}`).toBe('success');
    await expect.poll(() => terminalText(page)).toContain('after-stop-42');
    expect(await terminalText(page)).not.toContain(EXECUTED_MARK);
    const { runs, workers } = await trace(page);
    // C の Run は gcc と ./main の 2 つに分かれる (#1628)。C++ は 1 つでコンパイルと実行をする
    expect(runs).toHaveLength(lang === 'c' ? 3 : 2);
    expect(runs[0]).toMatchObject({ workerId: 1, stdout: '', programStarted: false, result: { outcome: 'aborted' } });
    if (lang === 'c') expect(runs[1]).toMatchObject({ workerId: 2, stdout: '', programStarted: false });
    expect(runs.at(-1)).toMatchObject({
      workerId: 2,
      stdout: 'after-stop-42\n',
      programStarted: true,
      result: { outcome: 'success' },
    });
    expect(workers.map((w) => [w.id, w.state])).toEqual([
      [1, 'terminated'],
      [2, 'ready'],
    ]);
  });
}

/**
 * #711 の受け入れ条件「停止したプロセスが残らない」: Worker ごと terminate するので、停止したコンパイラ (clang の wasm) は
 * 走り続けず、Wasmer の worker も止めた run の Worker も閉じる。Worker に入れる前は、`Process.kill()` が compile の `wait()` を
 * すぐに返しても、clang の wasm は worker の上で本来のコンパイルの終わり (手元で約 30 秒後) まで worker 2 本を塞いでいた
 * (この検査は `test.fail()` で固定していた)
 */
test('c: @nightly コンパイル中に停止すると、10 秒以内に clang の worker が空き、停止したコンパイラが走り続けない (#711)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('c');
  await installClangTrace(page);
  await replaceCode(app, slowToCompile('c'));

  const stopped = await stopDuringCompile(page);
  expect(await waitOutcome(page, stopped, 15_000)).toBe('aborted');
  await expect.poll(() => busyWasmerWorkers(page), { timeout: 10_000 }).toBe(0);
  await expect.poll(() => clangRuntimeWorkers(page), { timeout: 10_000 }).toBe(0);
});

/**
 * 利用者の無限ループも同じ: 停止で exit 137 の aborted になり、ループを回していた worker は残らない。
 * Worker に入れる前は、止めるたびに worker が 1 本ずつ塞がったまま残り、繰り返すと CPU を使い切った (#711 の計測)
 */
test('c: @nightly 無限ループのプログラムを止めると、ループを回していた worker が残らず、続けて実行できる (#711)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('c');
  await installClangTrace(page);
  await replaceLines(app, [
    '#include <stdio.h>',
    'int main(void) {',
    '    puts("LOOP_START");',
    '    volatile unsigned long x = 0;',
    '    for (;;) x++;',
    '}',
  ]);

  for (let round = 1; round <= 2; round++) {
    const run = await startRun(page);
    await expect
      .poll(async () => (await trace(page)).runs.at(-1)?.programStarted ?? false, { timeout: FIRST_RUN_TIMEOUT_MS })
      .toBe(true);
    await expect.poll(() => terminalText(page)).toContain('LOOP_START');
    await expect.poll(() => busyWasmerWorkers(page), { timeout: 15_000 }).toBeGreaterThan(0);
    await page.locator('#stop-code-btn').click();
    expect(await waitOutcome(page, run, 15_000)).toBe('aborted');
    expect((await trace(page)).runs.at(-1)?.result).toMatchObject({ outcome: 'aborted', exitCode: 137 });
    await expect.poll(() => busyWasmerWorkers(page), { timeout: 10_000 }).toBe(0);
    await expect.poll(() => clangRuntimeWorkers(page), { timeout: 10_000 }).toBe(0);
  }
  expect((await trace(page)).workers.map((w) => w.state)).toEqual(['terminated', 'terminated']);
});
