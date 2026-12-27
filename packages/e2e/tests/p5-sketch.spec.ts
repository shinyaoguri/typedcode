import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, expect, type FrameLocator, type Page } from '@playwright/test';
import { EditorApp, listZipEntries, readAllProofEvents, readZipEntryText } from './helpers/app.js';
import { loadExamFixture } from './helpers/examFixture.js';
import { showTerminal } from './helpers/runArgs.js';
import { type PickedFile, setRunFiles, textFile } from './helpers/runFiles.js';
import { waitDialogOpen } from './helpers/scenario.js';
import { ORANGE_PNG, SAVE_IMAGE_BUTTON, saveSketchImage } from './helpers/sketchImage.js';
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
 * - 描画中の例外 (p5 の関数の中で投げられたものも。#1318) と Promise の拒否は `failure`、出力の上限は `error` で止まり、親の記録は続く
 * - p5 本体は p5.js を実行するまで取得しない
 * - 自由利用の入力ファイル (#705) を、`loadImage` と `loadJSON` で名前から読める (#1296)。中身と名前は証明に入らない。
 *   実行中に一覧を変えても効くのは次の実行からで、読めなければ名前と理由を出して `failure` で止まり、直せばまた動く
 * - 「画像を保存」で canvas の PNG が取れ (寸法は実際の画素)、`saveCanvas()` と `save()` は案内を 1 回だけ出して続く。無限ループで
 *   返事が来なければ期限で諦め、スケッチは止めない (#1297)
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
  expect(verdict.integrity).toBe('proven');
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
  await app.closeTab(sketchTab.id);
  await expectOutcome(page, run, 'aborted');
  await expect.poll(async () => (await app.tabs()).length).toBe(1);
  await expect.poll(async () => (await storedRuns(page, sketchTab.id)).slice(-2)).toEqual(['start', 'aborted']);
});

test('同期の無限ループの最中も編集・保存・停止ができ、画像の保存は期限で諦め、止めた後にすぐ再実行できる', async ({
  page,
}) => {
  const app = await openSketch(
    page,
    'function setup() { createCanvas(100, 100); }\nfunction draw() {}\nfunction hang() { for (;;) {} }\n'
  );
  await page.evaluate(() => {
    (window as unknown as { __tcExecLimits?: unknown }).__tcExecLimits = { imageTimeoutMs: 1_500 };
  });
  await start(page, 1);
  await expect(stage(page).locator('canvas')).toBeVisible();
  // 固まった iframe の中は見られないので、canvas が見えてから固める (時間で固めると、負荷が高いときに先を越される。#1543)
  await stage(page)
    .locator('canvas')
    .evaluate(() => {
      setTimeout((window as unknown as { hang: () => void }).hang);
    });

  const before = await app.eventCount();
  await withWatchdog('type while the sketch loops', 10_000, () => app.typeCode('// typing'));
  await withWatchdog('the edit is recorded and saved', 20_000, async () => {
    await expect.poll(() => app.eventCount(), { timeout: 10_000 }).toBeGreaterThan(before);
    await app.waitForSynced();
  });
  await withWatchdog('give up on the image', 10_000, async () => {
    await page.locator(SAVE_IMAGE_BUTTON).click();
    await expect(page.locator(SAVE_IMAGE_BUTTON)).toHaveAttribute('data-save-state', 'saving');
    await expect(page.locator('#block-notification')).toHaveAttribute('data-notice', 'sketch-image-failed');
    await expect(page.locator(SAVE_IMAGE_BUTTON)).toHaveAttribute('data-save-state', 'idle');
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
    {
      // p5 の関数の中で投げられた例外 (#1318)。理由と、p5 を呼んだコードの行を出す
      code: 'function draw() {\n  background(220);\n  image(undefined, 0, 0);\n}\n',
      output: "TypeError: Cannot read properties of undefined (reading 'width') (at line 3, column 3)",
      outcome: 'failure',
    },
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

const base64File = (name: string, content: string): PickedFile => ({
  name,
  bytes: new Uint8Array(Buffer.from(content, 'base64')),
});
/** 8×8 の緑の PNG (橙は `helpers/sketchImage.ts`) */
const GREEN_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFUlEQVQI12NkWOXCgA0wMeAAg1MCAL7YAP5cwlpMAAAAAElFTkSuQmCC';
/** 4×4 の赤と青を 50 ms ごとに繰り返す GIF */
const BLINKING_GIF =
  'R0lGODlhBAAEAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQABQAAACwAAAAABAAEAAACBISPCQUAIfkEAAUAAAAsAAAAAAQABACAAAD/AAAAAgSEjwkFADs=';

/** ターミナルの幅で折り返した長い行も、空白を除いて比べる */
async function expectMessage(page: Page, text: string): Promise<void> {
  const packed = (value: string) => value.replace(/\s+/g, '');
  await expect.poll(async () => packed(await terminalText(page)), { timeout: 30_000 }).toContain(packed(text));
}

function pixelAt(page: Page, x: number, y: number): Promise<number[]> {
  return stage(page)
    .locator('canvas')
    .evaluate(
      (canvas: HTMLCanvasElement, [x, y]) => [...canvas.getContext('2d')!.getImageData(x!, y!, 1, 1).data],
      [x, y]
    );
}

function canvasSize(page: Page): Promise<number[]> {
  return stage(page)
    .locator('canvas')
    .evaluate((canvas: HTMLCanvasElement) => [canvas.width, canvas.height]);
}

test('画像と JSON を名前で読んで 320×200 に描き、実行中に変えた一覧は次の実行から効き、素材は証明に入らない (#1296)', async ({
  page,
}) => {
  // #706 の最小の動作確認例
  const app = await openSketch(
    page,
    [
      'let photo, settings;',
      'function preload() {',
      "  photo = loadImage('photo.png');",
      "  settings = loadJSON('settings.json');",
      '}',
      'function setup() {',
      '  pixelDensity(1);',
      '  createCanvas(settings.width, settings.height);',
      '}',
      'function draw() {',
      '  background(20, 100, 180);',
      '  image(photo, 0, 0, 64, 64);',
      '  circle(100 + frameCount % 180, 120, 24);',
      '}',
      '',
    ].join('\n')
  );
  await showTerminal(page);
  await setRunFiles(page, [
    base64File('photo.png', ORANGE_PNG),
    textFile('settings.json', '{"width":320,"height":200,"note":"marker-content"}'),
    textFile('marker-name.json', '{}'),
  ]);
  await start(page, 1);
  await expect.poll(() => pixelAt(page, 32, 32), { timeout: 30_000 }).toEqual([255, 102, 0, 255]);
  expect(await canvasSize(page)).toEqual([320, 200]);
  expect(await pixelAt(page, 310, 10)).toEqual([20, 100, 180, 255]);

  await setRunFiles(page, [
    base64File('photo.png', GREEN_PNG),
    textFile('settings.json', '{"width":160,"height":120}'),
  ]);
  await page.waitForTimeout(500);
  expect(await pixelAt(page, 32, 32), '動いている作品は変わらない').toEqual([255, 102, 0, 255]);
  expect(await canvasSize(page)).toEqual([320, 200]);

  await start(page, 2);
  await expect.poll(() => pixelAt(page, 32, 32), { timeout: 30_000 }).toEqual([0, 170, 68, 255]);
  expect(await canvasSize(page)).toEqual([160, 120]);
  await page.locator('#stop-code-btn').click();
  await expectOutcome(page, 2, 'aborted');

  const { zipPath, runs } = await exportedRuns(app);
  expect(runs).toEqual([STARTED, ended('aborted'), STARTED, ended('aborted')]);
  const entries = await listZipEntries(zipPath);
  const texts = await Promise.all(entries.map((name) => readZipEntryText(zipPath, name)));
  const exported = [...entries, ...texts].join('\n');
  expect(exported, 'ZIP を読めている').toContain("loadImage('photo.png')");
  expect(exported).not.toMatch(/marker-(name|content)|iVBORw0KGgo/);
  const events = [...(await readAllProofEvents(zipPath)).values()].flat();
  const recorded = events.filter((e) => e.type === 'codeExecution').map((e) => Object.keys(e.data as object).sort());
  expect(recorded.slice(0, 2)).toEqual([
    ['filename', 'language', 'phase'],
    ['elapsedMs', 'exitCode', 'filename', 'language', 'outcome', 'phase'],
  ]);
  const cli = runVerifyCli(zipPath, ['--mode', 'fast']);
  expect(cli.passed, cli.stdout + cli.stderr).toBe(true);
});

test('preload の外・コールバック・動く GIF・instance mode でも、素材を名前で読める (#1296)', async ({ page }) => {
  await openSketch(
    page,
    [
      'let blink, shades = new Set();',
      'function setup() {',
      '  pixelDensity(1);',
      '  createCanvas(100, 100);',
      '  console.log("SETUP");',
      '  loadImage("photo.png", (img) => console.log("IMAGE" + img.width), () => console.log("WRONG"));',
      '  loadJSON("settings.json", (data) => console.log("JSON" + data.n));',
      '  blink = loadImage("blink.gif");',
      '  loadImage("missing.png", () => console.log("WRONG"), (e) => console.log("HANDLED:" + e.message));',
      '  new p5((p) => { let img; p.preload = () => { img = p.loadImage("photo.png"); }; p.setup = () => { p.noCanvas(); console.log("INSTANCE" + img.width); }; });',
      '}',
      'function draw() {',
      '  image(blink, 0, 0);',
      '  const [r, g, b] = get(1, 1);',
      '  if (r === 255 || b === 255) shades.add(r + "-" + b);',
      '  if (shades.size > 1 && blink) { console.log("BLINK" + [...shades].sort().join("/")); shades = new Set(); noLoop(); }',
      '}',
      '',
    ].join('\n')
  );
  await showTerminal(page);
  await setRunFiles(page, [
    base64File('photo.png', ORANGE_PNG),
    textFile('settings.json', '{"n":42}'),
    base64File('blink.gif', BLINKING_GIF),
  ]);
  await start(page, 1);
  for (const text of ['IMAGE8', 'JSON42', 'INSTANCE8', 'BLINK0-255/255-0']) await expectMessage(page, text);
  await expectMessage(page, 'HANDLED:Cannot load "missing.png": there is no input file with this name');
  const output = await terminalText(page);
  expect(output.match(/SETUP/g)).toHaveLength(1);
  expect(output).not.toContain('WRONG');
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-exec-state', 'running');
});

test('無い素材・壊れた JSON・壊れた画像は名前と理由を出して failure、p5 の読込の失敗は error で止まり、直すとまた動く (#1296)', async ({
  page,
}) => {
  const app = await openSketch(
    page,
    [
      'let photo, settings;',
      'function preload() {',
      '  settings = loadJSON("settings.json");',
      '  photo = loadImage("photo.img");',
      '}',
      'function setup() { console.log("SIZE" + photo.width + settings.n); }',
      '',
    ].join('\n')
  );
  await showTerminal(page);
  const photo = base64File('photo.img', ORANGE_PNG);
  const settings = textFile('settings.json', '{"n":7}');
  const cases: { files: PickedFile[]; output: string }[] = [
    {
      files: [settings],
      output: 'Error: Cannot load "photo.img": there is no input file with this name (at line 4, column 11)',
    },
    {
      files: [photo, textFile('settings.json', '{"n":')],
      output: 'Error: Cannot load "settings.json": it is not valid JSON (Unexpected end of JSON input) (at line 3',
    },
    {
      files: [settings, textFile('photo.img', 'not an image')],
      output: 'Error: Cannot load "photo.img": it is not an image that can be decoded (at line 4, column 11)',
    },
    {
      // 展開は p5 が行う (名前の無い例外にしない)
      files: [settings, textFile('photo.img', 'GIF89a broken')],
      output: 'Error: Cannot load "photo.img": it is not an image that can be decoded (at line 4, column 11)',
    },
  ];
  let run = 0;
  for (const { files, output } of cases) {
    await setRunFiles(page, files);
    await start(page, ++run);
    await expectOutcome(page, run, 'failure');
    await expectMessage(page, output);
    expect(await terminalText(page)).not.toContain('SIZE');
  }

  await setRunFiles(page, [settings, photo]);
  await page.route('**/runner/p5/p5-*.min.js', (route) => route.abort());
  await start(page, ++run);
  await expectOutcome(page, run, 'error');
  await expectMessage(page, 'Failed to load p5.js');
  await page.unroute('**/runner/p5/p5-*.min.js');

  await start(page, ++run);
  await expectMessage(page, 'SIZE87');
  await page.locator('#stop-code-btn').click();
  await expectOutcome(page, run, 'aborted');
  const { runs } = await exportedRuns(app);
  expect(runs).toEqual([...cases.map(() => 'failure'), 'error', 'aborted'].flatMap((o) => [STARTED, ended(o)]));
});

test('「画像を保存」で canvas の PNG が実際の画素の寸法で取れ、saveCanvas() は案内を 1 回だけ出して描画が続き、画像は証明に入らない (#1297)', async ({
  page,
}) => {
  const downloads: string[] = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  const app = await openSketch(
    page,
    [
      'let photo, settings;',
      "function preload() { photo = loadImage('photo.png'); settings = loadJSON('settings.json'); }",
      'function setup() { pixelDensity(1); createCanvas(settings.width, settings.height); }',
      'function draw() {',
      '  background(20, 100, 180);',
      '  image(photo, 0, 0, 64, 64);',
      '  if (frameCount % 5 === 0) { saveCanvas("mine", "png"); save("mine.png"); }',
      '  if (frameCount === 30) console.log("FRAME30");',
      '}',
      '',
    ].join('\n')
  );
  await expect(page.locator(SAVE_IMAGE_BUTTON)).toBeDisabled();
  await showTerminal(page);
  await setRunFiles(page, [
    base64File('photo.png', ORANGE_PNG),
    textFile('settings.json', '{"width":320,"height":200}'),
  ]);
  await start(page, 1);
  await expectOutput(page, 'FRAME30');
  expect((await terminalText(page)).match(/saveCanvas\(\)/g), '案内は 1 回だけ').toHaveLength(1);
  expect(
    await saveSketchImage(page, [
      [32, 32],
      [310, 10],
    ])
  ).toEqual({
    name: 'Untitled-1.png',
    size: [320, 200],
    pixels: [
      [255, 102, 0, 255],
      [20, 100, 180, 255],
    ],
  });
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-exec-state', 'running');

  // instance mode の canvas。画素密度が 2 なら縦横が 2 倍になる
  await replaceCode(
    app,
    'new p5((p) => { p.setup = () => { p.pixelDensity(2); p.createCanvas(50, 40); p.background(10, 20, 30); console.log("INSTANCE"); }; });\n'
  );
  await start(page, 2);
  await expectOutput(page, 'INSTANCE');
  expect(await saveSketchImage(page, [[99, 79]])).toEqual({
    name: 'Untitled-1.png',
    size: [100, 80],
    pixels: [[10, 20, 30, 255]],
  });

  // canvas の無いコードでは、保存せずに知らせて続ける
  await replaceCode(app, 'console.log("NOCANVAS");\n');
  await start(page, 3);
  await expectOutput(page, 'NOCANVAS');
  await page.locator(SAVE_IMAGE_BUTTON).click();
  await expect(page.locator('#block-notification')).toHaveAttribute('data-notice', 'sketch-image-failed');
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-exec-state', 'running');
  await page.locator('#stop-code-btn').click();
  await expectOutcome(page, 3, 'aborted');
  expect(downloads, 'saveCanvas() は何も保存しない').toEqual(['Untitled-1.png', 'Untitled-1.png']);

  const { zipPath, runs } = await exportedRuns(app);
  expect(runs).toEqual([1, 2, 3].flatMap(() => [STARTED, ended('aborted')]));
  const entries = await listZipEntries(zipPath);
  const texts = await Promise.all(entries.map((name) => readZipEntryText(zipPath, name)));
  expect([...entries, ...texts].join('\n')).not.toMatch(/Untitled-1\.png|iVBORw0KGgo|\x89PNG/);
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
