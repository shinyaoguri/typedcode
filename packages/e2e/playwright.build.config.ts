import { defineConfig, devices, type ReporterDescription } from '@playwright/test';
import { E2E_BROWSER_ENV } from './browser-env.js';
import { E2E_BUILD_AUTHOR_ORIGIN, E2E_BUILD_VERIFY_ORIGIN, E2E_PORTS, E2E_PREVIEW_PORTS } from './ports.js';

/**
 * 本番ビルド (dist) 専用の Playwright 設定。
 *
 * 既定の `playwright.config.ts` は vite **dev** サーバを起動するため、チャンク
 * 分割やバンドル変換に起因する退行を原理的に検出できない (#255: dev では console
 * エラー 0 件、本番ビルドだけエディタが起動しない状態で CI が緑のまま main に載った)。
 * ここでは editor・verify・author を `vite build` し、deploy.yml と同じくそれぞれの dist をそれぞれの `vite preview` で
 * 別の origin に配信する (#857 / #858。重ね合わせない): editor は `E2E_PREVIEW_PORT` (既定 4173)、verify は
 * `E2E_VERIFY_PREVIEW_PORT` (既定 4174)、author は `E2E_AUTHOR_PREVIEW_PORT` (既定 4175)。互いの origin はビルドに渡す
 * (editor は `VITE_VERIFY_URL` と `VITE_AUTHOR_URL`、author は `VITE_VERIFY_URL` と `VITE_EDITOR_URL`、verify は `VITE_EDITOR_URL`) ので、
 * editor の「証明を検証」のリンクと旧入口 `/verify`・`/author`・`/author.html` の 302 はそれぞれの preview を指す。
 * 走らせるのは `tests/production-build.spec.ts` と、名前が `.production-build.spec.ts` で終わる spec だけ。
 *
 * 実行: npm run test:build -w @typedcode/e2e
 *
 * dev 用の設定とは webServer / testMatch 以外を共有しない (dev 側の挙動を一切
 * 変えないため意図的に別ファイルにしている)。workers のポート (ports.ts) と作業ツリーの照合
 * (global-setup.ts の checkIdentities) だけは dev 設定と同じものを使う (#560)。
 */

const PREVIEW_PORT = E2E_PREVIEW_PORTS.editor;
const VERIFY_PREVIEW_PORT = E2E_PREVIEW_PORTS.verify;
const WORKERS_PORT = E2E_PORTS.workers;
const BASE_URL = process.env.E2E_BASE_URL ?? `http://localhost:${PREVIEW_PORT}`;
const AUTHOR_PREVIEW_PORT = E2E_PREVIEW_PORTS.author;
// editor・verify・author の preview の origin。互いのビルドに渡す (spec は ports.ts の同じ値で転送先とリンクを照合する)
const EDITOR_ORIGIN = `http://localhost:${PREVIEW_PORT}`;
const VERIFY_ORIGIN = E2E_BUILD_VERIFY_ORIGIN;
const AUTHOR_ORIGIN = E2E_BUILD_AUTHOR_ORIGIN;
const isCI = !!process.env.CI;
// 終了の見張り (scripts/exit-watch.mjs。`npm run test:build` が通す) が渡したときだけ、reporter の先頭に段階の記録を入れる。
// 理由と並びの意味は playwright.config.ts の同名の定義 (#1068)
const EXIT_WATCH_REPORTER: ReporterDescription[] = process.env.E2E_EXIT_WATCH_FILE
  ? [['./scripts/exit-watch-reporter.mjs']]
  : [];

export default defineConfig({
  testDir: './tests',
  // 本番ビルドを対象にできる spec だけを明示的に選ぶ。dev 前提のヘルパ
  // (`window.__tcTestInsertBlock` など) を使う spec は dist に存在しない。
  testMatch: /production-build\.spec\.ts$/,
  // `@nightly` (外部の配信物に依存する C の実行など) は PR ゲートの test:build から外し、NIGHTLY=1 のときだけ含める。
  // dev 設定 (playwright.config.ts) と同じ振り分けで、毎晩 .github/workflows/e2e-nightly.yml が回す (#589)。
  grepInvert: process.env.NIGHTLY === '1' ? undefined : /@nightly/,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  workers: 1,
  // CI の json は flaky の収集の入力 (scripts/e2e-flaky.mjs / #583)。dev 設定の reports/e2e.json と分ける。
  reporter: [
    ...EXIT_WATCH_REPORTER,
    ...(isCI
      ? ([
          ['list'],
          ['html', { open: 'never' }],
          ['github'],
          ['json', { outputFile: 'reports/e2e-build.json' }],
        ] as const)
      : ([['list'], ['html', { open: 'never' }]] as const)),
  ],

  use: {
    baseURL: BASE_URL,
    // 言語とタイムゾーンを実行環境に依存させない (#597)。dev 設定と同じ値 (browser-env.ts)
    ...E2E_BROWSER_ENV,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: isCI ? 'retain-on-failure' : 'off',
    // 1 つの操作・遷移の上限 (#584)。既定の 0 (上限なし) だと、止まった待ちはテスト全体の上限まで待ち、
    // 失敗もテストのタイムアウトとしか出ない。actionTimeout は context の既定 timeout になるので、click などの
    // 操作だけでなく、timeout を渡していない waitForFunction / waitForEvent / locator.waitFor もこの値で切れる。
    // 30 秒を超えて待つ箇所は、その呼び出しに timeout を渡す。
    // expect の待ちは上の expect.timeout が決める。
    actionTimeout: 30_000,
    navigationTimeout: 30_000,
  },

  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],

  // テストより前に、起こした / 再利用した workers がこの作業ツリーのものかを照合する (#560)。
  // `port:` は TCP 応答しか見ないので、ローカルで reuseExistingServer が別の worktree の workers に
  // 黙ってつながるのを防ぐ。editor・verify・author の preview は毎回起こすので照合しない (global-setup.build.ts)。
  globalSetup: './global-setup.build.ts',

  webServer: [
    {
      // Turnstile / セッション開始 API。無いと fetch 失敗が console エラーとして
      // 出てしまい、本題 (バンドル起因のエラー) と区別がつかなくなる。
      name: 'workers',
      // wrangler dev は env を読まないため、コマンド側に --port を渡す (無いと E2E_WORKERS_PORT を
      // 変えても既定の 8787 に上がる。#560)。作業ツリーの識別子は packages/workers の dev スクリプトが渡す。
      command: `npm run dev -w @typedcode/workers -- --port ${WORKERS_PORT}`,
      cwd: '../..',
      port: WORKERS_PORT,
      reuseExistingServer: !isCI,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      // 検証対象は「いま build した dist」でなければ意味がないので、build を
      // コマンドに含め `reuseExistingServer: false` で既存 preview の再利用も禁じる。
      name: 'editor-preview',
      // verify と author は重ねない (#857 / #858。下のそれぞれの preview で配る)。
      command: [
        'npm run build -w @typedcode/editor',
        `npm run preview -w @typedcode/editor -- --port ${PREVIEW_PORT} --strictPort`,
      ].join(' && '),
      // packages/editor/vite.config.ts は build 時も WORKERS_PORT を読み、VITE_API_URL がローカル既定なら
      // そのポートへ追従させる。渡さないと、ビルドした editor は E2E_WORKERS_PORT ではなく .env の値を叩く (#560)。
      // VITE_VERIFY_URL は「証明を検証」のリンクと `/verify` の転送先、VITE_AUTHOR_URL は `/author`・`/author.html` の
      // 転送先 (preview も同じ値で 302 を返す)。
      env: { WORKERS_PORT: String(WORKERS_PORT), VITE_VERIFY_URL: VERIFY_ORIGIN, VITE_AUTHOR_URL: AUTHOR_ORIGIN },
      cwd: '../..',
      port: PREVIEW_PORT,
      reuseExistingServer: false,
      timeout: 240_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      // verify は deploy と同じく別の origin (#857)。自分の dist を自分の preview で配る (base: '/'、自分の `_headers`)。
      // editor-preview と同じく、いま build した dist だけを相手にする
      name: 'verify-preview',
      command: [
        'npm run build -w @typedcode/verify',
        `npm run preview -w @typedcode/verify -- --port ${VERIFY_PREVIEW_PORT} --strictPort`,
      ].join(' && '),
      // 「エディタを開く」のリンクの先 (packages/verify/vite.config.ts)
      env: { VITE_EDITOR_URL: EDITOR_ORIGIN },
      cwd: '../..',
      port: VERIFY_PREVIEW_PORT,
      reuseExistingServer: false,
      timeout: 240_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      // author も deploy と同じく別の origin (#858)。自分の dist を自分の preview で配る (base: '/'、自分の `_headers`)。
      // 先に build を済ませた editor-preview と並べて起こすので、build はこの server のコマンドに含める
      name: 'author-preview',
      command: [
        'npm run build -w @typedcode/author',
        `npm run preview -w @typedcode/author -- --port ${AUTHOR_PREVIEW_PORT} --strictPort`,
      ].join(' && '),
      // 「証明を検証」のリンクの先 (packages/author/vite.config.ts)
      env: { VITE_VERIFY_URL: VERIFY_ORIGIN, VITE_EDITOR_URL: EDITOR_ORIGIN },
      cwd: '../..',
      port: AUTHOR_PREVIEW_PORT,
      reuseExistingServer: false,
      timeout: 240_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],
});
