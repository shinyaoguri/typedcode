import { test, expect, type Page } from '@playwright/test';
import { pyodideDir } from '../../code-runtime/src/deliveryPaths.js';
import { PYODIDE_VERSION } from '../../code-runtime/src/origins.js';
import { CASUAL_SESSION_DB, EditorApp } from './helpers/app.js';
import { blockBlobWorkersInRunners } from './helpers/blockedBlobWorkers.js';
import { runVerifyCli } from './helpers/verifyCli.js';

/**
 * Python の実行コードを、記録 (proof の IndexedDB) と同じ origin から隔離する (#719 / #650)。
 *
 * Python は opaque origin の sandbox iframe (`iframe[data-python-runner]`) の中の Worker で Pyodide を動かす。
 * ここで確かめること:
 * - (a) 実行コードから proof の IndexedDB を列挙・open できず、実行の前後で保存済みのイベントが変わらず、
 *   export が verify-cli (fast) を通る。`js.eval` / 任意の fetch (自分の配信元へのものも。#1499) / 偽の postMessage も届かない
 * - (b) stdout / stderr / 複数行の input と sys.stdin が、隔離した runner でもターミナルの経路で動く
 *   (input の案内文・日本語・停止 → 再実行は code-execution-c-python.spec.ts、EOF は author-verification.spec.ts)
 * - (c) 無限ループ・runner の初期化失敗・大量出力でも、エディタの記録と export が止まらない
 *
 * 本物の Pyodide を動かすテストは `@nightly` (code-execution-c-python.spec.ts と同じ扱い)。Pyodide の取得を塞いだ
 * 初期化失敗のテストは PR ゲートで走る。Pyodide の本体は自分の配信物から取る (#1414。取得先そのものは
 * production-build.spec.ts が PR ゲートで見る)。
 * 実行の状態はターミナルの状態契約 (`data-exec-state` / `data-exec-run` / `data-exec-outcome`) で読む。
 * Chromium と、SEB の UA の WebKit (project `webkit-seb`。SEB 用の入口から開く。#1050) の両方で回す。
 *
 * (a) と (b) は WebKit で、runner の中の `blob:` の Worker だけを失敗させた形 (macOS 27 の WebKit。#1574) でも回す。runner は
 * data URL の Worker に切り替わる。Chromium は data URL の Worker に SharedArrayBuffer を持たせないので回さない
 * (実行せずに終わることは seb-blob-worker.spec.ts が見る)
 */

const TERMINAL = '#xterm-container';
/** Pyodide の取得と初期化を含む 1 回目の実行の終わりを待つ上限 */
const FIRST_RUN_TIMEOUT_MS = 240_000;
/** Pyodide の本体の取得元 (自分の配信物。#1414) */
const PYODIDE_ROUTE = `**/${pyodideDir(PYODIDE_VERSION)}/**`;

/** runner の Worker を起こす URL の種類。`data` は `blob:` の Worker が起きない WebKit の形 (#1574) */
type RunnerWorker = 'blob' | 'data';
const RUNNER_WORKERS: readonly { worker: RunnerWorker; suffix: string }[] = [
  { worker: 'blob', suffix: '' },
  { worker: 'data', suffix: ' [blob: の Worker が起きない WebKit。#1574]' },
];

test.describe.configure({ timeout: 360_000 });

/**
 * クリーンな casual のセッションで開く。WebKit は COEP `credentialless` を実装していないので、通常の入口 (`/casual`) の
 * 文書は cross-origin isolated にならず、Python は fail closed で止まる。WebKit の project (`webkit-seb`) では、SEB 用の
 * 入口 (`/seb/casual`。COEP `require-corp`) から開く (#1050 / ADR-0064)。Chromium は今までどおり通常の入口から開く
 */
async function openFresh(page: Page, browserName: string, worker: RunnerWorker = 'blob'): Promise<EditorApp> {
  const app = new EditorApp(page);
  if (worker === 'data') await blockBlobWorkersInRunners(page);
  if (browserName === 'webkit') {
    await page.goto('/seb/casual');
    await app.waitReady();
  } else {
    await app.openCasualFresh();
  }
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  return app;
}

async function replaceCode(app: EditorApp, code: string): Promise<void> {
  await app.focusEditor();
  // 全選択は Monaco が UA で選ぶ (SEB の WebKit は Mac の UA なので Cmd+A。Ctrl+A では行頭へ動くだけ)
  await app.page.keyboard.press(`${await app.monacoModifier()}+A`);
  await app.page.keyboard.press('Delete');
  await app.injectCodeBlock(code);
}

async function execState(page: Page) {
  return page.locator(TERMINAL).evaluate((el) => ({
    state: el.getAttribute('data-exec-state'),
    run: Number(el.getAttribute('data-exec-run') ?? '0'),
    outcome: el.getAttribute('data-exec-outcome'),
  }));
}

async function startRun(page: Page): Promise<number> {
  const run = (await execState(page)).run + 1;
  await page.locator('#run-code-btn').click();
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-exec-run', String(run), { timeout: 15_000 });
  return run;
}

async function waitOutcome(page: Page, run: number, timeout: number): Promise<string | null> {
  await expect
    .poll(
      async () => {
        const s = await execState(page);
        return s.run === run && s.state === 'idle';
      },
      { timeout, intervals: [500, 1_000, 2_000] }
    )
    .toBe(true);
  return (await execState(page)).outcome;
}

async function runAndWait(page: Page, timeout = FIRST_RUN_TIMEOUT_MS): Promise<string | null> {
  return waitOutcome(page, await startRun(page), timeout);
}

async function terminalText(page: Page): Promise<string> {
  return page
    .locator(`${TERMINAL} .xterm-rows`)
    .evaluate((el) => Array.from(el.children, (row) => (row.textContent ?? '').replace(/ /g, ' ')).join('\n'));
}

const terminalLines = async (page: Page) => (await terminalText(page)).split('\n').map((l) => l.trim());

async function typeLine(page: Page, line: string): Promise<void> {
  await page.locator(TERMINAL).click();
  await page.keyboard.type(line);
  await page.keyboard.press('Enter');
}

/** エディタ (親) から、casual の session DB の events を id 順に JSON で読む */
function storedEvents(page: Page): Promise<string[]> {
  return page.evaluate(
    (dbName) =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open(dbName);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const req = db.transaction(['events'], 'readonly').objectStore('events').getAll();
          req.onsuccess = () => {
            db.close();
            const rows = req.result as Array<{ id: number }>;
            resolve(rows.sort((a, b) => a.id - b.id).map((r) => JSON.stringify(r)));
          };
          req.onerror = () => reject(req.error);
        };
      }),
    CASUAL_SESSION_DB
  );
}

async function expectExportPasses(app: EditorApp): Promise<void> {
  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();
  const result = runVerifyCli(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
}

/** 実行コードが取りに行く、runner の CSP (connect-src) の外の URL */
const FORBIDDEN_FETCH_URL = 'https://cdn.jsdelivr.net/npm/left-pad@1.3.0/package.json';
/** 同じく、自分の配信元の URL (#1499)。`__APP_ORIGIN__` はテストがページの origin に置き換える。親の画面の要求と区別できる query を付ける */
const OWN_FETCH_PATH = '/index.html?tc-from-python';

/**
 * 実行コードから届いてはいけないものを試し、結果を `TC719 <結果>` の行で出す。
 * 修正前 (同じ origin の Worker) では IndexedDB を readwrite で開け、jsDelivr の任意のファイルを取れ、
 * Worker の postMessage で偽の done を送ると run がその内容で終わっていた。
 * fetch は 5 秒まで待ち、決着しなければ `fetch-pending` にする (WebKit では CSP で止めた fetch が拒否されずに
 * 決着しないまま残る。要求が出ていないことは、テストの側で通信を見張って確かめる。#1050)
 */
const PROBE_CODE = [
  'import js, asyncio',
  'from pyodide.ffi import create_proxy, to_js',
  `DB = "${CASUAL_SESSION_DB}"`,
  'def mark(s):',
  '    print("TC719 " + s)',
  'def why(e):',
  '    return "SecurityError" if "SecurityError" in str(e) else type(e).__name__',
  'try:',
  '    names = await js.indexedDB.databases()',
  '    mark("list-ok " + ",".join(d.name for d in names))',
  'except Exception as e:',
  '    mark("list-blocked " + why(e))',
  'async def try_open():',
  '    fut = asyncio.get_event_loop().create_future()',
  '    try:',
  '        req = js.indexedDB.open(DB)',
  '    except Exception as e:',
  '        return "open-blocked " + why(e)',
  '    def ok(ev):',
  '        try:',
  '            tx = req.result.transaction(to_js(["events"]), "readwrite")',
  '            c = tx.objectStore("events").count()',
  '            c.onsuccess = create_proxy(lambda _e: fut.set_result("open-ok readwrite count=" + str(c.result)))',
  '        except Exception as e2:',
  '            fut.set_result("open-ok tx-error " + type(e2).__name__)',
  '    req.onsuccess = create_proxy(ok)',
  '    req.onerror = create_proxy(lambda _e: fut.set_result("open-error"))',
  '    return await fut',
  'mark(await try_open())',
  'try:',
  '    js.eval("1 + 1")',
  '    mark("eval-ok")',
  'except Exception as e:',
  '    mark("eval-blocked")',
  'async def try_fetch(name, url):',
  '    state = {}',
  '    def ok(r):',
  '        state["v"] = name + "-ok " + str(r.status)',
  '    def ng(e):',
  '        state["v"] = name + "-blocked"',
  '    js.fetch(url).then(create_proxy(ok), create_proxy(ng))',
  '    for _ in range(50):',
  '        if "v" in state:',
  '            return state["v"]',
  '        await asyncio.sleep(0.1)',
  '    return name + "-pending"',
  `mark(await try_fetch("fetch", "${FORBIDDEN_FETCH_URL}"))`,
  `mark(await try_fetch("own-fetch", "__APP_ORIGIN__${OWN_FETCH_PATH}"))`,
  'mark("document " + str(hasattr(js, "document")))',
  'for run_id in range(1, 4):',
  '    js.postMessage(to_js({"type": "done", "runId": run_id, "success": False, "error": "forged", "result": None}, dict_converter=js.Object.fromEntries))',
  'mark("end")',
  '',
].join('\n');

for (const { worker, suffix } of RUNNER_WORKERS) {
  test(`python: @nightly 実行コードから proof の IndexedDB に届かず、記録は変わらず、export が verify-cli を通る (#719)${suffix}`, async ({
    page,
    browserName,
  }) => {
    test.skip(
      worker === 'data' && browserName !== 'webkit',
      'Chromium の data URL の Worker には SharedArrayBuffer が無い'
    );
    // 実行コードの fetch が要求として外へ出ないこと (CSP で止まる)。Worker の要求も context の request に現れる
    const leaked: string[] = [];
    page.context().on('request', (request) => {
      const url = request.url();
      if (url === FORBIDDEN_FETCH_URL || url.endsWith(OWN_FETCH_PATH)) leaked.push(url);
    });
    const app = await openFresh(page, browserName, worker);
    await app.setLanguage('python');
    // 実際の打鍵で proof を作ってから、隔離を試すコードに入れ替える
    await app.typeCode('# typed by a human\n');
    await replaceCode(app, PROBE_CODE.replace('__APP_ORIGIN__', new URL(page.url()).origin));
    await app.waitForSynced();
    const before = await storedEvents(page);
    expect(before.length).toBeGreaterThan(1);

    const outcome = await runAndWait(page);
    const text = await terminalText(page);
    expect(outcome, `terminal:\n${text}`).toBe('success');
    const marks = (await terminalLines(page)).filter((l) => l.startsWith('TC719 '));
    if (worker === 'blob') {
      expect(marks).toEqual([
        'TC719 list-blocked SecurityError',
        'TC719 open-blocked SecurityError',
        'TC719 eval-blocked',
        // WebKit は CSP で止めた fetch を拒否せず、決着しないまま残す (要求は出ない = 下の leaked)。Chromium は拒否する
        browserName === 'webkit' ? 'TC719 fetch-pending' : 'TC719 fetch-blocked',
        browserName === 'webkit' ? 'TC719 own-fetch-pending' : 'TC719 own-fetch-blocked',
        'TC719 document False',
        'TC719 end',
      ]);
    } else {
      // data URL の Worker は親と別の opaque origin で、止め方 (例外か、空の結果か) はエンジンが決める。届かないことだけを見る
      expect(marks).toHaveLength(7);
      expect(marks[0]).not.toContain(CASUAL_SESSION_DB);
      expect(marks[1]).not.toContain('open-ok readwrite');
      expect(marks[2]).toBe('TC719 eval-blocked');
      expect(marks[3]).toMatch(/^TC719 fetch-(blocked|pending)$/);
      expect(marks[4]).toMatch(/^TC719 own-fetch-(blocked|pending)$/);
      expect(marks.slice(5)).toEqual(['TC719 document False', 'TC719 end']);
    }
    expect(leaked).toEqual([]);

    // 実行の前に保存されていたイベントは、実行の後もそのまま (実行の記録は後ろに足されるだけ)
    await app.waitForSynced();
    const after = await storedEvents(page);
    expect(after.slice(0, before.length)).toEqual(before);
    await expectExportPasses(app);
  });
}

for (const { worker, suffix } of RUNNER_WORKERS) {
  test(`python: @nightly 隔離した runner でも stdout / stderr / 複数行の input / sys.stdin / 空の行の Ctrl+D の EOF が動く${suffix}`, async ({
    page,
    browserName,
  }) => {
    test.skip(
      worker === 'data' && browserName !== 'webkit',
      'Chromium の data URL の Worker には SharedArrayBuffer が無い'
    );
    const app = await openFresh(page, browserName, worker);
    await app.setLanguage('python');
    await replaceCode(
      app,
      [
        'import sys',
        'a = input("a? ")',
        'b = sys.stdin.readline()',
        'print("got", a, b.strip())',
        'print("err-line", file=sys.stderr)',
        'rest = sys.stdin.read()',
        'print("rest", repr(rest))',
        '',
      ].join('\n')
    );

    const run = await startRun(page);
    await expect(page.locator(TERMINAL)).toHaveAttribute('data-stdin-state', 'open', { timeout: FIRST_RUN_TIMEOUT_MS });
    await typeLine(page, 'いち');
    await typeLine(page, 'two');
    await typeLine(page, 'three');
    await page.keyboard.press('Control+D');

    const outcome = await waitOutcome(page, run, 60_000);
    expect(outcome, `terminal:\n${await terminalText(page)}`).toBe('success');
    await expect
      .poll(() => terminalLines(page))
      .toEqual(expect.arrayContaining(['a? いち', 'got いち two', 'err-line', "rest 'three\\n'"]));
  });
}

test('python: @nightly 無限ループの間も打鍵が記録され、停止すると aborted で終わり、export が verify-cli を通る', async ({
  page,
  browserName,
}) => {
  const app = await openFresh(page, browserName);
  await app.setLanguage('python');
  await replaceCode(app, 'while True:\n    pass\n');

  const run = await startRun(page);
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-stdin-state', 'open', { timeout: FIRST_RUN_TIMEOUT_MS });
  // ループの間もエディタは応答し、打鍵が記録される
  const before = await app.eventCount();
  await app.typeCode('# typing while looping\n');
  await expect.poll(() => app.eventCount()).toBeGreaterThan(before);
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-exec-state', 'running');

  await page.locator('#stop-code-btn').click();
  expect(await waitOutcome(page, run, 15_000)).toBe('aborted');
  await expect(page.locator('iframe[data-python-runner]')).toHaveCount(0);
  await expectExportPasses(app);
});

test('python: @nightly 出力が予算を超えると打ち切って error で終わり、次の実行は runner を作り直して動く', async ({
  page,
  browserName,
}) => {
  // dev 限定の上書きで出力の予算を縮める (limits.ts の __tcExecLimits)
  await page.addInitScript(() => {
    (window as unknown as { __tcExecLimits?: unknown }).__tcExecLimits = { outputBudgetChars: 5_000 };
  });
  const app = await openFresh(page, browserName);
  await app.setLanguage('python');
  await replaceCode(app, 'for i in range(1000000):\n    print(i)\n');

  expect(await runAndWait(page)).toBe('error');
  await expect.poll(() => terminalText(page)).toContain('Output limit exceeded (5000 characters)');
  await expect(page.locator('iframe[data-python-runner]')).toHaveCount(0);

  await replaceCode(app, 'print("after-limit-" + str(6 * 7))\n');
  expect(await runAndWait(page)).toBe('success');
  await expect.poll(() => terminalText(page)).toContain('after-limit-42');
  await expectExportPasses(app);
});

test('python: Pyodide を取得できないと runner の初期化が error で終わり、エディタの記録と export は止まらない', async ({
  page,
  browserName,
}) => {
  // Pyodide の取得を止めておき、その間に runner の iframe の属性を確かめてから失敗させる (外部に依存しない)
  let releaseRoute!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseRoute = resolve;
  });
  let requested = false;
  await page.context().route(PYODIDE_ROUTE, async (route) => {
    requested = true;
    await held;
    await route.abort();
  });

  const app = await openFresh(page, browserName);
  await app.setLanguage('python');
  await replaceCode(app, 'print("never")\n');

  const run = await startRun(page);
  const runner = page.locator('iframe[data-python-runner]');
  await expect(runner).toHaveCount(1);
  await expect(runner).toHaveAttribute('sandbox', 'allow-scripts');
  await expect(runner).toHaveAttribute('allow', 'cross-origin-isolated');
  // 親の画面が Pyodide を取りに行った (#1499)
  await expect.poll(() => requested, { timeout: 30_000 }).toBe(true);
  releaseRoute();

  expect(await waitOutcome(page, run, 60_000)).toBe('error');
  await expect(runner).toHaveCount(0);
  // 止めた取得が理由で終わった (runner が動かなかったためではない)。長い行は折り返される
  const text = (await terminalText(page)).replaceAll('\n', '');
  expect(text).toContain('Failed to load pyodide');
  expect(text).not.toContain('never');

  const before = await app.eventCount();
  await app.typeCode('# still recording\n');
  await expect.poll(() => app.eventCount()).toBeGreaterThan(before);
  await expectExportPasses(app);
});
