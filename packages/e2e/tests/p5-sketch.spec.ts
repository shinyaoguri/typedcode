import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, expect, type FrameLocator, type Page } from '@playwright/test';
import { EditorApp, readAllProofEvents } from './helpers/app.js';
import { loadExamFixture } from './helpers/examFixture.js';
import { waitDialogOpen } from './helpers/scenario.js';
import { runVerifyCli } from './helpers/verifyCli.js';
import { proofNames, VerifyWebApp } from './helpers/verifyWeb.js';

/**
 * p5.js のスケッチの実行 (#1295 / ADR-0706)。描画は sandbox の iframe (runner のページ `/runner/p5/`) の中で動く。
 *
 * - 自由利用の言語の一覧で選べて、描画・マウス・キー・スライダーが動く。再実行してもキャンバスは 1 つ
 * - 停止・再実行・描画を閉じる・パネルを閉じる・言語の変更・タブを閉じるのどれでも iframe が外れ、開始 1 件と
 *   `aborted` 1 件が記録される。止めた後は出力が進まない
 * - 同期の無限ループの最中も親は編集・保存・停止ができ、止めた後にすぐ再実行できる
 * - スケッチから親の DOM・保存領域・ネットワークに届かない
 * - 描画中の例外と Promise の拒否は `failure`、出力の上限は `error` で止まり、親の記録は続く
 * - p5 本体は p5.js を実行するまで取得しない
 *
 * 判定は状態契約 (`#drawing-panel[data-drawing-state]`・`#xterm-container[data-exec-*]`) と、スケッチ自身が出した
 * 英数字の行で行う。
 */

// 同期の無限ループで親が止まらないのは、Chromium が sandbox の iframe を別プロセスで動かすから。既定の headless shell は
// プロセスを分けないので、実際の Chrome と同じ構成の新しい headless を使う (CI は `playwright install chromium` で両方入る)
//
// trace の DOM の写しは、操作のたびにすべての iframe の中で評価する。無限ループの iframe では返らず、親が固まったように見えるので取らない
test.use({ channel: 'chromium', trace: { mode: 'retain-on-failure', snapshots: false } });

const TERMINAL = '#xterm-container';

async function withWatchdog<T>(label: string, ms: number, action: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watchdog = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`watchdog: "${label}" did not finish within ${ms}ms (page hung?)`)), ms);
  });
  try {
    return await Promise.race([action(), watchdog]);
  } finally {
    clearTimeout(timer);
  }
}

async function replaceCode(app: EditorApp, code: string): Promise<void> {
  await app.focusEditor();
  await app.page.keyboard.press('Control+A');
  await app.page.keyboard.press('Delete');
  await app.injectCodeBlock(code);
}

async function openSketch(page: Page, code: string): Promise<EditorApp> {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('p5js');
  await replaceCode(app, code);
  return app;
}

/** 実行を押し、`run` 番目の run が始まって iframe が見えるまで待つ */
async function start(page: Page, run: number): Promise<void> {
  await page.locator('#run-code-btn').click();
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-exec-run', String(run));
}

async function expectOutcome(page: Page, run: number, outcome: string): Promise<void> {
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-exec-state', 'idle', { timeout: 30_000 });
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-exec-run', String(run));
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-exec-outcome', outcome);
  await expect(page.locator('#drawing-panel')).toHaveAttribute('data-drawing-state', 'idle');
  await expect(page.locator('iframe[data-code-runner]')).toHaveCount(0);
}

function terminalText(page: Page): Promise<string> {
  return page
    .locator(`${TERMINAL} .xterm-rows`)
    .evaluate((el) => Array.from(el.children, (row) => (row.textContent ?? '').replace(/\u00a0/g, ' ')).join('\n'));
}

async function expectOutput(page: Page, text: string | RegExp): Promise<void> {
  const matcher = expect.poll(() => terminalText(page), { timeout: 30_000 });
  if (typeof text === 'string') await matcher.toContain(text);
  else await matcher.toMatch(text);
}

const stage = (page: Page): FrameLocator => page.frameLocator('#drawing-panel iframe');

/** export した proof の codeExecution を [phase, language, outcome] で読む */
async function exportedRuns(app: EditorApp): Promise<{ zipPath: string; runs: (string | undefined)[][] }> {
  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();
  const events = [...(await readAllProofEvents(zipPath)).values()].flat();
  const runs = events
    .filter((e) => e.type === 'codeExecution')
    .map((e) => {
      const data = e.data as { phase: string; language: string; outcome?: string };
      return [data.phase, data.language, data.outcome];
    });
  return { zipPath, runs };
}

const STARTED = ['start', 'p5js', undefined];
const ended = (outcome: string) => ['result', 'p5js', outcome];

/** casual の session DB に append 済みの、タブの codeExecution (開始は `start`、結果は outcome) */
function storedRuns(page: Page, tabId: string): Promise<string[]> {
  return page.evaluate(
    (tabId) =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('typedcode-session');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const req = db.transaction(['events'], 'readonly').objectStore('events').index('tabId').getAll(tabId);
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            db.close();
            const rows = req.result as {
              eventIndex: number;
              eventData: { type: string; data?: { outcome?: string } };
            }[];
            resolve(
              rows
                .sort((a, b) => a.eventIndex - b.eventIndex)
                .filter((r) => r.eventData.type === 'codeExecution')
                .map((r) => r.eventData.data?.outcome ?? 'start')
            );
          };
        };
      }),
    tabId
  );
}

/** 描画の回数と入力を出力で知らせるスケッチ */
const INTERACTIVE = [
  'let slider;',
  'let last;',
  'function setup() {',
  '  createCanvas(200, 120);',
  '  slider = createSlider(0, 10, 3);',
  '  console.log("SETUP");',
  '}',
  'function draw() {',
  '  background(220);',
  '  circle(frameCount % width, 60, 20);',
  '  if (frameCount === 30) console.log("FRAME30");',
  '  if (slider.value() !== last) { last = slider.value(); console.log("SLIDER" + last); }',
  '}',
  'function mousePressed() { if (mouseY < 120) console.log("MOUSE" + (mouseX > 100 ? "R" : "L")); }',
  'function keyPressed() { if (key === "a") console.log("KEY" + key); }',
  '',
].join('\n');

test('p5.js を選んで sketch だけで描画・マウス・キー・スライダーが動き、証明が検証を通って言語が p5.js と表示される', async ({
  page,
}) => {
  const p5Requests: string[] = [];
  page.on('request', (request) => {
    if (/\/p5-[\d.]+\.min\.js$/.test(new URL(request.url()).pathname)) p5Requests.push(request.url());
  });
  const app = await openSketch(page, INTERACTIVE);
  await expect(page.locator('#language-selector option[value="p5js"]')).toHaveText('p5.js');
  expect(p5Requests, 'p5 is not fetched before a sketch runs').toEqual([]);

  await start(page, 1);
  await expect(page.locator('#drawing-panel')).toHaveAttribute('data-drawing-state', 'running');
  await expect(page.locator('#drawing-panel iframe')).toHaveAttribute('sandbox', 'allow-scripts');
  await expectOutput(page, 'FRAME30');
  expect(p5Requests).toHaveLength(1);

  const canvas = stage(page).locator('canvas');
  await canvas.click({ position: { x: 150, y: 60 } });
  await expectOutput(page, 'MOUSER');
  await page.keyboard.press('a');
  await expectOutput(page, 'KEYa');
  await stage(page).locator('input[type="range"]').press('ArrowRight');
  await expectOutput(page, 'SLIDER4');

  // 描いている最中の再実行: 前の run を止めて最初から始まり、キャンバスとスライダーは 1 つずつ
  await start(page, 2);
  await expectOutput(page, 'FRAME30');
  const rerun = await terminalText(page);
  expect(rerun).toContain('SLIDER3');
  expect(rerun).not.toMatch(/SLIDER4|MOUSE|KEY/);
  await expect(page.locator('iframe[data-code-runner]')).toHaveCount(1);
  await expect(canvas).toHaveCount(1);
  await expect(stage(page).locator('input[type="range"]')).toHaveCount(1);
  await canvas.click({ position: { x: 50, y: 60 } });
  await expectOutput(page, 'MOUSEL');
  expect((await terminalText(page)).match(/MOUSE/g)).toHaveLength(1);

  await page.locator('#stop-code-btn').click();
  await expectOutcome(page, 2, 'aborted');

  const { zipPath, runs } = await exportedRuns(app);
  expect(runs).toEqual([STARTED, ended('aborted'), STARTED, ended('aborted')]);
  const cli = runVerifyCli(zipPath, ['--mode', 'fast']);
  expect(cli.passed, cli.stdout + cli.stderr).toBe(true);
  expect(cli.stdout).toMatch(/Language:\s+p5\.js/);

  const verify = new VerifyWebApp(page);
  await verify.open();
  await verify.load([zipPath]);
  const [proof] = await proofNames(zipPath);
  const verdict = await verify.readVerdict(proof!);
  // fast モードは PoSW を再計算しないので partial が最良
  expect(verdict.integrity).toBe('partial');
  expect(verdict.level).not.toBe('failed');
  const history = page.locator('#spec-language-history .language-history-item[data-language="p5js"]');
  await expect(history.first()).toContainText('p5.js');
});

const TICKS = [
  'const id = Math.random().toString(36).slice(2, 8).padEnd(6, "0");',
  'setInterval(() => console.log("T" + id), 50);',
  'function draw() { if (frameCount % 5 === 0) console.log("D" + id); }',
  '',
].join('\n');

test('停止・描画を閉じる・パネルを閉じる・言語の変更・タブを閉じるのどれでもスケッチが終わり、出力が進まず aborted が 1 件ずつ記録される', async ({
  page,
}) => {
  const app = await openSketch(page, TICKS);
  const stops: [string, () => Promise<unknown>][] = [
    ['stop button', () => page.locator('#stop-code-btn').click()],
    ['close the drawing', () => page.locator('#drawing-panel [data-action="close"]').click()],
    ['close the terminal panel', () => page.locator('#close-terminal-btn').click()],
    ['change the language', () => app.setLanguage('javascript')],
  ];
  let run = 0;
  for (const [label, stop] of stops) {
    await test.step(label, async () => {
      await start(page, ++run);
      await expectOutput(page, /T\w{6}[\s\S]*D\w{6}/);
      await stop();
      await expectOutcome(page, run, 'aborted');
      // xterm は次のフレームで描き、パネルの高さも変わるので、落ち着いてから比べる
      await page.waitForTimeout(500);
      const stopped = await terminalText(page);
      await page.waitForTimeout(500);
      expect(await terminalText(page)).toBe(stopped);
    });
  }
  const { runs } = await exportedRuns(app);
  expect(runs).toEqual(stops.flatMap(() => [STARTED, ended('aborted')]));

  // 閉じるタブの run は、閉じる前にそのタブへ aborted を記録する
  await app.setLanguage('p5js');
  await start(page, ++run);
  await expectOutput(page, /T\w{6}/);
  await app.addTab();
  const sketchTab = (await app.tabs())[0]!;
  await app.requestCloseTab(sketchTab.id);
  await app.answerCloseTab('confirm');
  await expectOutcome(page, run, 'aborted');
  await expect.poll(async () => (await app.tabs()).length).toBe(1);
  await expect.poll(async () => (await storedRuns(page, sketchTab.id)).slice(-2)).toEqual(['start', 'aborted']);
});

test('同期の無限ループの最中も編集・保存・停止ができ、止めた後にすぐ再実行できる', async ({ page }) => {
  const app = await openSketch(
    page,
    'function setup() { createCanvas(100, 100); setTimeout(() => { for (;;) {} }, 500); }\nfunction draw() {}\n'
  );
  await start(page, 1);
  await expect(stage(page).locator('canvas')).toBeVisible();
  await page.waitForTimeout(1_500);

  const before = await app.eventCount();
  await withWatchdog('type while the sketch loops', 10_000, () => app.typeCode('// typing'));
  await withWatchdog('the edit is recorded and saved', 20_000, async () => {
    await expect.poll(() => app.eventCount(), { timeout: 10_000 }).toBeGreaterThan(before);
    await app.waitForSynced();
  });
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-exec-state', 'running');
  await withWatchdog('stop the loop', 10_000, () => page.locator('#stop-code-btn').click());
  await expectOutcome(page, 1, 'aborted');

  // 固まったプロセスが残ると、次の iframe が起動しない (runner の ready 待ちの 10 秒を超えて error になる)
  await replaceCode(app, 'function draw() { if (frameCount === 5) console.log("AGAIN"); }\n');
  await start(page, 2);
  await expectOutput(page, 'AGAIN');
});

test('スケッチから親の DOM・保存領域・ネットワークに届かない', async ({ page }) => {
  // 通信の有無は、何でも許す外のサーバへの接続の数で見る (ブラウザの request イベントは、CSP が送る前に止めた要求でも出る)
  let connections = 0;
  const server = createServer((_, response) => {
    response.writeHead(200, {
      'access-control-allow-origin': '*',
      'cross-origin-resource-policy': 'cross-origin',
      'content-type': 'image/svg+xml',
    });
    response.end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
  });
  server.on('connection', () => connections++);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const outside = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const probes: [string, string][] = [
    ['dom', 'parent.document.title = "pwned";'],
    ['ls', 'localStorage.setItem("pwned", "1");'],
    [
      'idb',
      'await new Promise((res, rej) => { const r = indexedDB.open("pwned"); r.onsuccess = res; r.onerror = rej; });',
    ],
    ['fetch', `await fetch("http://${outside}/");`],
    [
      'xhr',
      `await new Promise((res, rej) => { const x = new XMLHttpRequest(); x.onload = res; x.onerror = rej; x.open("GET", "http://${outside}/"); x.send(); });`,
    ],
    [
      'ws',
      `await new Promise((res, rej) => { const w = new WebSocket("ws://${outside}/"); w.onopen = res; w.onerror = rej; });`,
    ],
    [
      'img',
      `await new Promise((res, rej) => { const i = new Image(); i.onload = res; i.onerror = rej; i.src = "http://${outside}/i.svg"; });`,
    ],
    [
      'script',
      `await new Promise((res, rej) => { const s = document.createElement("script"); s.onload = res; s.onerror = rej; s.src = "http://${outside}/s.js"; document.body.append(s); });`,
    ],
    [
      'rtc',
      'const c = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:9" }] }); c.createDataChannel("x"); await c.setLocalDescription(await c.createOffer()); await new Promise((res, rej) => { c.onicecandidate = (e) => e.candidate && res(); setTimeout(rej, 1500); });',
    ],
  ];
  const app = await openSketch(
    page,
    [
      'const out = [];',
      'const probe = async (name, fn) => {',
      '  try { await fn(); out.push(name + ":open"); } catch (e) { out.push(name + ":blocked"); }',
      '};',
      '(async () => {',
      ...probes.map(([name, body]) => `  await probe("${name}", async () => { ${body} });`),
      '  for (const line of out) console.log(line);',
      '  console.log("PROBED");',
      '})();',
      'function draw() {}',
      '',
    ].join('\n')
  );
  await start(page, 1);
  await expectOutput(page, 'PROBED');
  const text = await terminalText(page);
  expect(
    probes.map(([name]) => name).filter((name) => !text.includes(`${name}:blocked`)),
    text
  ).toEqual([]);
  expect(connections).toBe(0);
  server.close();
  expect(await page.title()).not.toBe('pwned');
  expect(await page.evaluate(() => localStorage.getItem('pwned'))).toBeNull();
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await app.typeCode('x');
  await app.expectConsistent();
});

test('描画中の例外・Promise の拒否・構文エラーは画面に出て failure、出力の上限は error で止まり、親の記録と検証は続く', async ({
  page,
}) => {
  const app = await openSketch(page, '');
  const cases: { code: string; output: string; outcome: string }[] = [
    {
      code: 'function draw() {\n  if (frameCount === 10) {\n    missing();\n  }\n}\n',
      output: 'ReferenceError: missing is not defined (at line 3, column 5)',
      outcome: 'failure',
    },
    {
      code: 'function setup() {\n  Promise.reject(new Error("later"));\n}\nfunction draw() {}\n',
      output: 'Error: later (at line 2, column 18)',
      outcome: 'failure',
    },
    { code: 'function draw() {\n  let = ;\n}\n', output: 'SyntaxError:', outcome: 'failure' },
  ];
  let run = 0;
  for (const { code, output, outcome } of cases) {
    await replaceCode(app, code);
    await start(page, ++run);
    await expectOutcome(page, run, outcome);
    await expectOutput(page, output);
  }
  await page.evaluate(() => {
    (window as unknown as { __tcExecLimits?: unknown }).__tcExecLimits = { outputBudgetChars: 2_000 };
  });
  await replaceCode(app, 'function draw() { console.log("x".repeat(100)); }\n');
  await start(page, ++run);
  await expectOutcome(page, run, 'error');

  await app.typeCode('// after');
  await app.expectConsistent();
  const { zipPath, runs } = await exportedRuns(app);
  expect(runs).toEqual([...cases.map((c) => c.outcome), 'error'].flatMap((outcome) => [STARTED, ended(outcome)]));
  const cli = runVerifyCli(zipPath, ['--mode', 'fast']);
  expect(cli.passed, cli.stdout + cli.stderr).toBe(true);
});

test('復元した p5.js のタブを自由利用で実行できる', async ({ page }) => {
  const app = await openSketch(page, 'function draw() { if (frameCount === 5) console.log("RESTORED"); }\n');
  await app.waitForSynced();
  await app.reloadAndResume();
  expect((await app.tabs())[0]?.language).toBe('p5js');
  await expect(page.locator('#language-selector')).toHaveValue('p5js');
  await start(page, 1);
  await expectOutput(page, 'RESTORED');
});

for (const mode of ['class', 'assignment', 'exam'] as const) {
  test(`${mode} では p5.js の選択肢が出ず、値を直接変えてもタブの言語は変わらない`, async ({ page }) => {
    const app = new EditorApp(page);
    if (mode === 'exam') {
      const fixture = loadExamFixture();
      if (!fixture) throw new Error('exam fixture is missing: run `npm run setup -w @typedcode/e2e`');
      await app.openExam(fixture.packagePath);
      await app.unlockExam(fixture.code);
    } else {
      await app.openModeFresh(mode, {
        waitReady: false,
        ...(mode === 'class' ? { screenShare: 'optOut' as const } : {}),
      });
      await waitDialogOpen(app, 'welcome');
      await page.locator('#welcome-new-file').click();
    }
    await expect.poll(async () => (await app.tabs()).length).toBeGreaterThan(0);
    const option = page.locator('#language-selector option[value="p5js"]');
    await expect(option).toBeDisabled();
    await expect(option).toHaveJSProperty('hidden', true);

    await page.locator('#language-selector').evaluate((el: HTMLSelectElement) => {
      el.querySelector<HTMLOptionElement>('option[value="p5js"]')!.disabled = false;
      el.value = 'p5js';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await expect(page.locator('#language-selector')).toHaveValue('c');
    expect((await app.tabs())[0]?.language).toBe('c');
  });
}
