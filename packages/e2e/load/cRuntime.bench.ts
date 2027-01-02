/**
 * C の実行の待ち時間とメモリの測定の入口 (#717 の条件 5)。`npm run bench:c -w @typedcode/e2e -- --help`
 *
 * 1 台のブラウザで、授業で待つ場面を順に測る: 初めての実行 (コンパイラの取得を含む)・続けての実行・無限ループを止めた後の
 * 実行・ページを再読み込みした後の実行・ブラウザを起動し直した後の実行。合否は判定しない (数値を出すだけ)。
 * コンパイラは公開の配信元から 1 台ぶんだけ取る。多数の端末を模した負荷は掛けない。
 *
 * 測る相手は、手元の本番ビルドの preview (workers の dev サーバも要る)。`--url` で配信済みのエディタも指定できるが、人間認証が
 * 自動操作のブラウザを通さないことがある。手順と測った記録は docs/c-class-guide.md。
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { availableParallelism, cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { type BrowserContext, chromium, type Page } from '@playwright/test';
import { E2E_BROWSER_ENV } from '../browser-env.js';
import { EditorApp } from '../tests/helpers/app.js';
import { FIRST_RUN_TIMEOUT_MS, startRun, TERMINAL, waitOutcome } from '../tests/helpers/cExecution.js';

const USAGE = `使い方: npm run bench:c -w @typedcode/e2e -- [オプション]

  --url <URL>       測るエディタの origin (既定 http://localhost:4173。本番ビルドの preview)
  --rounds <回数>   繰り返す回数 (既定 3)。毎回、空のプロファイルから始める
  --channel <名前>  使うブラウザ (例: chrome)。既定は Playwright の Chromium
  --executable <パス>  ブラウザの実行ファイル
  --headed          画面を出す
  --out <ファイル>  結果を JSON で書き出す

CPU を減らした条件は、Linux なら taskset で全体を包む (例: taskset -c 0,1 npm run bench:c …)。`;

/** 場面。画面に出す順 */
const PHASES = {
  open: 'ページを開いて編集できるまで',
  first: '初めての実行 (コンパイラの取得を含む)',
  again: '続けての実行 (同じコード)',
  edited: 'コードを変えて実行',
  afterStop: '無限ループを止めた後の実行',
  afterReload: 'ページを再読み込みした後の実行',
  afterRelaunch: 'ブラウザを起動し直した後の実行',
} as const;
type Phase = keyof typeof PHASES;

interface Sample {
  ms: number;
  /** この間に通信で受け取った本文の大きさ (キャッシュから読んだ分は含まない) */
  receivedBytes: number;
}
interface Round {
  samples: Partial<Record<Phase, Sample>>;
  /** ブラウザの全プロセスの常駐メモリの合計 (`ps` の無い OS では null) */
  rssBytes: { beforeC: number | null; afterFirst: number | null; end: number | null };
}

// 1 行なのは、打鍵で入れたときの自動インデントを避けるため
const hello = (word: string) => `int puts(const char *);int main(void){puts("${word}");return 0;}`;
const LOOP = 'int puts(const char *);int main(void){puts("LOOPING");volatile unsigned long x=0;for(;;)x++;}';

/** 通信で受け取った本文の大きさを足していく。Worker の要求も context のイベントに届く */
function countReceived(context: BrowserContext): () => Promise<number> {
  const pending: Promise<number>[] = [];
  context.on('requestfinished', (request) => {
    pending.push(
      request.sizes().then(
        // キャッシュから読んだ応答は、ヘッダの分だけ負の値になることがある
        (sizes) => Math.max(0, sizes.responseBodySize),
        () => 0
      )
    );
  });
  return async () => (await Promise.all(pending)).reduce((sum, size) => sum + size, 0);
}

/** このプロファイルで動いているブラウザのプロセスの常駐メモリの合計 */
function browserRss(profile: string): number | null {
  if (platform() === 'win32') return null;
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,args='], { encoding: 'utf8', maxBuffer: 64 << 20 })
    .split('\n')
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/))
    .filter((m): m is RegExpMatchArray => m !== null)
    .map(([, pid, ppid, rss, args]) => ({ pid, ppid, rss: Number(rss), args: args ?? '' }));
  // 子プロセスの多くはプロファイルのパスを引数に持たないので、親からたどる
  const own = new Set(rows.filter((row) => row.args.includes(`--user-data-dir=${profile}`)).map((row) => row.pid));
  for (let grew = true; grew; ) {
    grew = false;
    for (const row of rows) {
      if (own.has(row.pid) || !own.has(row.ppid)) continue;
      own.add(row.pid);
      grew = true;
    }
  }
  return rows.filter((row) => own.has(row.pid)).reduce((sum, row) => sum + row.rss * 1024, 0);
}

async function typeProgram(app: EditorApp, code: string): Promise<void> {
  await app.focusEditor();
  await app.page.keyboard.press(`${await app.monacoModifier()}+A`);
  await app.page.keyboard.press('Delete');
  await app.page.keyboard.type(code);
}

async function runOnce(page: Page): Promise<void> {
  const run = await startRun(page);
  // waitOutcome の確認の間隔 (最大 2 秒) を時間に混ぜないよう、終わりは状態の変化で待つ。条件は waitOutcome と同じ:
  // 実行ボタンは gcc と ./main を続けて打つので、run の番号は 1 回で 2 つ進む (#1631)
  await page.waitForFunction(
    ([selector, id]) => {
      const el = document.querySelector<HTMLElement>(String(selector));
      if (!el) return false;
      const { execRun, execState, shellState } = el.dataset;
      return Number(execRun) >= Number(id) && execState === 'idle' && shellState !== 'busy';
    },
    [TERMINAL, run] as const,
    { timeout: FIRST_RUN_TIMEOUT_MS }
  );
  const outcome = await waitOutcome(page, run, 5_000);
  if (outcome !== 'success') throw new Error(`the program ended with ${outcome}`);
}

async function measureRound(launch: (profile: string) => Promise<BrowserContext>): Promise<Round> {
  const profile = mkdtempSync(join(tmpdir(), 'tc-bench-c-'));
  const round: Round = { samples: {}, rssBytes: { beforeC: null, afterFirst: null, end: null } };
  let context = await launch(profile);
  try {
    let received = countReceived(context);
    const measure = async (phase: Phase, action: () => Promise<void>) => {
      const before = await received();
      const start = performance.now();
      await action();
      const ms = performance.now() - start;
      round.samples[phase] = { ms: Math.round(ms), receivedBytes: (await received()) - before };
    };
    let page = context.pages()[0] ?? (await context.newPage());
    let app = new EditorApp(page);
    await measure('open', () => app.openCasualFresh());
    await app.setLanguage('c');
    await typeProgram(app, hello('one'));
    round.rssBytes.beforeC = browserRss(profile);
    await measure('first', () => runOnce(page));
    round.rssBytes.afterFirst = browserRss(profile);
    await measure('again', () => runOnce(page));
    await typeProgram(app, hello('two'));
    await measure('edited', () => runOnce(page));

    await typeProgram(app, LOOP);
    const loop = await startRun(page);
    await page.locator(`${TERMINAL} .xterm-rows`, { hasText: 'LOOPING' }).waitFor();
    await page.locator('#stop-code-btn').click();
    await waitOutcome(page, loop, 15_000);
    await typeProgram(app, hello('three'));
    await measure('afterStop', () => runOnce(page));
    round.rssBytes.end = browserRss(profile);

    await app.waitForSynced();
    await app.reloadAndResume();
    await measure('afterReload', () => runOnce(page));

    // HTTP キャッシュはプロファイルに残る。保存した作業だけを消して開き直す (前回の続きを聞かれないようにする)
    const cdp = await context.newCDPSession(page);
    const { origin } = new URL(page.url());
    await page.goto('about:blank');
    await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'indexeddb,local_storage' });
    await context.close();
    context = await launch(profile);
    received = countReceived(context);
    page = context.pages()[0] ?? (await context.newPage());
    app = new EditorApp(page);
    await app.openCasualFresh();
    await app.setLanguage('c');
    await typeProgram(app, hello('four'));
    await measure('afterRelaunch', () => runOnce(page));
    return round;
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} 秒`;
const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

function formatPhase(rounds: readonly Round[], phase: Phase): string {
  const samples = rounds.map((r) => r.samples[phase]).filter((s): s is Sample => s !== undefined);
  const times = samples.map((s) => s.ms).sort((a, b) => a - b);
  const median = times[Math.floor((times.length - 1) / 2)] ?? Number.NaN;
  const range = `${seconds(times[0] ?? Number.NaN)}〜${seconds(times.at(-1) ?? Number.NaN)}`;
  const received = Math.max(...samples.map((s) => s.receivedBytes));
  return `| ${PHASES[phase]} | ${seconds(median)} | ${range} | ${megabytes(received)} |`;
}

async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      url: { type: 'string', default: 'http://localhost:4173' },
      rounds: { type: 'string', default: '3' },
      channel: { type: 'string' },
      executable: { type: 'string' },
      headed: { type: 'boolean', default: false },
      out: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const count = Number(values.rounds);
  if (!Number.isInteger(count) || count < 1)
    throw new TypeError(`--rounds must be a positive integer: ${values.rounds}`);

  let version = '';
  const launch = async (profile: string) => {
    const context = await chromium.launchPersistentContext(profile, {
      ...E2E_BROWSER_ENV,
      baseURL: values.url,
      headless: !values.headed,
      channel: values.channel,
      executablePath: values.executable,
    });
    version = context.browser()?.version() ?? version;
    // tsx (esbuild) が関数に足す補助の呼び出しは、ページの中には無い
    await context.addInitScript('globalThis.__name = (fn) => fn');
    return context;
  };

  const startedAt = new Date().toISOString();
  const rounds: Round[] = [];
  for (let i = 0; i < count; i++) {
    console.error(`[bench:c] ${i + 1} / ${count} 回目を測っています…`);
    rounds.push(await measureRound(launch));
  }

  const host = {
    platform: `${platform()} ${release()}`,
    cpu: cpus()[0]?.model ?? '不明',
    usableCpus: availableParallelism(),
    memoryBytes: totalmem(),
    browser: `${values.channel ?? 'chromium'} ${version}${values.headed ? '' : ' (headless)'}`,
  };
  console.log(`${host.browser} / ${host.platform} / ${host.cpu} × ${host.usableCpus} / ${megabytes(host.memoryBytes)}`);
  console.log(`${values.url} / ${startedAt} / ${count} 回\n`);
  console.log('| 場面 | 中央値 | 範囲 | 受信 |\n|---|---|---|---|');
  for (const phase of Object.keys(PHASES) as Phase[]) console.log(formatPhase(rounds, phase));
  const rss = (key: keyof Round['rssBytes']) => {
    const values = rounds.map((r) => r.rssBytes[key]).filter((v): v is number => v !== null);
    return values.length > 0 ? megabytes(Math.max(...values)) : '測れない OS';
  };
  console.log(
    `\nブラウザ全体のメモリ (最大): C の実行前 ${rss('beforeC')}、初めての実行の後 ${rss('afterFirst')}、停止と再実行の後 ${rss('end')}`
  );
  if (values.out) {
    // `npm run -w` は cwd をパッケージに移す。`--out` は打った場所からの相対パスとして読む
    const path = resolve(process.env.INIT_CWD ?? process.cwd(), values.out);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify({ startedAt, url: values.url, host, rounds }, null, 2)}\n`);
    console.error(`[bench:c] JSON: ${path}`);
  }
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof TypeError)) throw error;
  console.error(`${error.message}\n\n${USAGE}`);
  process.exitCode = 2;
}
