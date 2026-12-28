import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from '@playwright/test';
import { THIRD_PARTY_LICENSES_URL } from '../../app-ui/src/thirdPartyLicensesPath.js';
import { pyodideDir } from '../../code-runtime/src/deliveryPaths.js';
import {
  CLANG_ASSETS_ORIGIN,
  CLANG_BUNDLE_URL,
  P5_RUNNER_CSP,
  PYODIDE_CDN_URL,
  PYODIDE_VERSION,
  PYTHON_RUNNER_CSP,
  SANDBOX_RUNNER_CSP,
} from '../../code-runtime/src/origins.js';
import { effectiveHeaders, parseCsp, parseHeadersFile } from '../../editor/src/config/deliveryHeaders.js';
import { APP_VERSION_PATTERN } from '../../../scripts/app-version.mjs';
import { renderPagesRedirects } from '../../../scripts/pages-redirects.mjs';
import { E2E_BUILD_AUTHOR_ORIGIN, E2E_BUILD_VERIFY_ORIGIN, E2E_PORTS, E2E_PREVIEW_PORTS } from '../ports.js';
import { EditorApp, installTermsAccepted, listProofEntries, readProofJson } from './helpers/app.js';
import {
  authorRoot,
  createOpfsFolder,
  editorGroup,
  examField,
  exportEntry,
  openExamSettings,
  openExportView,
  openFromExplorer,
  saveAllDocuments,
  waitForOpenFolder,
} from './helpers/author.js';
import { C_COURSE_PROGRAMS, expectCourseProgram, openCourseEditor } from './helpers/cCoursePrograms.js';
import { enlargeTerminal, runAndWait, terminalText } from './helpers/cExecution.js';
import { CLANG_WORKER_PATH, findDeliveredAsset } from './helpers/deliveredAssets.js';
import { showTerminal } from './helpers/runArgs.js';
import { readRunOutputs, setRunFiles, textFile } from './helpers/runFiles.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';
import { ORANGE_PNG, saveSketchImage } from './helpers/sketchImage.js';
import { expectWebCliParity, proofNames, VerifyWebApp } from './helpers/verifyWeb.js';
import { loadClassPackage, waitDialogOpen } from './helpers/scenario.js';

/**
 * 本番ビルド (vite build の出力) に対するスモーク。
 *
 * 他の spec はすべて vite dev サーバに対して走るため、**チャンク分割や
 * バンドル変換に起因する退行を原理的に検出できない**。実際に #255 では
 * `vite-plugin-top-level-await` が monaco の関数巻き上げを壊し、本番ビルドの
 * エディタが一切起動しない状態で CI が緑のまま main に載った。
 *
 * この spec だけは `vite preview` (= dist の配信) を対象に、専用の
 * `playwright.build.config.ts` で実行する (`npm run test:build -w @typedcode/e2e`)。
 * 既定の `playwright.config.ts` は testIgnore でこのファイルを外している
 * (dev サーバに対して走らせても目的の退行を検出できないため)。
 *
 * オラクルは「console / pageerror が出ない」「Monaco が実際にマウントされる」
 * 「打鍵がエディタに入る」の 3 点、dev フック (`__tcTestInsertBlock` / `__tcTestSnapshot`) が dist に無いこと、verify の本番ビルド (別の origin の
 * preview。#857) が proof を読んで状態契約の属性を出すこと、author の本番ビルド (別の origin の preview。#858) から配布物を作って
 * editor で解き、verify-cli と verify が検証できること。重い round-trip と判定の中身 (Web↔CLI パリティ) は dev 側の
 * spec (verify-web-*.spec.ts) が担うので、ここには増やさない (AGENTS.md「CI 時間を意識」)。
 * dist には dev フックが無いので、dev 限定 API に依存しないこと。
 *
 * 対象は editor と、別 origin の verify と author (dist 専用スモーク)。
 *
 * author の分離 (#858): editor の dist に `author.html` / `author-assets/` が無く、`/author`・`/author.html`・`/author/…` が
 * author の origin へ 302、author の生成した `_headers` どおりの CSP (Turnstile と API を許さない) と COOP / COEP、
 * author の origin で `showDirectoryPicker` を OPFS に差し替えて実際のボタンから教材フォルダを開き、初期コードを試して
 * `.tcclass` を書き出し、editor で解いた proof を verify-cli と verify で検証する round-trip。
 *
 * 本番の配信ヘッダ (#411 / #897): 生成した `_headers` の規則とパスごとの preview のヘッダの一致 (アプリ・runner のページ・
 * Wasmer の worker で CSP がちょうど 1 つ)、アプリの CSP に `'unsafe-inline'` / `'unsafe-eval'` が無いこと、COEP / CORP が
 * パスごとに決めた値であることと `/seb/casual` での JS の実行 (#1049)、JS / TS の実行が runner のページで動くこと、
 * 全 spec で CSP の違反 0 件 (`afterEach`)。
 *
 * Python (Pyodide) は本体を自分の配信物から読み、使うまで読まず、editor と author のどちらでも外の CDN に取りに行かない (#1414)。
 *
 * 配布物の作業スペースの深い URL (`/w/class/…`) で記録と TS の実行が動くこと (#646)、試験の作業スペースの URL
 * (`/w/exam/…`) で解錠のゲートまで起動すること (#889)。
 *
 * アイコン (#1413 / #1446): 3 つのアプリとも自分の origin の font で描き、CDN へ要求しないこと。editor は Font Awesome と、左端のバーの Codicons (#1551) (配信する CSS に
 * ライセンスのコメントが残る)、検証 Web と作問画面は Codicons で、Font Awesome を配らないこと。
 *
 * 配信中の版 (#1506): 3 つのアプリとも `/version.json` が、画面に埋め込んだ版とコミットを、別の origin から読めてキャッシュされない形で
 * 返すこと。開発者向けの状況ページ (`/status/`) は、開発版だけに渡す環境変数の無いこのビルドには含まれないこと。
 *
 * ライセンスの一覧 (#1415): 3 つのアプリとも、画面のリンクから、配っている外部のソフトウェアのライセンス文を新しいタブで開けること。
 *
 * `@nightly` の C / C++ の hello・入力ファイルと生成物 (#705)・C の代表教材 (#1291)・Python (@wasmer/sdk の worker は本番ビルドでしか壊れない
 * = #364) は PR ゲートの test:build から外し、毎晩だけ回す (#589)。
 */

/** `vite preview` が配る editor の dist */
const EDITOR_DIST = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../editor/dist');
/** verify の dist。deploy と同じく editor の dist に重ねず、verify の `vite preview` が別の origin で配る (#857) */
const VERIFY_DIST = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../verify/dist');
/** verify の preview の origin (playwright.build.config.ts が editor と author のビルドに `VITE_VERIFY_URL` として渡す) */
const VERIFY_ORIGIN = E2E_BUILD_VERIFY_ORIGIN;
/** author の dist。deploy と同じく editor の dist に重ねず、author の `vite preview` が別の origin で配る (#858) */
const AUTHOR_DIST = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../author/dist');
/** author の preview の origin (playwright.build.config.ts が editor のビルドに `VITE_AUTHOR_URL` として渡す) */
const AUTHOR_ORIGIN = E2E_BUILD_AUTHOR_ORIGIN;
/** author の assets (author の `build.assetsDir` は Vite の既定の `assets`。#858) */
const AUTHOR_ASSETS = join(AUTHOR_DIST, 'assets');
/**
 * C / C++ の実行系の Worker と Wasmer の worker・glue を置く assetsDir の下のディレクトリ (#897。code-runtime の
 * `deliveryPaths.ts` の `WASM_RUNTIME_DIR`)。`_headers` がここにだけ `'unsafe-eval'` を足す
 */
const WASM_RUNTIME = 'wasm-runtime';
/** 部品 (`/assets/*`) のキャッシュ。止めた C の次の実行が、通信の無い間も Worker を起こし直せる (#1469) */
const ASSETS_CACHE_CONTROL = 'public, max-age=86400';
/** Pyodide の本体のパス (editor と author のどちらの配信物でも同じ。#1414) */
const PYODIDE_PATH = `/${pyodideDir(PYODIDE_VERSION)}/`;
/** Pyodide の本体の配信のヘッダ (版がパスに入るので長くキャッシュさせる) */
const PYODIDE_HEADERS = { 'cache-control': 'public, max-age=31536000, immutable' };

/** dist の `dir` の下 (サブディレクトリを含む) の JS の、`dir` からの相対パス */
function jsFilesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.js'));
}

/**
 * CSP (#411 / #897) の違反を数える。本番の CSP は生成した `_headers` と `vite preview` のヘッダ (vite.config.ts の
 * `deliveryHeadersFile` が同じ規則をパスごとに当てる) で同じ値になる。違反はブラウザが違反した文書・Worker の console に
 * 出すので、page (runner のページの iframe を含む) と page の Worker の console から拾う。runner の中の Blob の Worker の
 * 違反が console に届かなくても、そこで止まると実行が success にならないので、実行の spec が拾う。
 * どの spec でも違反は 0 件でなければならない。
 */
const CSP_VIOLATION = /Content Security Policy/i;

function watchCspViolations(page: Page): string[] {
  const violations: string[] = [];
  const record = (where: string, text: string) => {
    if (CSP_VIOLATION.test(text)) violations.push(`${where}: ${text}`);
  };
  page.on('console', (msg) => record(msg.location().url || 'page', msg.text()));
  page.on('pageerror', (err) => record('pageerror', err.message));
  page.on('worker', (worker) => worker.on('console', (msg) => record(worker.url(), msg.text())));
  return violations;
}

let cspViolations: string[] = [];
test.beforeEach(({ page }) => {
  cspViolations = watchCspViolations(page);
});
test.afterEach(() => {
  expect(cspViolations, cspViolations.join('\n')).toEqual([]);
});

test('production build: エディタが console エラーなくマウントし打鍵できる', async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  // Cloudflare Web Analytics のビーコン (cloudflareinsights.com) は preview には
  // 存在しないが、将来 dist に混ざっても本件と無関係なので除外しておく。
  const isIrrelevant = (text: string) => /cloudflareinsights\.com|cdn-cgi\/rum/.test(text);

  page.on('console', (msg) => {
    if (msg.type() === 'error' && !isIrrelevant(msg.text())) consoleErrors.push(msg.text());
  });
  // Uncaught TypeError はここに来る (#255 の `Class extends value undefined` / `Le is not a function`)。
  page.on('pageerror', (err) => {
    if (!isIrrelevant(err.message)) pageErrors.push(err.message);
  });

  await page.goto('/casual');

  // ① Monaco が実際にマウントされる。#255 では .monaco-editor が生えないまま止まった。
  // ここで落ちると素の TimeoutError になり原因が見えないので、収集済みのエラーを添えて投げ直す。
  const collected = () => `pageerror:\n${pageErrors.join('\n')}\nconsole.error:\n${consoleErrors.join('\n')}`;
  try {
    await page.locator('.monaco-editor .view-lines').first().waitFor({ state: 'visible', timeout: 30_000 });
  } catch (cause) {
    throw new Error(`Monaco がマウントされなかった (#255 と同じ症状)。\n${collected()}`, { cause });
  }

  // ② イベント記録が動いている (#0 humanAttestation で 1 以上になる)。
  await expect
    .poll(
      async () => {
        const txt = (await page.locator('#event-count').textContent()) ?? '0';
        return Number.parseInt(txt.replace(/[^0-9]/g, ''), 10) || 0;
      },
      { timeout: 30_000 }
    )
    .toBeGreaterThan(0);

  // ③ 1 文字打てて、それがエディタに入る。
  await page.locator('.monaco-editor .view-lines').first().click();
  await page.keyboard.type('int main(){return 0;}');
  await expect(page.locator('.monaco-editor .view-lines').first()).toContainText('int main');

  // ④ console / page エラーが 1 件も出ていない。これが #255 の再現オラクル。
  expect(pageErrors, collected()).toEqual([]);
  expect(consoleErrors, collected()).toEqual([]);

  // ⑤ E2E 専用の dev フック (main.ts の `import.meta.env.DEV` ガード内) が dist に残っていない。
  // ガードが外れると、本番で任意の一括挿入 (`__tcTestInsertBlock`) や内部状態の読み出しができてしまう (#433)。
  const hooks = await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    return {
      insertBlock: typeof w.__tcTestInsertBlock,
      snapshot: typeof w.__tcTestSnapshot,
      forgeTemplateInjection: typeof w.__tcTestForgeTemplateInjection,
      editor: typeof w.__tcTestEditor,
      // export の容量の測定 (#628) 用の水増し。本番に残るとイベント列を書き換えられる
      capacity: typeof w.__tcTestCapacity,
    };
  });
  expect(hooks).toEqual({
    insertBlock: 'undefined',
    snapshot: 'undefined',
    forgeTemplateInjection: 'undefined',
    editor: 'undefined',
    capacity: 'undefined',
  });
});

/**
 * 未知パス (not-found 画面、#644) の初期ロードで取得してはいけないもの (#302)。entry.ts は not-found では
 * main.ts を dynamic import しないので、Monaco の worker・実行系・xterm・Wasmer は 1 つも来ないはず。
 * Monaco 本体は共有 chunk に合流して名前で引けないので、`.monaco-editor` の個数と `editor.worker`
 * (Monaco が生成されると必ず取りに行く) の不在で見る。
 */
const EDITOR_ONLY_ASSETS = [
  /editor\.api/,
  /editor\.worker/,
  /CodeExecutionController/,
  /CTerminal/,
  /clangWorker/i,
  /wasmer/i,
  /\.wasm$/,
];

test('production build: 未知パスの not-found 画面はエディタ本体を読み込まずに / へのリンクだけを描く', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const requested: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('request', (req) => requested.push(new URL(req.url()).pathname));

  const app = new EditorApp(page);
  await page.goto('/exsm');
  await expect.poll(() => app.appState()).toBe('not-found');
  await expect(page.locator('#not-found-page a')).toHaveAttribute('href', '/');
  // テーマは editor と同じ設定で付く (Playwright の既定の配色は light)。main.ts を読まなくても落とさない
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  // 遅れて来る取得も拾う
  await page.waitForLoadState('networkidle');

  await expect(page.locator('.monaco-editor')).toHaveCount(0);
  const leaked = requested.filter((path) => EDITOR_ONLY_ASSETS.some((re) => re.test(path)));
  expect(leaked, `not-found で取得した URL:\n${requested.join('\n')}`).toEqual([]);
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});

test('production build: / を開くと練習のエディタが直接開き、Monaco は 1 個だけ生成される', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  const workerFetches: string[] = [];
  page.on('request', (req) => {
    if (/editor\.worker/.test(req.url())) workerFetches.push(req.url());
  });

  const app = new EditorApp(page);
  await page.goto('/');
  await app.waitReady();
  await expect.poll(() => app.appState()).toBe('ready');
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'casual');

  await expect(page.locator('.monaco-editor')).toHaveCount(1);
  expect(workerFetches, workerFetches.join('\n')).toHaveLength(1);
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

/**
 * C / C++ の実行系 (#617) の取得。メイン側の代理 (`ClangWorkerExecutor`) と専用の Worker (`clangWorker`。CExecutor /
 * CppExecutor と Wasmer の SDK を含む。#711)、Wasmer の glue・worker・wasm、clang の bundle。最初の C / C++ の実行まで、
 * どれも取りに行かない
 */
const C_RUNTIME_ASSETS = [/clangWorker/i, /CExecutor/, /CppExecutor/, /wasmer/i, /browser-worker/, /\/wasm-runtime\//];

test('production build: JS だけの起動と編集では C / C++ の実行系 (Wasmer・clang) を取りに行かない (#617)', async ({
  page,
}) => {
  // 照合の名前が配信物から消えたら (チャンク名の変更)、この検査は何も見なくなるので先に落とす
  const assets = readdirSync(join(EDITOR_DIST, 'assets'));
  expect(assets.filter((name) => /^ClangWorkerExecutor-.*\.js$/.test(name))).toHaveLength(1);
  // C / C++ の実行系の Worker は Wasmer の worker と同じディレクトリに出る (#897)
  expect(
    readdirSync(join(EDITOR_DIST, 'assets', WASM_RUNTIME)).filter((name) => /^clangWorker-.*\.js$/.test(name))
  ).toHaveLength(1);
  expect(assets.filter((name) => /^wasmer_sdk_js_bg-.*\.wasm$/.test(name))).toHaveLength(1);
  // C / C++ の実行系の dev 限定のトレース (`__tcClangTrace`。#711) は `import.meta.env.DEV` のガードごと除去される
  const traced = jsFilesUnder(join(EDITOR_DIST, 'assets')).filter((name) =>
    readFileSync(join(EDITOR_DIST, 'assets', name), 'utf8').includes('__tcClangTrace')
  );
  expect(traced).toEqual([]);

  // 万一取りに行っても外部へは出さない (要求そのものは記録に残る)
  await page.route(CLANG_ASSETS_ORIGIN + '/**', (route) => route.abort('blockedbyclient'));
  const requested: string[] = [];
  page.on('request', (req) => requested.push(req.url()));

  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('javascript');
  await app.focusEditor();
  await page.keyboard.type('console.log(6 * 7);');
  await expect.poll(() => app.eventCount(), { timeout: 30_000 }).toBeGreaterThan(1);
  await page.waitForLoadState('networkidle');

  const leaked = requested.filter(
    (url) => url.startsWith(CLANG_ASSETS_ORIGIN + '/') || C_RUNTIME_ASSETS.some((re) => re.test(new URL(url).pathname))
  );
  expect(leaked, `JS だけの利用で取得した URL:\n${requested.join('\n')}`).toEqual([]);
});

/**
 * staging の検査 (deployed.spec.ts) は、C / C++ の Worker のパスを配信物の chunk からたどって探す。その検査は main への push の後に
 * しか走らないので、圧縮の出力の形が変わってたどれなくなったことを、ここで merge の前に見つける (#1378)
 */
test('production build: C / C++ の Worker のパスを、/ の HTML から chunk の参照をたどって見つけられる (#1378)', async ({
  request,
}) => {
  const path = await findDeliveredAsset(request, CLANG_WORKER_PATH);
  expect(readdirSync(join(EDITOR_DIST, 'assets', WASM_RUNTIME))).toContain(basename(path));
});

/**
 * 記録の仕様の dev 限定の上書き (#935) は本番に残さない。上書きの名前 (URL のクエリと localStorage のキー) は
 * `import.meta.env.DEV` のガードごと dist から消え、legacy を書いても本番は既定の typing-proof@2 で記録する (#1386)。
 */
test('production build: 記録の仕様の dev 限定の上書きが dist に残らず、legacy に戻せない (#935 / #937)', async ({
  page,
}) => {
  const assets = readdirSync(join(EDITOR_DIST, 'assets')).filter((name) => name.endsWith('.js'));
  expect(assets.length, 'editor-assets に JS が無い (assetsDir が変わった)').toBeGreaterThan(0);
  const leaked = assets.filter((name) => {
    const text = readFileSync(join(EDITOR_DIST, 'assets', name), 'utf8');
    return text.includes('tcProofSpec') || text.includes('typedcode.dev.proofSpec');
  });
  expect(leaked).toEqual([]);

  await page.addInitScript(() => {
    window.localStorage.setItem('typedcode.dev.proofSpec', 'legacy');
  });
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int a = 1;\n');
  await app.waitForSynced();
  const proof = await readProofJson(await app.exportAllTabs());
  expect(
    [proof.kind, proof.specVersion],
    '本番では localStorage に legacy を書いても既定の typing-proof@2 の proof (legacy は kind を持たない)'
  ).toEqual(['typing-proof', 2]);
});

/**
 * 本番ビルドは追跡用の console.log / info / debug だけを消し、warn / error は障害の手掛かりとして残す (#1337)。
 * アプリのログは `[部品名]` で始まるので、その形の呼び出しを dist の全部の JS (Worker のバンドルを含む) から探す
 * (Monaco などの依存が関数の値として持つ `console.log` は対象にしない)。
 */
for (const { app, dist, kept } of [
  { app: 'editor', dist: EDITOR_DIST, kept: '[Export] Pre-export verification failed' },
  { app: 'author', dist: AUTHOR_DIST, kept: '[verification] run failed' },
  { app: 'verify', dist: VERIFY_DIST, kept: '[VerificationQueue] Worker error' },
]) {
  test(`production build: ${app} の dist に console.error / warn が残り、console.log / info / debug は残らない (#1337)`, () => {
    const texts = jsFilesUnder(dist).map((name) => readFileSync(join(dist, name), 'utf8'));
    const calls = (methods: string) =>
      texts.flatMap((text) => text.match(new RegExp(`console\\.(?:${methods})\\(\\s*["'\`]\\[[^"'\`]*`, 'g')) ?? []);

    expect(calls('error').filter((call) => call.includes(kept))).not.toEqual([]);
    expect(calls('warn')).not.toEqual([]);
    expect(calls('log|info|debug')).toEqual([]);
    expect(texts.filter((text) => text.includes('[SessionStorage] Database initialized'))).toEqual([]);
  });
}

/**
 * アイコンは 3 つのアプリとも自分の配信物から読む (#1413)。editor は Font Awesome と Codicons (左端のバーとメニュー。#1551)、
 * 検証 Web と作問画面は Codicons (#1446)。
 * CDN を止めるネットワークでアイコンだけのボタンが空にならないことと、画面を開いたことが CDN に伝わらないことの検査。font は使う
 * 文字が画面にあるときだけ読まれるので、`document.fonts` で loaded になれば、最初の画面のアイコンが自分の origin の font で描けている。
 * CSP の違反 0 件は afterEach が見る。
 */
const EDITOR_ORIGIN = `http://localhost:${E2E_PREVIEW_PORTS.editor}`;

/** 画面を開き、`family` の font (太さ `weight`) の読み込みが済むまで待って、要求した URL を返す */
async function openAndWaitForIcons(page: Page, url: string, family: string, weight: string): Promise<URL[]> {
  const requested: string[] = [];
  page.on('request', (req) => requested.push(req.url()));
  await page.goto(url);
  const statuses = () =>
    page.evaluate(
      ([family, weight]) =>
        [...document.fonts]
          .filter((face) => face.family.replaceAll('"', '') === family && face.weight === weight)
          .map((face) => face.status),
      [family, weight] as const
    );
  // 作問画面では Monaco も `codicon` を宣言するので、2 つのうち使われる方だけが読まれる
  await expect.poll(statuses).toContain('loaded');
  await page.waitForLoadState('networkidle');
  expect(await statuses()).not.toContain('error');
  return requested.map((url) => new URL(url));
}

test('production build: editor のアイコンは自分の配信物の Font Awesome で描かれ、cdnjs へは要求しない (#1413)', async ({
  page,
}) => {
  const urls = await openAndWaitForIcons(page, `${EDITOR_ORIGIN}/casual`, 'Font Awesome 6 Free', '900');
  expect(urls.filter((url) => url.hostname === 'cdnjs.cloudflare.com').map(String)).toEqual([]);
  const solidOrigins = urls.filter((url) => /fa-solid-900.*\.woff2$/.test(url.pathname)).map((url) => url.origin);
  expect(solidOrigins, urls.join('\n')).toEqual([EDITOR_ORIGIN]);
});

test('production build: editor の左端のバーのアイコンは自分の配信物の Codicons で描かれる (#1551)', async ({
  page,
}) => {
  const urls = await openAndWaitForIcons(page, `${EDITOR_ORIGIN}/casual`, 'codicon', 'normal');
  const fonts = urls.filter((url) => /\/codicon[^/]*\.ttf$/.test(url.pathname));
  expect([...new Set(fonts.map((url) => url.origin))], urls.join('\n')).toEqual([EDITOR_ORIGIN]);
  await expect(page.locator('#toggle-explorer-btn i')).toHaveCSS('font-family', 'codicon');
});

test('production build: editor の配信する CSS に Font Awesome Free のライセンスのコメントが残る (#1413)', () => {
  const styles = readdirSync(join(EDITOR_DIST, 'assets'))
    .filter((name) => name.endsWith('.css'))
    .map((name) => ({ name, css: readFileSync(join(EDITOR_DIST, 'assets', name), 'utf8') }))
    .filter(({ css }) => /@font-face\s*\{[^}]*Font Awesome/.test(css));
  expect(styles.length, 'Font Awesome の font を宣言する CSS が dist に無い').toBeGreaterThan(0);
  for (const { name, css } of styles) {
    const license = (css.match(/\/\*![\s\S]*?\*\//g) ?? []).find((text) => text.includes('Font Awesome Free'));
    expect(license, name).toContain('https://fontawesome.com/license/free');
    expect(license, name).toContain('Copyright');
  }
});

for (const { app, origin, dist } of [
  { app: 'verify', origin: VERIFY_ORIGIN, dist: VERIFY_DIST },
  { app: 'author', origin: AUTHOR_ORIGIN, dist: AUTHOR_DIST },
]) {
  test(`production build: ${app} のアイコンは自分の配信物の Codicons で描かれ、Font Awesome は読まない (#1446)`, async ({
    page,
  }) => {
    const urls = await openAndWaitForIcons(page, `${origin}/`, 'codicon', 'normal');
    const fonts = urls.filter((url) => /\/codicon[^/]*\.ttf$/.test(url.pathname));
    expect([...new Set(fonts.map((url) => url.origin))], urls.join('\n')).toEqual([origin]);
    const fontAwesome = /font-?awesome|\/fa-(?:solid|regular|brands)|cdnjs\.cloudflare\.com/i;
    expect(urls.map(String).filter((url) => fontAwesome.test(url))).toEqual([]);
  });

  test(`production build: ${app} の配信物に Font Awesome の CSS と font が入らない (#1446)`, () => {
    const contents = (root: string) => {
      const names = readdirSync(root, { recursive: true, encoding: 'utf8' });
      return names
        .filter((name) => /\.(?:css|txt)$/.test(name))
        .map((name) => readFileSync(join(root, name), 'utf8'))
        .concat(names)
        .filter((text) => /font ?-?awesome|(?:^|\/)fa-(?:solid|regular|brands)-/i.test(text))
        .map((text) => text.slice(0, 80));
    };
    // 目印が今も当たることを、使っている editor の配信物で確かめる
    expect(contents(EDITOR_DIST).length).toBeGreaterThan(1);
    expect(contents(dist)).toEqual([]);
  });
}

/**
 * 外部のソフトウェアのライセンスの一覧 (#1415)。3 つのアプリとも、画面のリンクから新しいタブで、自分の origin の静的なテキストとして
 * 開ける。中身は、アプリごとに実際に配るものの文が全文で載ること (Worker にだけ入る Wasmer SDK、CSS からだけ読むアイコン、npm の依存と
 * して見えない LLVM・Pyodide と、p5 に束ねられているものを含む) と、配らないものが載らないことを見る。集め方の細かい場合は app-ui の `thirdPartyLicenses.test.ts`。
 */
const openAbout = async (page: Page): Promise<void> => {
  await page.locator('#settings-btn').click();
  await page.locator('#about-btn').click();
};
const CODE_RUNNING_APP_LICENSES = {
  'monaco-editor': 'Microsoft Corporation',
  '@wasmer/sdk': 'Wasmer',
  'LLVM, Clang and LLD': 'LLVM Exceptions to the Apache 2.0 License',
  'wasi-libc': 'Clément Vasseur',
  Pyodide: 'Mozilla Public License Version 2.0',
  CPython: 'PYTHON SOFTWARE FOUNDATION LICENSE VERSION 2',
  p5: 'GNU LESSER GENERAL PUBLIC LICENSE',
  // p5.min.js に束ねられているもの (#1439)
  'opentype.js': 'Copyright (c) 2017 Frederik De Bleser',
};
const CODICONS = { '@vscode/codicons': 'Attribution 4.0 International' };
for (const { app, url, openMenu, listed, notListed } of [
  {
    app: 'editor',
    url: '/casual',
    openMenu: openAbout,
    listed: { ...CODE_RUNNING_APP_LICENSES, ...CODICONS, '@fortawesome/fontawesome-free': 'SIL OPEN FONT LICENSE' },
    notListed: ['chart.js', 'vite', 'vitest'],
  },
  {
    app: 'verify',
    url: `${VERIFY_ORIGIN}/`,
    openMenu: openAbout,
    listed: {
      'chart.js': 'Copyright (c) 2014-2024 Chart.js Contributors',
      ...CODICONS,
    },
    notListed: [
      'monaco-editor',
      '@wasmer/sdk',
      'LLVM, Clang and LLD',
      'Pyodide',
      'p5',
      'vite',
      'vitest',
      '@fortawesome/fontawesome-free',
    ],
  },
  {
    app: 'author',
    url: `${AUTHOR_ORIGIN}/`,
    // 作問画面に About は無く、設定メニューに出ている
    openMenu: (page: Page) => page.locator('#settings-btn').click(),
    listed: { ...CODE_RUNNING_APP_LICENSES, ...CODICONS },
    notListed: ['chart.js', 'vite', 'vitest', '@fortawesome/fontawesome-free'],
  },
]) {
  test(`production build: ${app} の画面から、配っている外部のソフトウェアのライセンス文を開ける (#1415)`, async ({
    page,
    context,
  }) => {
    await page.goto(url);
    await openMenu(page);
    const opened = context.waitForEvent('page');
    await page.locator(`a[href="${THIRD_PARTY_LICENSES_URL}"]:visible`).click();
    const tab = await opened;
    await tab.waitForLoadState();
    expect(tab.url()).toBe(new URL(THIRD_PARTY_LICENSES_URL, page.url()).href);
    const { type, charset, text } = await tab.evaluate(() => ({
      type: document.contentType,
      charset: document.characterSet,
      text: document.body.textContent ?? '',
    }));
    expect({ type, charset }).toEqual({ type: 'text/plain', charset: 'UTF-8' });
    expect(text).toContain('TypedCode 自身のライセンスは MIT です');

    // 1 項目は `====` の行と「名前 版」の行で始まる
    const sections = new Map(
      text
        .split(/^={80}\n/m)
        .slice(1)
        .map((section) => [section.slice(0, section.indexOf('\n')).replace(/ [^ ]+( \(\w+\))?$/, ''), section])
    );
    for (const [name, words] of Object.entries(listed)) expect(sections.get(name), name).toContain(words);
    expect([...sections.keys()].filter((name) => notListed.includes(name))).toEqual([]);
  });
}

/**
 * 検証 Web は app-ui の画面部品だけを使い、Monaco と markdown (marked・DOMPurify) を取り込まない (#1339)。
 * 目印は、その部品を必ず含む author の dist でも探し、依存を上げて目印のほうが消えたことに気づけるようにする。
 */
test('production build: verify の dist に Monaco と markdown の描画が入らない (#1339)', () => {
  const markers = {
    Monaco: 'monaco-editor',
    marked: 'https://github.com/markedjs/marked',
    DOMPurify: 'ALLOWED_URI_REGEXP',
  };
  const found = (dist: string) => {
    const texts = jsFilesUnder(dist).map((name) => readFileSync(join(dist, name), 'utf8'));
    return Object.entries(markers).flatMap(([name, marker]) =>
      texts.some((text) => text.includes(marker)) ? [name] : []
    );
  };
  expect(found(AUTHOR_DIST), '目印が古い').toEqual(Object.keys(markers));
  expect(found(VERIFY_DIST)).toEqual([]);
});

test('production build: author に教材フォルダの dev 限定フックが残っていない', async ({ page }) => {
  // dev フック `__tcTestAuthorWorkspace` (author の main.ts の `import.meta.env.DEV` ガード内の dynamic import。#795) は
  // 任意のハンドルを教材フォルダとして覚えさせられるので、本番に残してはいけない。author は自分の origin の `/` で開く (#858)。
  // dev では mount の後に dynamic import で入るので、通信が落ち着くまで待つ
  await page.goto(`${AUTHOR_ORIGIN}/`);
  // 覚えているフォルダが無いので起動画面になる (#796。前回のフォルダの再開を待ち終えた印)
  await expect(page.locator('#author-root')).toHaveAttribute('data-workspace-state', 'welcome');
  await page.waitForLoadState('networkidle');
  const hook = await page.evaluate(() => typeof (window as unknown as Record<string, unknown>).__tcTestAuthorWorkspace);
  expect(hook).toBe('undefined');

  // 検証の偽の実行の入口 (`verification/fakeRunner.ts`。#799) はフックからしか読まれないので、dist の JS に
  // その文字列が無いことも見る (フックの外から import されるようになったら気付く)
  // (author 自身の assets を見る。editor の assets にも無いことを併せて見る)
  const authorJs = readdirSync(AUTHOR_ASSETS).filter((file) => file.endsWith('.js'));
  expect(authorJs.length, 'author の assets に JS が無い (assetsDir が変わった)').toBeGreaterThan(0);
  const leaked = [
    ...authorJs.map((file) => join(AUTHOR_ASSETS, file)),
    ...readdirSync(join(EDITOR_DIST, 'assets'))
      .filter((file) => file.endsWith('.js'))
      .map((file) => join(EDITOR_DIST, 'assets', file)),
  ].filter((file) => readFileSync(file, 'utf8').includes('[fake] no entry for'));
  expect(leaked).toEqual([]);
});

/**
 * 作問画面の書き出しの形式の dev 限定の上書き (#936) も本番に残さない。editor の `tcProofSpec` と同じ名前の
 * 上書き (URL のクエリと localStorage のキー) は `import.meta.env.DEV` のガードごと author の dist から消える。
 * 上書きを読む処理が dist に無いので、localStorage に書いても本番は既定の exam-package@2 を書く (#1402)。
 */
test('production build: 書き出しの形式の dev 限定の上書きが author の dist に残らない (#936 / #937)', async () => {
  const authorJs = readdirSync(AUTHOR_ASSETS).filter((file) => file.endsWith('.js'));
  expect(authorJs.length, 'author の assets に JS が無い (assetsDir が変わった)').toBeGreaterThan(0);
  const leaked = authorJs.filter((file) => {
    const text = readFileSync(join(AUTHOR_ASSETS, file), 'utf8');
    return text.includes('tcProofSpec') || text.includes('typedcode.dev.proofSpec');
  });
  expect(leaked).toEqual([]);
});

test('production build: エディタ本体の chunk を取得できないとき、スピナーのまま止めずに起動失敗の画面を出す', async ({
  page,
  request,
}) => {
  // index.html が静的に読む JS (entry と modulepreload) だけを通し、entry.ts が dynamic import する
  // main.ts 側の chunk をすべて落とす (不安定な網で main の chunk が届かない状況)。chunk 名は
  // ビルドで変わるので、名前ではなく index.html から決める。
  const html = await (await request.get('/casual')).text();
  const staticScripts = new Set(
    [...html.matchAll(/<(?:script|link)[^>]+(?:src|href)="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1])
  );
  expect(staticScripts.size, html).toBeGreaterThan(0);
  await page.route('**/assets/*.js', (route) => {
    const path = new URL(route.request().url()).pathname;
    return staticScripts.has(path) ? route.continue() : route.abort();
  });

  const app = new EditorApp(page);
  await page.goto('/casual');
  await expect.poll(() => app.openDialogs(), { timeout: 30_000 }).toEqual(['boot-failure']);
  await expect(page.locator('#boot-failure-reload-btn')).toBeVisible();
  expect(await app.appState()).toBe('initializing');
});

// 直接アクセスで editor が起動する (#302)。casual は先頭のテストが打鍵まで見ている。
for (const [mode, firstState] of [
  ['class', 'ready'],
  ['exam', 'gate'],
] as const) {
  test(`production build: /${mode} に直接アクセスすると editor が起動する`, async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const app = new EditorApp(page);
    // 試験の画面共有の選択は、選んだ試験の作業スペースに移ってから出る (#889)
    await app.openModeFresh(mode, { screenShare: mode === 'exam' ? undefined : 'optOut', waitReady: false });
    await expect.poll(() => app.appState(), { timeout: 30_000 }).toBe(firstState);
    await expect(page.locator('html')).toHaveAttribute('data-mode', mode);
    await expect(page.locator('.monaco-editor')).toHaveCount(1);
    expect(pageErrors, pageErrors.join('\n')).toEqual([]);
  });
}

/**
 * 配布物の作業スペース (`/w/class/<classId>/<方針>`。#646) は階層の深いパスなので、相対で解決する参照が 1 つでもあると
 * 本番ビルドでだけ壊れる。index.html が返ること、記録 (PoSW の Worker) と TS の実行 (Monaco の worker と runner の
 * ページ) が入口のパスと同じに動くことを見る。`%2F` を含む classId は、パスの区切りとして扱われないことも見る。
 */
test('production build: 配布物の作業スペースの URL に直接アクセスすると、記録と TS の実行が動く (#646)', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  const app = new EditorApp(page);
  await installTermsAccepted(page);
  await page.goto('/w/class/week%2F1/take-home');
  await expect.poll(() => app.appState(), { timeout: 30_000 }).toBe('ready');
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'assignment');

  await page.locator('#welcome-new-file').click();
  await app.waitReady();
  await app.setLanguage('typescript');
  await app.typeCode('const n: number = 6 * 7; console.log("hello-" + n)');
  await app.waitForSynced();

  const terminal = page.locator('#xterm-container');
  await page.locator('#run-code-btn').click();
  await expect(terminal).toHaveAttribute('data-exec-run', '1');
  await expect(terminal).toHaveAttribute('data-exec-state', 'idle', { timeout: 30_000 });
  await expect(terminal).toHaveAttribute('data-exec-outcome', 'success');
  await expect(terminal.locator('.xterm-rows')).toContainText('hello-42');
  expect((await page.evaluate(() => indexedDB.databases())).map((db) => db.name)).toContain(
    'typedcode-session-w:class:week%2F1:take-home'
  );
  expect(errors, errors.join('\n')).toEqual([]);
});

// 試験の作業スペース (#889) も同じ深さのパスなので、直接開いて解錠のゲートまで起動することを見る
test('production build: 試験の作業スペースの URL に直接アクセスすると、その試験の解錠のゲートが出る (#889)', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  const app = new EditorApp(page);
  await installTermsAccepted(page);
  await page.goto('/w/exam/final%2F1/B');
  await app.answerScreenShareChoice('optOut');
  await app.waitExamGateStep('unlock');
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'exam');
  expect((await page.evaluate(() => indexedDB.databases())).map((db) => db.name)).toContain(
    'typedcode-session-w:exam:final%2F1:B'
  );
  expect(errors, errors.join('\n')).toEqual([]);
});

test('production build: 別の origin の verify が、editor で作った proof を読んで判定の状態契約を出す (#857)', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  // proof は本番ビルドの editor で作る (dev フックは使わない)。
  const app = new EditorApp(page);
  await app.openCasualFresh();
  // editor の「証明を検証」のリンクは、ビルドに渡した verify の origin を指す (同じ origin の `/verify/` ではない)
  await expect(page.locator('#settings-dropdown a:has([data-i18n="settings.verifyProof"])')).toHaveAttribute(
    'href',
    `${VERIFY_ORIGIN}/`
  );
  await app.typeCode('int main(){return 0;}\n');
  const zipPath = await app.exportAllTabs();
  const names = (await listProofEntries(zipPath)).map((n) => basename(n));
  expect(names.length).toBeGreaterThan(0);

  // deploy と同じ配置: verify は自分の origin の直下 (base: '/') で、自分の `_headers` の CSP の下で動く
  const web = new VerifyWebApp(page, `${VERIFY_ORIGIN}/`);
  await web.open('fast');
  expect(new URL(page.url()).origin).toBe(VERIFY_ORIGIN);
  const states = await web.load([zipPath]);
  expect(states.length, 'ZIP のファイルがサイドバーに並ぶ').toBeGreaterThan(0);

  // 判定の値そのものは dev 側 (verify-web-parity.spec.ts) が CLI と突き合わせる。ここは「本番ビルドでも
  // 検証 Worker が動いて判定まで届き、状態契約の属性が出る」ことだけを見る。
  for (const v of await web.readVerdicts(names)) {
    expect(v.status, JSON.stringify(v)).not.toBe('error');
    expect(['proven', 'partial'], JSON.stringify(v)).toContain(v.integrity);
    expect(v.temporal, JSON.stringify(v)).not.toBeNull();
    expect(['true', 'false'], JSON.stringify(v)).toContain(v.pureTyping);
    expect(['verified', 'noted', 'partial'], JSON.stringify(v)).toContain(v.level);
  }
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

/**
 * verify を editor の配信物から分けたこと (#857)。editor の dist に `verify/` が無く (deploy は editor の dist をそのまま送る)、
 * verify の dist は自分の origin の直下 (`base: '/'`) のアセットを指し、editor と author のビルドは verify の origin を焼き込む。
 */
test('production build: editor の配信物に verify が入らず、verify は自分の origin の直下のアセットを指す (#857)', () => {
  expect(existsSync(join(EDITOR_DIST, 'verify')), 'editor の dist に verify/ がある').toBe(false);

  const html = readFileSync(join(VERIFY_DIST, 'index.html'), 'utf8');
  const assets = [
    ...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g),
    ...html.matchAll(/<link\b[^>]*\brel="(?:stylesheet|modulepreload)"[^>]*\bhref="([^"]+)"/g),
  ]
    .map((m) => String(m[1]))
    .filter((url) => !/^https?:\/\//.test(url));
  expect(assets.length, html).toBeGreaterThan(0);
  for (const url of assets) expect(url, 'verify のアセットは自分の origin の /assets/ を指す').toMatch(/^\/assets\//);
  expect(html, 'verify の dist に /verify/ の参照が残っている').not.toContain('"/verify/');
  // 「エディタを開く」のリンクは、ビルドに渡した editor の origin (playwright.build.config.ts の VITE_EDITOR_URL)
  expect(html).toContain(`href="http://localhost:${E2E_PREVIEW_PORTS.editor}/"`);

  // author のビルドも、「証明を検証」のリンクに verify の origin を焼き込む (`import.meta.env.VITE_VERIFY_URL`)
  const authorJs = readdirSync(AUTHOR_ASSETS).filter((file) => file.endsWith('.js'));
  const withVerifyOrigin = authorJs.filter((file) =>
    readFileSync(join(AUTHOR_ASSETS, file), 'utf8').includes(VERIFY_ORIGIN)
  );
  expect(withVerifyOrigin.length, 'author の dist に verify の origin が無い').toBeGreaterThan(0);
});

/**
 * editor の origin に残る旧入口 `/verify` (#857)。editor のビルドは dist の直下に Pages の `_redirects` を出し、`vite preview` は
 * 同じ規則 (scripts/pages-redirects.mjs) で verify の origin へ 302 を返す。query は引き継ぐ (Pages の実際の挙動は
 * post-deploy-check が staging で観測する)。`/verify` で始まるだけの別のパスは転送しない。
 * 生成した `_redirects` の本文は author の旧入口 (#858) も含めて固定する。author の転送は下の author の分離のテストが見る。
 */
test('production build: editor の旧入口 /verify は verify の origin へ 302 で転送する (#857)', async ({ request }) => {
  expect(readFileSync(join(EDITOR_DIST, '_redirects'), 'utf8')).toBe(
    renderPagesRedirects({ verify: VERIFY_ORIGIN, author: AUTHOR_ORIGIN })
  );

  for (const [path, location] of [
    ['/verify', `${VERIFY_ORIGIN}/`],
    ['/verify/', `${VERIFY_ORIGIN}/`],
    ['/verify/?x=1', `${VERIFY_ORIGIN}/?x=1`],
    ['/verify?mode=fast', `${VERIFY_ORIGIN}/?mode=fast`],
  ] as const) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(302);
    expect(response.headers().location, path).toBe(location);
  }
  // `/verify` で始まるだけの別のパスは editor のページ (not-found の画面) のまま
  const other = await request.get('/verifyfoo', { maxRedirects: 0 });
  expect(other.status()).toBe(200);
});

/**
 * author を editor の配信物から分けたこと (#858。受け入れ条件 2)。editor の dist に作問画面の実働ページ (`author.html`) と
 * その assets (`author-assets/`) が無く、editor の origin の旧入口 `/author`・`/author.html` (#807 から #858 までの本番の入口)・
 * `/author/...` は author の origin へ 302 で転送する (query は引き継ぐ)。`/author` で始まるだけの別のパスは転送しない。
 * author の dist は自分の origin の直下 (`base: '/'`) の `/assets/` を指す。
 */
test('production build: editor の配信物に author が入らず、旧入口 /author・/author.html は author の origin へ 302 で転送する (#858)', async ({
  request,
}) => {
  expect(existsSync(join(EDITOR_DIST, 'author.html')), 'editor の dist に author.html がある').toBe(false);
  expect(existsSync(join(EDITOR_DIST, 'author-assets')), 'editor の dist に author-assets/ がある').toBe(false);
  expect(existsSync(join(EDITOR_DIST, 'author')), 'editor の dist に author/ がある').toBe(false);

  for (const [path, location] of [
    ['/author', `${AUTHOR_ORIGIN}/`],
    ['/author/', `${AUTHOR_ORIGIN}/`],
    ['/author.html', `${AUTHOR_ORIGIN}/`],
    ['/author?lang=en', `${AUTHOR_ORIGIN}/?lang=en`],
    ['/author/x?q=1', `${AUTHOR_ORIGIN}/x?q=1`],
  ] as const) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(302);
    expect(response.headers().location, path).toBe(location);
  }
  // `/author` で始まるだけの別のパスは editor のページ (not-found の画面) のまま
  for (const path of ['/authorfoo', '/author-assets/x.js']) {
    const other = await request.get(path, { maxRedirects: 0 });
    expect(other.status(), path).toBe(200);
  }

  // author の dist は自分の origin の直下の assets を指す (editor の dist に重ねていたときの `/author-assets/` を指さない)
  const html = readFileSync(join(AUTHOR_DIST, 'index.html'), 'utf8');
  const assets = [
    ...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g),
    ...html.matchAll(/<link\b[^>]*\brel="(?:stylesheet|modulepreload|icon)"[^>]*\bhref="([^"]+)"/g),
  ]
    .map((m) => String(m[1]))
    .filter((url) => !/^https?:\/\//.test(url));
  expect(assets.length, html).toBeGreaterThan(0);
  for (const url of assets)
    expect(url, 'author のアセットは自分の origin の直下を指す').toMatch(/^\/(assets\/|favicon\.ico$)/);
  // favicon は自分の dist に入る (editor の配信物から借りられない)
  const favicon = await request.get(`${AUTHOR_ORIGIN}/favicon.ico`);
  expect(favicon.status()).toBe(200);
  expect(favicon.headers()['content-type']).toMatch(/icon/);
});

test('production build: JS の実行が sandbox (iframe 内の Worker) で動き、dev 限定の上限の上書きが効かない', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  // runner は srcdoc ではなく、同じ origin の runner のページ (版の付いた URL) を読む (#897)
  const runnerFrames: string[] = [];
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame()) runnerFrames.push(new URL(frame.url()).pathname + new URL(frame.url()).search);
  });

  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('javascript');
  await app.focusEditor();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await page.keyboard.type('console.log("hello-" + (6*7))');

  // dev ビルドなら 1ms でタイムアウトする上書き。本番ビルドでは読まれない (#290)
  await page.evaluate(() => {
    (window as unknown as { __tcExecLimits?: unknown }).__tcExecLimits = { timeoutMs: 1 };
  });

  // 本番の CSP・COEP (credentialless) の下でも sandbox iframe と Blob Worker が動き、success で終わる
  const terminal = page.locator('#xterm-container');
  await page.locator('#run-code-btn').click();
  await expect(terminal).toHaveAttribute('data-exec-run', '1');
  await expect(terminal).toHaveAttribute('data-exec-state', 'idle', { timeout: 30_000 });
  await expect(terminal).toHaveAttribute('data-exec-outcome', 'success');
  await expect(terminal.locator('.xterm-rows')).toContainText('hello-42');
  await expect(page.locator('iframe[data-code-runner]')).toHaveCount(0);
  expect(runnerFrames.filter((url) => /^\/runner\/js\/\?v=[0-9a-f]+$/.test(url))).toHaveLength(1);
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

/** Python の実行が取りに行く Pyodide の本体 (親の画面が読む。#1499) と、外の CDN への要求 (runner の中の Worker の要求も context の request に現れる) */
function watchPyodideRequests(page: Page): { own: Set<string>; cdn: string[] } {
  const seen = { own: new Set<string>(), cdn: [] as string[] };
  page.context().on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith(PYODIDE_PATH)) seen.own.add(url.origin + url.pathname);
    if (url.hostname === 'cdn.jsdelivr.net') seen.cdn.push(request.url());
  });
  return seen;
}

/** `origin` の配信物にある Pyodide の本体の 5 ファイル */
const pyodideFilesOf = (origin: string): string[] =>
  ['pyodide-lock.json', 'pyodide.asm.js', 'pyodide.asm.wasm', 'pyodide.js', 'python_stdlib.zip'].map(
    (name) => `${origin}${PYODIDE_PATH}${name}`
  );

/** Pyodide の読み込みと初期化を含む 1 回目の実行の終わりを待つ上限 */
const PYTHON_FIRST_RUN_TIMEOUT_MS = 90_000;

/**
 * Pyodide の本体は自分の配信物から読む (#1414)。CSP の違反 0 件は afterEach が見る。入力・停止・隔離は `@nightly` (python-isolation.spec.ts と下の Python)。
 */
for (const entry of ['/casual', '/seb/casual']) {
  test(`production build: ${entry} の Python は使うまで Pyodide を読まず、実行は jsDelivr に触れずに自分の配信物だけで動く (#1414)`, async ({
    page,
  }) => {
    const requests = watchPyodideRequests(page);
    const app = new EditorApp(page);
    await page.goto(entry);
    await app.waitReady();
    // 実行系を選んで書いただけでも、別の言語を実行しても、まだ読まない
    await app.setLanguage('javascript');
    await app.focusEditor();
    await page.keyboard.type('console.log("js-" + (6*7))');
    expect(await runAndWait(page, 60_000), await terminalText(page)).toBe('success');
    await app.setLanguage('python');
    await app.focusEditor();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    await page.keyboard.type('print(1)');
    expect([...requests.own]).toEqual([]);

    expect(await runAndWait(page, PYTHON_FIRST_RUN_TIMEOUT_MS), await terminalText(page)).toBe('success');
    await expect.poll(async () => (await terminalText(page)).split('\n').map((line) => line.trim())).toContain('1');
    expect([...requests.own].sort()).toEqual(pyodideFilesOf(new URL(page.url()).origin));
    expect(requests.cdn).toEqual([]);
  });
}

/**
 * p5.js のスケッチ (#1295 / ADR-0706)。本番の CSP・COEP の下で描画が動くこと (違反 0 件は afterEach が見る。`'unsafe-eval'` は
 * 要らない) と、配信物の p5 が npm の配布物のままで、ライセンス文とソースの在処が隣にあること、スケッチが自分の iframe を外の
 * ページへ移してデータを出せないこと (アプリのページの `frame-src`。dev サーバは送らないのでここで見る)。
 */
test('production build: p5.js のスケッチが描画でき、配信する p5 は未改変でライセンス文とソースの在処が付き、外のページへは移れない (#1295)', async ({
  page,
  request,
}) => {
  const npm = (file: string) =>
    readFileSync(fileURLToPath(new URL(`../../../node_modules/p5/${file}`, import.meta.url)), 'utf8');
  expect(await (await request.get('/runner/p5/p5-1.11.10.min.js')).text()).toBe(npm('lib/p5.min.js'));
  expect(await (await request.get('/runner/p5/p5-license.txt')).text()).toBe(npm('license.txt'));
  expect(await (await request.get('/runner/p5/p5-notice.txt')).text()).toContain(
    'https://github.com/processing/p5.js/tree/v1.11.10'
  );

  const requested: string[] = [];
  page.on('request', (req) => requested.push(req.url()));
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('p5js');
  await app.focusEditor();
  await page.keyboard.type(
    'function setup() { createCanvas(100, 100); createSlider(0, 9, 1); } ' +
      'function draw() { circle(9, 9, 9); if (frameCount === 9) console.log("p5-" + 6 * 7); }'
  );
  expect(requested.filter((url) => url.includes('/runner/p5/'))).toEqual([]);
  await page.locator('#run-code-btn').click();
  await expect.poll(() => terminalText(page), { timeout: 30_000 }).toContain('p5-42');
  await expect(page.frameLocator('#drawing-panel iframe').locator('canvas')).toHaveCount(1);
  await page.locator('#stop-code-btn').click();
  await expect(page.locator('#xterm-container')).toHaveAttribute('data-exec-outcome', 'aborted');
  expect(cspViolations, cspViolations.join('\n')).toEqual([]);

  // p5 の関数の中で投げられた例外の理由と行番号 (#1318)。配信が p5 に CORS のヘッダを付けないと、p5 を読めないか、中身が伏せられる
  await app.focusEditor();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await page.keyboard.type('function draw() { image(undefined, 0, 0); }');
  await page.locator('#run-code-btn').click();
  await expect(page.locator('#xterm-container')).toHaveAttribute('data-exec-outcome', 'failure', { timeout: 30_000 });
  await expect
    .poll(() => terminalText(page))
    .toContain("TypeError: Cannot read properties of undefined (reading 'width') (at line 1, column 19)");
  expect(cspViolations, cspViolations.join('\n')).toEqual([]);

  await app.focusEditor();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await page.keyboard.type('location.href = "http://127.0.0.1:9/leak"');
  await page.locator('#run-code-btn').click();
  // 止めたのが frame-src であること (届かなかっただけ、ではないこと) を違反の記録で見る
  await expect.poll(() => cspViolations.join('\n')).toMatch(/frame-src/);
  expect(cspViolations.filter((text) => !/frame-src/.test(text))).toEqual([]);
  cspViolations = [];
});

/**
 * p5.js の素材と画像の保存 (#1297)。本番の CSP・COEP の下で、画像と JSON の読込・描画・PNG の保存・停止が通ること (違反 0 件は
 * afterEach が見る)。
 */
test('production build: p5.js のスケッチが画像と JSON を読んで描き、「画像を保存」で PNG が取れ、停止できる (#1297)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('p5js');
  await app.focusEditor();
  await page.keyboard.type(
    'let photo, settings; ' +
      'function preload() { photo = loadImage("photo.png"); settings = loadJSON("settings.json"); } ' +
      'function setup() { pixelDensity(1); createCanvas(settings.width, settings.height); } ' +
      'function draw() { background(20, 100, 180); image(photo, 0, 0, 64, 64); if (frameCount === 9) console.log("p5-" + 6 * 7); }'
  );
  await showTerminal(page);
  await setRunFiles(page, [
    { name: 'photo.png', bytes: new Uint8Array(Buffer.from(ORANGE_PNG, 'base64')) },
    textFile('settings.json', '{"width":320,"height":200}'),
  ]);
  await page.locator('#run-code-btn').click();
  await expect.poll(() => terminalText(page), { timeout: 30_000 }).toContain('p5-42');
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
  await page.locator('#stop-code-btn').click();
  await expect(page.locator('#xterm-container')).toHaveAttribute('data-exec-outcome', 'aborted');
  await expect(page.locator('iframe[data-code-runner]')).toHaveCount(0);
});

/**
 * SEB 用の入口 (#1049)。COEP `require-corp` の文書では、opaque origin の runner のページと、その script が CORP を返さないと
 * 読めない。本番の CSP と合わせて、cross-origin isolated のまま JS が動くことを見る (C と Python は dev の
 * seb-entry-runtime.spec.ts)
 */
test('production build: SEB 用の入口 (/seb/casual) が cross-origin isolated で開き、JS の実行が success で終わる (#1049)', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  const app = new EditorApp(page);
  await page.goto('/seb/casual');
  await app.waitReady();
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await app.setLanguage('javascript');
  await app.focusEditor();
  await page.keyboard.type('console.log("seb-" + (6*7))');
  expect(await runAndWait(page, 60_000), await terminalText(page)).toBe('success');
  await expect.poll(() => terminalText(page)).toContain('seb-42');
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

/**
 * TS は Monaco の TypeScript の worker で transpile してから、JS と同じ runner のページで動く (#897)。Monaco の worker も
 * runner も、`'unsafe-eval'` の無いアプリの CSP の下で動くこと (違反 0 件は afterEach が見る)
 */
test('production build: TS の実行が transpile されて runner のページの Worker で動き、success で終わる (#897)', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('typescript');
  await app.focusEditor();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await page.keyboard.type('const n: number = 6 * 7; console.log("ts-" + n)');

  const terminal = page.locator('#xterm-container');
  await page.locator('#run-code-btn').click();
  await expect(terminal).toHaveAttribute('data-exec-run', '1');
  await expect(terminal).toHaveAttribute('data-exec-state', 'idle', { timeout: 60_000 });
  await expect(terminal).toHaveAttribute('data-exec-outcome', 'success');
  await expect(terminal.locator('.xterm-rows')).toContainText('ts-42');
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

/** `/version.json` の配信の規則 (#1506)。3 つのアプリで同じ */
const VERSION_FILE_RULE = {
  path: '/version.json',
  detach: ['Cache-Control'],
  headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' },
};

for (const { app, origin, dist, extra } of [
  // API の origin は、このビルドの CSP と同じ workers (playwright.build.config.ts)
  {
    app: 'editor',
    origin: EDITOR_ORIGIN,
    dist: EDITOR_DIST,
    extra: { apiOrigin: `http://localhost:${E2E_PORTS.workers}` },
  },
  { app: 'verify', origin: VERIFY_ORIGIN, dist: VERIFY_DIST, extra: {} },
  { app: 'author', origin: AUTHOR_ORIGIN, dist: AUTHOR_DIST, extra: {} },
]) {
  test(`production build: ${app} の /version.json が、画面と同じ版とコミットを、別の origin から読めキャッシュされない形で返す (#1506)`, async ({
    request,
  }) => {
    const response = await request.get(`${origin}/version.json`);
    expect(response.status()).toBe(200);
    expect(response.headers()).toMatchObject({ 'access-control-allow-origin': '*', 'cache-control': 'no-store' });

    const file = (await response.json()) as Record<string, string>;
    expect(file).toEqual({
      app,
      version: expect.any(String),
      gitCommit: expect.stringMatching(/^[0-9a-f]{7,40}$/),
      gitCommitDate: expect.any(String),
      buildDate: expect.any(String),
      ...extra,
    });
    // TYPEDCODE_VERSION を渡したビルドならその版、渡さなければ dev+<コミット>
    if (!APP_VERSION_PATTERN.test(file.version ?? '')) expect(file.version).toBe(`dev+${file.gitCommit}`);
    expect(Number.isNaN(Date.parse(file.buildDate ?? ''))).toBe(false);
    // 画面が読む版 (バンドルに埋め込んだ `__APP_VERSION__`) と同じ値
    const scripts = jsFilesUnder(join(dist, 'assets')).map((name) => readFileSync(join(dist, 'assets', name), 'utf8'));
    expect(scripts.some((text) => text.includes(file.version ?? ''))).toBe(true);
  });
}

test('production build: 状況ページ (/status/) は、開発版のビルドでなければ dist に含まれない (#1506)', () => {
  const names = readdirSync(VERIFY_DIST, { recursive: true, encoding: 'utf8' });
  expect(names).toContain('index.html');
  expect(names.filter((name) => /status/i.test(name))).toEqual([]);
});

/**
 * 本番の配信ヘッダ (#411 / #897)。`_headers` は editor のビルドが dist の直下に生成する (vite.config.ts の `deliveryHeadersFile`。
 * API の origin がビルドごとに違うので静的なファイルにしない)。deploy.yml は editor の dist をそのまま送るので、この `_headers` は
 * editor のページにだけ掛かる (verify と author は別の origin で自分の `_headers` を持つ。下の verify と author の検査。#857 / #858)。
 * ここでは、生成物の規則 (アプリのページの CSP に `'unsafe-inline'` と `'unsafe-eval'` が無いこと、runner のページと Wasmer の
 * worker だけが CSP を差し替えること) と、preview がアプリのページ・runner のページ・C / C++ の実行系の Worker (#711)・その中の Wasmer の
 * worker (同じ origin の URL の worker は自分の応答の CSP を受ける) に、規則を Pages と同じに当てた値 (`effectiveHeaders`) を
 * 1 つずつ返すことを見る。CSP の中身の細部はユニットテスト (editor の `deliveryHeaders.test.ts`) が固定する。
 * COEP は、SEB 用の入口 (`/seb/…`) の文書と、どの入口も使う部品 (`/assets/*`・`/runner/*`) だけが `require-corp` で、部品は
 * CORP `cross-origin` も返す (#1049)。
 */
test('production build: 生成した _headers の規則どおりの CSP と COOP / COEP を、ページ・runner・Wasmer の worker の配信が返す (#411 / #897)', async ({
  request,
}) => {
  const CSP = 'Content-Security-Policy';
  const COEP = 'Cross-Origin-Embedder-Policy';
  const rules = parseHeadersFile(readFileSync(join(EDITOR_DIST, '_headers'), 'utf8'));
  expect(rules.pop()).toEqual(VERSION_FILE_RULE);
  const coepPaths = ['/seb', '/seb/*', '/assets/*', '/runner/*'];
  const cspPaths = ['/runner/js/*', '/runner/python/*', '/runner/p5/*', `/assets/${WASM_RUNTIME}/*`];
  // Pyodide の本体の規則はキャッシュだけで、COEP と CSP に触れない (値は下の配信の検査で見る。#1414)
  const pyodideRule = rules.pop();
  expect(pyodideRule?.path).toBe(`${PYODIDE_PATH}*`);
  expect(Object.keys(pyodideRule?.headers ?? {}).map((name) => name.toLowerCase())).toEqual(
    Object.keys(PYODIDE_HEADERS)
  );
  expect(rules.map((r) => r.path)).toEqual(['/*', ...coepPaths, ...cspPaths]);
  const app = rules[0]?.headers ?? {};
  expect(app['Cross-Origin-Opener-Policy']).toBe('same-origin');
  expect(app['Cross-Origin-Embedder-Policy']).toBe('credentialless');
  // 後ろの規則は、`/*` の値を外してから自分の値を付ける (Pages は重ねると両方送る)。COEP と CSP は別の規則が持つ。
  // CORS のヘッダを付けるのは p5.js の runner だけ (#1318)
  for (const rule of rules) {
    expect(rule.headers['Access-Control-Allow-Origin'], rule.path).toBe(rule.path === '/runner/p5/*' ? '*' : undefined);
  }
  for (const rule of rules.slice(1)) {
    // 部品 (`/assets/*`) だけは、キャッシュの規則も Pages の既定から差し替える (#1469)
    const cache = rule.path === '/assets/*' ? ['Cache-Control'] : [];
    const replaced = [coepPaths.includes(rule.path) ? COEP : CSP, ...cache];
    expect(rule.detach, rule.path).toEqual(replaced);
    expect(
      Object.keys(rule.headers).filter(
        (name) => name !== 'Cross-Origin-Resource-Policy' && name !== 'Access-Control-Allow-Origin'
      ),
      rule.path
    ).toEqual(replaced);
  }

  const policy = parseCsp(app[CSP] ?? '');
  expect(policy.get('default-src')).toEqual(["'self'"]);
  expect(policy.get('object-src')).toEqual(["'none'"]);
  expect(policy.get('base-uri')).toEqual(["'self'"]);
  expect(policy.get('frame-ancestors')).toEqual(["'self'"]);
  expect(policy.get('script-src')).toContain("'wasm-unsafe-eval'");
  expect(policy.get('script-src')).not.toContain("'unsafe-inline'");
  expect(policy.get('script-src')).not.toContain("'unsafe-eval'");
  expect(policy.get('frame-src')).toContain("'self'");
  // ビルドの VITE_API_URL (playwright.build.config.ts が WORKERS_PORT で workers に向ける) への通信を許す
  expect(policy.get('connect-src')).toContain(`http://localhost:${E2E_PORTS.workers}`);

  // 規則のパスに当たるファイルが実際にある (チャンクの置き場や名前が変わったら、規則が何にも当たらなくなる)
  const find = (dir: string, re: RegExp, what: string) => {
    const name = readdirSync(join(EDITOR_DIST, dir)).find((n) => re.test(n));
    expect(name, `${what} が ${dir} に無い`).toBeDefined();
    return `/${dir}/${name}`;
  };
  const runnerScript = find('runner/js', /^runner-[0-9a-f]+\.js$/, 'JS の runner のスクリプト');
  const wasmerWorker = find(`assets/${WASM_RUNTIME}`, /^browser-worker-.*\.js$/, 'Wasmer の worker');
  // C / C++ の実行系の専用 Worker (#711)。Wasmer の worker はこの Worker の中から起こす nested worker
  const clangWorker = find(`assets/${WASM_RUNTIME}`, /^clangWorker-.*\.js$/, 'C / C++ の実行系の Worker');

  const poswWorker = find('assets', /^poswWorker-.*\.js$/, 'PoSW の Worker');

  const part = { coep: 'require-corp', corp: 'cross-origin' };
  const expected: [path: string, csp: string | 'app' | 'wasm', crossOrigin: { coep: string; corp?: string }][] = [
    ['/casual', 'app', { coep: 'credentialless' }],
    ['/w/exam/seb', 'app', { coep: 'credentialless' }],
    ['/seb', 'app', { coep: 'require-corp' }],
    ['/seb/casual', 'app', { coep: 'require-corp' }],
    ['/seb/w/exam/midterm', 'app', { coep: 'require-corp' }],
    [poswWorker, 'app', part],
    ['/runner/js/?v=0', SANDBOX_RUNNER_CSP, part],
    [runnerScript, SANDBOX_RUNNER_CSP, part],
    ['/runner/python/', PYTHON_RUNNER_CSP, part],
    ['/runner/p5/', P5_RUNNER_CSP, part],
    [`${PYODIDE_PATH}pyodide.js`, PYTHON_RUNNER_CSP, part],
    [`${PYODIDE_PATH}pyodide.asm.wasm`, PYTHON_RUNNER_CSP, part],
    [wasmerWorker, 'wasm', part],
    [clangWorker, 'wasm', part],
  ];
  for (const [path, kind, { coep, corp }] of expected) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    const csp = response.headersArray().filter((h) => h.name.toLowerCase() === 'content-security-policy');
    expect(csp, `${path} は CSP を 1 つだけ返す`).toHaveLength(1);
    const value = csp[0]?.value ?? '';
    expect(value, path).toBe(effectiveHeaders(rules, path.split('?')[0] ?? path)[CSP]);
    if (kind === 'app') expect(value, path).toBe(app[CSP]);
    else if (kind === 'wasm') {
      expect(parseCsp(value).get('script-src'), path).toEqual([...(policy.get('script-src') ?? []), "'unsafe-eval'"]);
    } else expect(value, path).toBe(kind);
    const headers = response.headers();
    expect(headers['cross-origin-opener-policy'], path).toBe('same-origin');
    expect(headers['cross-origin-embedder-policy'], path).toBe(coep);
    expect(headers['cross-origin-resource-policy'], path).toBe(corp);
    if (path.startsWith('/assets/')) expect(headers['cache-control'], path).toBe(ASSETS_CACHE_CONTROL);
    if (path.startsWith(PYODIDE_PATH)) expect(headers, path).toMatchObject(PYODIDE_HEADERS);
  }
});

/**
 * verify の配信ヘッダ (#857)。verify は別の origin で配り、自分のビルドが dist の直下に `_headers` を出す (packages/verify の
 * vite.config.ts の `deliveryHeadersFile`。規則は `src/config/deliveryHeaders.ts`)。生成物の規則 (CSP の要点: Turnstile と API を
 * 許さない、script-src に `'unsafe-inline'` と `'unsafe-eval'` が無い) と、verify の preview がページ・アセット・検証の Worker に
 * 規則どおりの値を 1 つずつ返すことを見る。CSP の下で検証が動くこと (違反 0 件) は上の verify の round-trip が見る。
 */
test('production build: verify の生成した _headers の規則どおりの CSP と COOP / COEP を、verify の配信が返す (#857)', async ({
  request,
}) => {
  const CSP = 'Content-Security-Policy';
  const rules = parseHeadersFile(readFileSync(join(VERIFY_DIST, '_headers'), 'utf8'));
  // 状況ページの規則 (`/status/*`) は、ページを含めないこのビルドには出ない (#1506)
  expect(rules.map((r) => r.path)).toEqual(['/*', '/version.json']);
  const headers = rules[0]?.headers ?? {};
  expect(headers['Cross-Origin-Opener-Policy']).toBe('same-origin');
  expect(headers['Cross-Origin-Embedder-Policy']).toBe('credentialless');
  const policy = parseCsp(headers[CSP] ?? '');
  expect(policy.get('default-src')).toEqual(["'self'"]);
  expect(policy.get('object-src')).toEqual(["'none'"]);
  expect(policy.get('frame-src')).toEqual(["'none'"]);
  expect(policy.get('script-src')).not.toContain("'unsafe-inline'");
  expect(policy.get('script-src')).not.toContain("'unsafe-eval'");
  // verify は API も Turnstile も使わない: editor のビルドが connect-src に入れる workers の origin も、Turnstile も無い
  expect(headers[CSP]).not.toContain('challenges.cloudflare.com');
  expect(headers[CSP]).not.toContain(`localhost:${E2E_PORTS.workers}`);

  const assets = readdirSync(join(VERIFY_DIST, 'assets'));
  const worker = assets.find((name) => /^verificationWorker-.*\.js$/.test(name));
  expect(worker, '検証の Worker が verify の assets に無い').toBeDefined();
  const main = assets.find((name) => name.endsWith('.js') && name !== worker);
  for (const path of ['/', '/?mode=fast', `/assets/${main}`, `/assets/${worker}`]) {
    const response = await request.get(`${VERIFY_ORIGIN}${path}`);
    expect(response.status(), path).toBe(200);
    const csp = response.headersArray().filter((h) => h.name.toLowerCase() === 'content-security-policy');
    expect(csp, `${path} は CSP を 1 つだけ返す`).toHaveLength(1);
    expect(csp[0]?.value, path).toBe(effectiveHeaders(rules, path.split('?')[0] ?? path)[CSP]);
    expect(csp[0]?.value, path).toBe(headers[CSP]);
    const got = response.headers();
    expect(got['cross-origin-opener-policy'], path).toBe('same-origin');
    expect(got['cross-origin-embedder-policy'], path).toBe('credentialless');
  }
});

/**
 * author の配信ヘッダ (#858。受け入れ条件 6)。author は別の origin で配り、自分のビルドが dist の直下に `_headers` を出す
 * (packages/author の vite.config.ts の `deliveryHeadersFile`。規則は `src/config/deliveryHeaders.ts`。editor の `_headers` はもう
 * 掛からない)。生成物の規則 (CSP の要点: Turnstile と API を許さない、script-src に `'unsafe-inline'` と `'unsafe-eval'` が無い、
 * runner のページと Wasmer の worker だけが CSP を差し替える) と、author の preview がページ・runner のページ・C / C++ の実行系の
 * Worker・Wasmer の worker に規則どおりの値を 1 つずつ返すことを見る。CSP の下でコードの試行が動くこと (違反 0 件) は下の
 * author の round-trip が見る。CSP の中身の細部はユニットテスト (author の `deliveryHeaders.test.ts`) が固定する。
 */
test('production build: author の生成した _headers の規則どおりの CSP と COOP / COEP を、author の配信が返す (#858)', async ({
  request,
}) => {
  const CSP = 'Content-Security-Policy';
  const rules = parseHeadersFile(readFileSync(join(AUTHOR_DIST, '_headers'), 'utf8'));
  expect(rules.pop()).toEqual(VERSION_FILE_RULE);
  expect(rules.map((r) => r.path)).toEqual([
    '/*',
    '/assets/*',
    '/runner/js/*',
    '/runner/python/*',
    '/runner/p5/*',
    `/assets/${WASM_RUNTIME}/*`,
    `${PYODIDE_PATH}*`,
  ]);
  const app = rules[0]?.headers ?? {};
  expect(app['Cross-Origin-Opener-Policy']).toBe('same-origin');
  expect(app['Cross-Origin-Embedder-Policy']).toBe('credentialless');
  // 部品の規則はキャッシュだけで、CSP に触れない (#1469)
  expect(rules[1]).toEqual({
    path: '/assets/*',
    detach: ['Cache-Control'],
    headers: { 'Cache-Control': ASSETS_CACHE_CONTROL },
  });
  for (const rule of rules.slice(2, -1)) {
    expect(rule.detach, rule.path).toEqual([CSP]);
    // p5 本体を CORS で読む (#1318)
    const cors = rule.path === '/runner/p5/*' ? ['Access-Control-Allow-Origin'] : [];
    expect(Object.keys(rule.headers), rule.path).toEqual([CSP, ...cors]);
  }
  const policy = parseCsp(app[CSP] ?? '');
  expect(policy.get('default-src')).toEqual(["'self'"]);
  expect(policy.get('object-src')).toEqual(["'none'"]);
  expect(policy.get('frame-src')).toEqual(["'self'"]);
  expect(policy.get('script-src')).toContain("'wasm-unsafe-eval'");
  expect(policy.get('script-src')).not.toContain("'unsafe-inline'");
  expect(policy.get('script-src')).not.toContain("'unsafe-eval'");
  // author は API も Turnstile も使わない: editor のビルドが connect-src に入れる workers の origin も、Turnstile も無い
  for (const rule of rules.slice(0, -1)) {
    expect(rule.headers[CSP] ?? '', rule.path).not.toContain('challenges.cloudflare.com');
    expect(rule.headers[CSP] ?? '', rule.path).not.toContain(`localhost:${E2E_PORTS.workers}`);
  }

  const find = (dir: string, re: RegExp, what: string) => {
    const name = readdirSync(join(AUTHOR_DIST, dir)).find((n) => re.test(n));
    expect(name, `${what} が author の ${dir} に無い`).toBeDefined();
    return `/${dir}/${name}`;
  };
  const runnerScript = find('runner/js', /^runner-[0-9a-f]+\.js$/, 'JS の runner のスクリプト');
  const wasmerWorker = find(`assets/${WASM_RUNTIME}`, /^browser-worker-.*\.js$/, 'Wasmer の worker');
  const clangWorker = find(`assets/${WASM_RUNTIME}`, /^clangWorker-.*\.js$/, 'C / C++ の実行系の Worker');
  const main = readdirSync(AUTHOR_ASSETS).find((n) => /^index-.*\.js$/.test(n));
  expect(main, 'author の entry の JS が assets に無い').toBeDefined();

  const expected: [path: string, csp: string | 'app' | 'wasm'][] = [
    ['/', 'app'],
    [`/assets/${main}`, 'app'],
    ['/runner/js/?v=0', SANDBOX_RUNNER_CSP],
    [runnerScript, SANDBOX_RUNNER_CSP],
    ['/runner/python/', PYTHON_RUNNER_CSP],
    ['/runner/p5/', P5_RUNNER_CSP],
    [`${PYODIDE_PATH}pyodide.js`, PYTHON_RUNNER_CSP],
    [`${PYODIDE_PATH}pyodide.asm.wasm`, PYTHON_RUNNER_CSP],
    [wasmerWorker, 'wasm'],
    [clangWorker, 'wasm'],
  ];
  for (const [path, kind] of expected) {
    const response = await request.get(`${AUTHOR_ORIGIN}${path}`);
    expect(response.status(), path).toBe(200);
    const csp = response.headersArray().filter((h) => h.name.toLowerCase() === 'content-security-policy');
    expect(csp, `${path} は CSP を 1 つだけ返す`).toHaveLength(1);
    const value = csp[0]?.value ?? '';
    expect(value, path).toBe(effectiveHeaders(rules, path.split('?')[0] ?? path)[CSP]);
    if (kind === 'app') expect(value, path).toBe(app[CSP]);
    else if (kind === 'wasm') {
      expect(parseCsp(value).get('script-src'), path).toEqual([...(policy.get('script-src') ?? []), "'unsafe-eval'"]);
    } else expect(value, path).toBe(kind);
    const headers = response.headers();
    expect(headers['cross-origin-opener-policy'], path).toBe('same-origin');
    expect(headers['cross-origin-embedder-policy'], path).toBe('credentialless');
    if (path.startsWith('/assets/')) expect(headers['cache-control'], path).toBe(ASSETS_CACHE_CONTROL);
    if (path.startsWith(PYODIDE_PATH)) expect(headers, path).toMatchObject(PYODIDE_HEADERS);
  }
});

/** author の round-trip の教材フォルダ (1 問・JS の初期コードつき・授業の試験定義) */
const ROUND_TRIP_FOLDER = 'e2e-material-858';
const ROUND_TRIP_FILES: Record<string, string> = {
  'p1.problem.yaml': 'format: tc-problem/1\nid: p1\ntitle: 出力\nstatement: p1.md\nstarter: p1.js\n',
  'p1.md': '# 出力\n',
  'p1.js': 'console.log("starter-" + 6 * 7);\n',
  '授業.exam.yaml':
    'format: tc-exam/1\nexamId: lesson858\nkind: class\nlanguages: [javascript]\nproblems: [p1.problem.yaml]\n',
};

/**
 * 独立した origin の本番ビルドの round-trip (#858。受け入れ条件 1・4)。author の origin で教材フォルダを開き (dev フックは
 * 本番に無いので、ブラウザの `showDirectoryPicker` を OPFS のフォルダを返すものに差し替え、実際の「フォルダを開く」ボタンから
 * 開く。新しい origin で開き直して作問を続けられること)、初期コードを試し (author の CSP の下でのコードの試行)、`.tcclass` を
 * 書き出す。editor の origin でそれを読み込んで打鍵し、export した ZIP を verify-cli と別の origin の verify で検証して、
 * 両者の判定が一致することを見る。C / Python は外部の配信物が要るので、ここでは JS で試す (C は @nightly の spec が見る)。
 */
test('production build: 別の origin の author で教材フォルダを開いて初期コードを試し、書き出した .tcclass を editor で解いた proof を verify-cli と verify が検証する (#858)', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(`${page.url()}: ${err.message}`));

  // ピッカーは、この origin の OPFS に置いた教材フォルダを返す (読み書きの許可は OPFS のハンドルなので要らない)
  await page.addInitScript((folder) => {
    (window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker =
      async () => (await navigator.storage.getDirectory()).getDirectoryHandle(folder);
  }, ROUND_TRIP_FOLDER);
  await page.goto(`${AUTHOR_ORIGIN}/`);
  await expect(authorRoot(page)).toHaveAttribute('data-workspace-state', 'welcome');
  await createOpfsFolder(page, ROUND_TRIP_FOLDER, ROUND_TRIP_FILES);
  await page.locator('#author-open-folder').click();
  await waitForOpenFolder(page, ROUND_TRIP_FOLDER);

  // 初期コードを試す (runner のページの Worker で動く。author の CSP の違反 0 件は afterEach が見る)
  await openFromExplorer(page, 'p1.js', 'starter');
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', 'p1.js');
  const terminal = page.locator('#author-terminal');
  await page.locator('#author-run-btn').click();
  await expect(terminal).toHaveAttribute('data-exec-run', '1');
  await expect(terminal).toHaveAttribute('data-exec-state', 'idle', { timeout: 60_000 });
  await expect(terminal).toHaveAttribute('data-exec-outcome', 'success');
  await expect(terminal.locator('.xterm-rows')).toContainText('starter-42');

  // 試験の設定で「持ち帰り」を選んで保存し、授業の配布物を書き出す
  await openExamSettings(page, '授業.exam.yaml');
  await examField(page, 'class-policy').selectOption('take-home');
  await saveAllDocuments(page);
  await openExportView(page);
  await expect(exportEntry(page, '授業.exam.yaml')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#author-build-btn')).toHaveAttribute('data-kind', 'class');
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#author-build-btn').click()]);
  expect(download.suggestedFilename()).toBe('lesson858.tcclass');
  const packagePath = test.info().outputPath('lesson858.tcclass');
  await download.saveAs(packagePath);

  // editor の origin で配布物を読み込み、初期コードの入ったタブに打鍵して export する
  const app = new EditorApp(page);
  await app.openModeFresh('class', { screenShare: 'optOut', waitReady: false });
  expect(new URL(page.url()).origin).toBe(`http://localhost:${E2E_PREVIEW_PORTS.editor}`);
  await waitDialogOpen(app, 'welcome');
  await loadClassPackage(app, {
    name: 'lesson858.tcclass',
    mimeType: 'application/json',
    buffer: readFileSync(packagePath),
  });
  await expect(page).toHaveURL(/\/w\/class\/lesson858\/take-home$/);
  expect(await app.editorValue()).toContain('starter-');
  await app.typeCode('let typed = 1;');
  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();
  const names = await proofNames(zipPath);
  expect(names.length).toBeGreaterThan(0);

  // verify-cli と、別の origin の verify の判定が一致し、どちらも通す
  const cli = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
  expect(cli.exitCode, cli.stdout + cli.stderr).toBe(0);
  const web = new VerifyWebApp(page, `${VERIFY_ORIGIN}/`);
  await web.open('fast');
  expect(new URL(page.url()).origin).toBe(VERIFY_ORIGIN);
  await web.load([zipPath]);
  expectWebCliParity(await web.readVerdicts(names), cli);
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

/** author も自分の origin の配信物にある Pyodide で Python を試せる (#1414。CSP の違反 0 件は afterEach が見る) */
test('production build: author の Python の試行も jsDelivr に触れずに、自分の origin の Pyodide で動く (#1414)', async ({
  page,
}) => {
  const requests = watchPyodideRequests(page);
  const folder = 'e2e-python-1414';
  await page.addInitScript((name) => {
    (window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker =
      async () => (await navigator.storage.getDirectory()).getDirectoryHandle(name);
  }, folder);
  await page.goto(`${AUTHOR_ORIGIN}/`);
  await expect(authorRoot(page)).toHaveAttribute('data-workspace-state', 'welcome');
  await createOpfsFolder(page, folder, {
    'p1.problem.yaml': 'format: tc-problem/1\nid: p1\ntitle: 出力\nstatement: p1.md\nstarter: p1.py\n',
    'p1.md': '# 出力\n',
    'p1.py': 'print(1)\n',
  });
  await page.locator('#author-open-folder').click();
  await waitForOpenFolder(page, folder);
  await openFromExplorer(page, 'p1.py', 'starter');
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', 'p1.py');
  expect([...requests.own]).toEqual([]);

  const terminal = page.locator('#author-terminal');
  await page.locator('#author-run-btn').click();
  await expect(terminal).toHaveAttribute('data-exec-run', '1');
  await expect(terminal).toHaveAttribute('data-exec-state', 'idle', { timeout: PYTHON_FIRST_RUN_TIMEOUT_MS });
  await expect(terminal).toHaveAttribute('data-exec-outcome', 'success');
  await expect
    .poll(() =>
      terminal
        .locator('.xterm-rows')
        .evaluate((el) => Array.from(el.children, (row) => (row.textContent ?? '').replaceAll('\u00a0', ' ').trim()))
    )
    .toContain('1');
  expect([...requests.own].sort()).toEqual(pyodideFilesOf(AUTHOR_ORIGIN));
  expect(requests.cdn).toEqual([]);
});

/**
 * @wasmer/sdk の worker と wasm-bindgen の glue は、本番ビルドでだけ壊れる (vite.config.ts の
 * `wasmerSdkBundledWorkers` が差し替えている。editor/AGENTS.md の #364 の項)。dev サーバの C の実行
 * (code-execution-c-python.spec.ts) では検出できないので、ここで本番ビルドの C の hello を実行する。
 * clang の bundle を外部 (assets.typedcode.dev) から取るので PR ゲートには載せず `@nightly` にする
 * (playwright.build.config.ts の grepInvert。NIGHTLY=1 で含まれる)。
 * clang の bundle は最初の実行まで取らず、2 回目の実行では取り直さないことも見る (#617。dynamic import にした
 * 代理のチャンクが起こす C / C++ の実行系の Worker (#711) の中から、Wasmer の worker が本番ビルドで起動できることの確認を兼ねる)。
 */
test('production build: @nightly C の hello が Wasmer の clang でコンパイルされて実行され、success で終わる', async ({
  page,
}) => {
  test.setTimeout(360_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  const clangFetches: string[] = [];
  page.on('request', (req) => {
    if (req.url().startsWith(CLANG_ASSETS_ORIGIN + '/')) clangFetches.push(req.url());
  });

  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('c');
  await app.focusEditor();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  // dev フック (`__tcTestInsertBlock`) は dist に無いので打鍵で入れる。改行の自動インデントを通らないよう 1 行にし、
  // 計算した値を出す (コードの文字列がそのまま出ているのではなく、実行された証拠にする)
  await page.keyboard.type('int printf(const char *, ...);int main(void){printf("hello-c-%d\\n", 6 * 7);return 0;}');
  // C の実行系は最初の実行まで取らない (#617)
  expect(clangFetches).toEqual([]);

  const terminal = page.locator('#xterm-container');
  await page.locator('#run-code-btn').click();
  await expect(terminal).toHaveAttribute('data-exec-run', '1');
  // 1 回目の実行は Wasmer の初期化と clang の取得を含む
  await expect(terminal).toHaveAttribute('data-exec-state', 'idle', { timeout: 240_000 });
  await expect(terminal).toHaveAttribute('data-exec-outcome', 'success');
  await expect(terminal.locator('.xterm-rows')).toContainText('hello-c-42');

  // 2 回目の実行は取り直さない (#617)
  await page.locator('#run-code-btn').click();
  await expect(terminal).toHaveAttribute('data-exec-run', '2');
  await expect(terminal).toHaveAttribute('data-exec-state', 'idle', { timeout: 60_000 });
  await expect(terminal).toHaveAttribute('data-exec-outcome', 'success');
  expect(clangFetches).toEqual([CLANG_BUNDLE_URL]);
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

/**
 * C++ も同じ実行系の Worker (と Wasmer の worker) で動く。`'unsafe-eval'` を足すのは Wasmer の worker のディレクトリだけ
 * なので (#897)、C と同じく本番の配信ヘッダの下でコンパイルと実行が通ることを見る。C++ の標準ライブラリ (`<iostream>`。
 * #573) がリンクまで通ることも合わせて見る。clang の bundle を外部から取るので `@nightly`。
 */
test('production build: @nightly C++ の hello が Wasmer の clang でコンパイルされて実行され、success で終わる (#897)', async ({
  page,
}) => {
  test.setTimeout(360_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('cpp');
  await app.focusEditor();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  // dev フックは dist に無いので打鍵で入れる。自動インデントを通らないよう本体は 1 行にし、C++ でしか通らない lambda で値を作る
  await page.keyboard.type('#include <iostream>');
  await page.keyboard.press('Enter');
  await page.keyboard.type(
    'int main(){auto f=[](int a){return a*7;};std::cout<<"hello-cpp-"<<f(6)<<std::endl;return 0;}'
  );

  const terminal = page.locator('#xterm-container');
  await page.locator('#run-code-btn').click();
  await expect(terminal).toHaveAttribute('data-exec-run', '1');
  await expect(terminal).toHaveAttribute('data-exec-state', 'idle', { timeout: 240_000 });
  await expect(terminal).toHaveAttribute('data-exec-outcome', 'success');
  await expect(terminal.locator('.xterm-rows')).toContainText('hello-cpp-42');
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

/**
 * コンパイラの警告 (#708) を本番ビルドで確かめる: 警告だけのコンパイルは success のまま実行まで進み、
 * 警告がターミナルに出て、その行に warning のマーカー (Monaco の squiggly) が付く。コンパイルの stderr は
 * `spawn({ stderr: 'capture' })` + `wait()` で取っており、その経路が本番の worker の差し替えの下でも動くことはここでしか見えない。
 * 行・列と fatal error・C++ の診断は dev の `code-execution-c-diagnostics.spec.ts` が見る。clang の bundle を外部から取るので `@nightly`。
 */
test('production build: @nightly C の警告だけのコンパイルは success のまま、警告がターミナルとその行のマーカーに出る', async ({
  page,
}) => {
  test.setTimeout(360_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('c');
  await app.focusEditor();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  // dev フックは dist に無いので打鍵で入れる。自動インデントを通らないよう 1 行にする。
  // `if (0)` の中の誤った printf は実行されず、警告だけが出る (#708 の再現の例)
  await page.keyboard.type(
    'int printf(const char *, ...);int main(void){if(0)printf("%d","oops");printf("ran-despite-warning\\n");return 0;}'
  );

  const terminal = page.locator('#xterm-container');
  await page.locator('#run-code-btn').click();
  await expect(terminal).toHaveAttribute('data-exec-run', '1');
  await expect(terminal).toHaveAttribute('data-exec-state', 'idle', { timeout: 240_000 });
  await expect(terminal).toHaveAttribute('data-exec-outcome', 'success');
  // 既定のターミナルは 10 行ほどで、警告の行が流れうるので広げてから読む
  await enlargeTerminal(page);
  const rows = terminal.locator('.xterm-rows');
  await expect(rows).toContainText('ran-despite-warning');
  await expect(rows).toContainText(/main\.c:1:\d+: warning: format specifies type 'int'/);
  // C には Monaco 自身の診断が無いので、squiggly は実行のマーカーだけ (コードは 1 行なので 1 個)
  await expect(page.locator('.monaco-editor .squiggly-warning')).toHaveCount(1);
  await expect(page.locator('.monaco-editor .squiggly-error')).toHaveCount(0);
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

/**
 * C / C++ の停止 (#711) を本番ビルドで確かめる: 実行系は専用の Worker の中にあり、停止はその Worker の terminate。
 * 本番の CSP (worker-src)・COEP の下で、Worker の中から Wasmer の worker (nested worker) と blob を起こせること、
 * 無限ループを止めると exit 137 相当の aborted で終わって Worker と Wasmer の worker が閉じ、続く実行が新しい Worker で
 * 成功すること。dev の詳しい検査は `code-execution-c-abort.spec.ts`。clang の bundle を外部から取るので `@nightly`。
 */
test('production build: @nightly C の無限ループを止めると実行系の Worker ごと閉じ、続く実行が新しい Worker で成功する (#711)', async ({
  page,
}) => {
  test.setTimeout(360_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  const clangRuntimeWorkers = () =>
    page.workers().filter((w) => /clangWorker|browser-worker|wasmer/i.test(new URL(w.url()).pathname)).length;

  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('c');
  await app.focusEditor();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  // dev フックは dist に無いので打鍵で入れる。自動インデントを通らないよう 1 行にする
  await page.keyboard.type(
    'int puts(const char *);int main(void){puts("LOOP_START");volatile unsigned long x=0;for(;;)x++;}'
  );

  const terminal = page.locator('#xterm-container');
  await page.locator('#run-code-btn').click();
  await expect(terminal).toHaveAttribute('data-exec-run', '1');
  await expect(terminal.locator('.xterm-rows')).toContainText('LOOP_START', { timeout: 240_000 });
  expect(clangRuntimeWorkers()).toBeGreaterThan(1);
  await page.locator('#stop-code-btn').click();
  await expect(terminal).toHaveAttribute('data-exec-state', 'idle');
  await expect(terminal).toHaveAttribute('data-exec-outcome', 'aborted');
  await expect.poll(clangRuntimeWorkers, { timeout: 10_000 }).toBe(0);

  await app.focusEditor();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await page.keyboard.type('int printf(const char *, ...);int main(void){printf("after-stop-%d\\n", 6 * 7);return 0;}');
  await page.locator('#run-code-btn').click();
  await expect(terminal).toHaveAttribute('data-exec-run', '2');
  await expect(terminal).toHaveAttribute('data-exec-state', 'idle', { timeout: 60_000 });
  await expect(terminal).toHaveAttribute('data-exec-outcome', 'success');
  await expect(terminal.locator('.xterm-rows')).toContainText('after-stop-42');
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

/**
 * 停止の後に通信が切れても、次の C の実行が始まる (#1469)。停止は実行系の Worker ごと捨てるので、次の実行は Worker の
 * スクリプトと Wasmer の wasm を読み直す。名前にハッシュの入る部品をサーバに確かめ直さず使い回せることが前提で、
 * `Cache-Control` の無い配信 (Pages の既定は毎回の確かめ直し) では「The C/C++ runtime worker failed」で終わる。
 * clang の bundle を外部から取るので `@nightly`。`page.route` はブラウザのキャッシュを切るので、ここでは使わない。
 */
test('production build: @nightly C を止めた後に通信が切れても、次の C の実行が成功する (#1469)', async ({
  page,
  context,
}) => {
  test.setTimeout(360_000);
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('c');
  const terminal = page.locator('#xterm-container');
  // dev フックは dist に無いので打鍵で入れる。自動インデントを通らないよう 1 行にする
  const typeProgram = async (code: string) => {
    await app.focusEditor();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    await page.keyboard.type(code);
  };

  await typeProgram('int puts(const char *);int main(void){puts("LOOP_START");volatile unsigned long x=0;for(;;)x++;}');
  await page.locator('#run-code-btn').click();
  await expect(terminal.locator('.xterm-rows')).toContainText('LOOP_START', { timeout: 240_000 });
  await page.locator('#stop-code-btn').click();
  await expect(terminal).toHaveAttribute('data-exec-outcome', 'aborted');

  await context.setOffline(true);
  await typeProgram('int puts(const char *);int main(void){puts("offline-ok");return 0;}');
  await page.locator('#run-code-btn').click();
  await expect(terminal).toHaveAttribute('data-exec-run', '2');
  await expect(terminal).toHaveAttribute('data-exec-state', 'idle', { timeout: 60_000 });
  await expect(terminal).toHaveAttribute('data-exec-outcome', 'success');
  await expect(terminal.locator('.xterm-rows')).toContainText('offline-ok');
});

/**
 * C の端末入力 (#707) を本番ビルドで確かめる: Enter が LF で届き、バックスペースで編集した行を読み、
 * 書きかけの行の Ctrl+D は行の確定だけ、「入力終了」で EOF になってループが終わる。
 * 入力の行規律は dev と同じコードだが、本番の CSP・COEP の下で Wasmer の pipe に書けることはここでしか見えない。
 * clang の bundle を外部から取るので `@nightly`。
 */
test('production build: @nightly C の行入力と EOF (Ctrl+D・「入力終了」) が dev と同じに動く', async ({ page }) => {
  test.setTimeout(360_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('c');
  await app.focusEditor();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  // dev フックは dist に無いので打鍵で入れる。自動インデントを通らないよう 1 行にする
  await page.keyboard.type(
    'int printf(const char *, ...);int getchar(void);int main(void){int c,n=0,l=0;while((c=getchar())!=-1){n++;if(c==10)l++;}printf("count-%d-%d\\n",n,l);return 0;}'
  );

  const terminal = page.locator('#xterm-container');
  await page.locator('#run-code-btn').click();
  await expect(terminal).toHaveAttribute('data-exec-run', '1');
  await expect(terminal).toHaveAttribute('data-stdin-state', 'open', { timeout: 240_000 });
  await expect(page.locator('#stdin-eof-btn')).toBeVisible();
  await terminal.click();
  // "13\n" (3 文字) と、Ctrl+D で確定した "x\n" (2 文字)。「入力終了」で EOF
  await page.keyboard.type('12');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('3');
  await page.keyboard.press('Enter');
  await page.keyboard.type('x');
  await page.keyboard.press('Control+D');
  await page.locator('#stdin-eof-btn').click();

  await expect(terminal).toHaveAttribute('data-exec-state', 'idle', { timeout: 60_000 });
  await expect(terminal).toHaveAttribute('data-exec-outcome', 'success');
  await expect(terminal.locator('.xterm-rows')).toContainText('count-5-2');
  await expect(page.locator('#stdin-eof-btn')).toBeHidden();
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

/**
 * 実行で使うファイル (#705) は、ファイル選択 → 実行系の Worker → Blob のダウンロードと、本番の CSP と chunk を通る経路を
 * 足す。細かい検査は dev の `code-execution-c-run-files.spec.ts` が見る。clang の bundle を外部から取るので `@nightly`。
 */
test('production build: @nightly 選んだ入力ファイルを C が読み、生成物をダウンロードできる (#705)', async ({
  page,
}) => {
  test.setTimeout(360_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode(
    '#include <stdio.h>\nint main(void){int x,s=0;FILE*i=fopen("input.txt","r"),*o=fopen("output/result.txt","w");' +
      'while(fscanf(i,"%d",&x)==1)s+=x;fprintf(o,"sum=%d\\n",s);return fclose(o);}'
  );
  await showTerminal(page);
  await setRunFiles(page, [textFile('input.txt', '10\n20\n30\n')]);

  expect(await runAndWait(page), await terminalText(page)).toBe('success');

  expect(await readRunOutputs(page)).toEqual({ 'output/result.txt': 'sum=60\n' });
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

/**
 * C の代表教材 (#1291) を本番ビルドでも動かす。教材と期待する表示の表・手順は dev の `code-execution-c-course-programs.spec.ts`
 * と同じ (`helpers/cCoursePrograms.ts`)。clang の bundle を外部から取るので `@nightly`。取得と初期化を 1 回で済ませるため、
 * 1 つのページで続けて実行する。
 */
test.describe('C の代表教材', () => {
  test.describe.configure({ timeout: 360_000 });

  let shared: Page;
  let app: EditorApp;
  let violations: string[] = [];
  const pageErrors: string[] = [];

  test.beforeAll(async ({ browser }) => {
    ({ page: shared, app } = await openCourseEditor(browser));
    violations = watchCspViolations(shared);
    shared.on('pageerror', (err) => pageErrors.push(err.message));
  });

  test.afterAll(async () => {
    await shared.close();
  });

  for (const program of C_COURSE_PROGRAMS) {
    test(`production build: @nightly 代表教材「${program.name}」が dev と同じ表示で終わる (#1291)`, async () => {
      await expectCourseProgram(app, program);
      expect(violations, violations.join('\n')).toEqual([]);
      expect(pageErrors, pageErrors.join('\n')).toEqual([]);
    });
  }
});

/**
 * Python は opaque origin の sandbox iframe (`allow="cross-origin-isolated"`) の中の Worker で Pyodide を動かし、
 * stdin は runner が作った SharedArrayBuffer で渡す (#649 / #719)。本番の COOP / COEP の下で runner が
 * cross-origin isolated になり (ならなければ実行しない = fail closed)、opaque origin で動くことは本番ビルドでも
 * 確かめたいので、入力付きの実行を 1 本ここで回し、実行コードから見た origin と isolation も出させる。
 * 本物の Pyodide の重い検査なので `@nightly` (本体を自分の配信物だけから読むことは、上の #1414 の検査が PR ゲートで見る)。
 */
test('production build: @nightly Python が隔離した runner で input() の行を読み、success で終わる', async ({
  page,
}) => {
  test.setTimeout(360_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  let dialogs = 0;
  page.on('dialog', (dialog) => {
    dialogs++;
    void dialog.dismiss();
  });

  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('python');
  await app.focusEditor();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  // dev フックは dist に無いので打鍵で入れる。自動インデントを通らないよう 1 行にする
  await page.keyboard.type(
    'a, b = map(int, input().split()); import js; print("sum-" + str(a + b), js.self.origin, js.self.crossOriginIsolated)'
  );

  const terminal = page.locator('#xterm-container');
  await page.locator('#run-code-btn').click();
  await expect(terminal).toHaveAttribute('data-exec-run', '1');
  const runner = page.locator('iframe[data-python-runner]');
  await expect(runner).toHaveAttribute('sandbox', 'allow-scripts');
  await expect(runner).toHaveAttribute('allow', 'cross-origin-isolated');
  // srcdoc ではなく、同じ origin の Python の runner のページ (版の付いた URL) を読む (#897)
  await expect(runner).toHaveAttribute('src', /^\/runner\/python\/\?v=[0-9a-f]+$/);
  // 1 回目の実行は Pyodide の取得と初期化を含む。利用者のコードが走り始めてから打つ
  await expect(terminal.locator('.xterm-rows')).toContainText('Running Python...', { timeout: 240_000 });
  await terminal.click();
  await page.keyboard.type('3 5');
  await page.keyboard.press('Enter');

  await expect(terminal).toHaveAttribute('data-exec-state', 'idle', { timeout: 60_000 });
  await expect(terminal).toHaveAttribute('data-exec-outcome', 'success');
  // 実行コードは opaque origin (null) で、cross-origin isolated (SharedArrayBuffer の stdin が使える)
  await expect(terminal.locator('.xterm-rows')).toContainText('sum-8 null True');
  expect(dialogs).toBe(0);
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

/**
 * 追加ライブラリは今までどおり jsDelivr から入る (#1414)。lock file の `file_name` は配信元の絶対 URL に書き換えてあり、Pyodide は
 * それを取得だけでなく、wheel が同梱する共有ライブラリの置き場 (h5py の `h5py.libs/libhdf5.so`) を探すのにも使う。ただの絶対 URL に
 * すると、numpy は動いても h5py の import が落ちる (`pyodideLibrary.ts` の `pyodidePackageUrl`)。外部から取るので `@nightly`。
 */
test('production build: @nightly Python の追加ライブラリ (numpy と、共有ライブラリを同梱する h5py) が import できる (#1414)', async ({
  page,
}) => {
  test.setTimeout(360_000);
  const requests = watchPyodideRequests(page);
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('python');
  await app.focusEditor();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await page.keyboard.type(
    'import numpy\nimport h5py\nprint("np-" + str(numpy.arange(9).sum()), "h5py-" + h5py.version.hdf5_version[:2])'
  );
  expect(await runAndWait(page, 240_000), await terminalText(page)).toBe('success');
  await expect.poll(() => terminalText(page)).toContain('np-36 h5py-1.');

  const wheels = requests.cdn.map((url) => url.replace(PYODIDE_CDN_URL, ''));
  expect(wheels.map((name) => name.split('-')[0])).toEqual(expect.arrayContaining(['micropip', 'numpy', 'h5py']));
  expect(wheels.filter((name) => !name.endsWith('.whl'))).toEqual([]);
});
