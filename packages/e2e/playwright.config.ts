import { defineConfig, devices, type ReporterDescription } from '@playwright/test';
import { E2E_BROWSER_ENV } from './browser-env.js';
import { E2E_PORTS } from './ports.js';

/**
 * E2E は「実物のエディタを動かして証明を出力し、それを verify-cli で検証する」
 * round-trip を基本形にする (UI の見た目ではなく、暗号的に検証可能な成果物を
 * オラクルにする)。詳細は packages/e2e/README.md。
 *
 * 4 つのローカルサーバを起動する (ポートは既定値。E2E_EDITOR_PORT / E2E_WORKERS_PORT /
 * E2E_VERIFY_PORT / E2E_AUTHOR_PORT で上書き可能):
 *   - workers (wrangler dev 既定 :8787): /api/session/start・/api/verify-captcha・署名 CP
 *   - editor  (vite dev   既定 :5173): テスト対象アプリ (use.baseURL)
 *   - verify  (vite dev   既定 :5174): 検証 Web。Workers は呼ばない (verify/AGENTS.md)。
 *     URL は helpers/verifyWeb.ts が E2E_VERIFY_URL から組み立てる (baseURL は editor のまま)
 *   - author  (vite dev   既定 :5175): 作問画面 (/author)。dev では editor の `/author` がここへ 302 で返すが、
 *     spec は helpers/author.ts の authorUrl() が E2E_AUTHOR_URL から組み立てて直接開く (baseURL は editor のまま)
 *
 * editor/.env は既に Cloudflare の Turnstile テストキー (1x...AA = 常に pass) と
 * VITE_API_URL=http://localhost:8787 を指すため、追加設定なしでフルスタックが回る。
 */

const { editor: EDITOR_PORT, workers: WORKERS_PORT, verify: VERIFY_PORT, author: AUTHOR_PORT } = E2E_PORTS;
const BASE_URL = process.env.E2E_BASE_URL ?? `http://localhost:${EDITOR_PORT}`;
const isCI = !!process.env.CI;

// verify Web の URL は helpers/verifyWeb.ts が読む。config は Playwright の worker プロセスでも
// 評価されるので、ここで env に置けば spec 側へポートの既定値を二重に書かずに済む。
process.env.E2E_VERIFY_URL ??= `http://localhost:${VERIFY_PORT}/`;
// 作問画面の URL も同じ (helpers/author.ts の authorUrl())
process.env.E2E_AUTHOR_URL ??= `http://localhost:${AUTHOR_PORT}/`;

/** 通常の実行から外すタグ (`@shots` は SHOTS=1、`@nightly` は NIGHTLY=1、`@bench` は BENCH=1 のときだけ含める)。 */
function excludedTags(): RegExp | undefined {
  const tags = [
    ...(process.env.SHOTS === '1' ? [] : ['@shots']),
    ...(process.env.NIGHTLY === '1' ? [] : ['@nightly']),
    ...(process.env.BENCH === '1' ? [] : ['@bench']),
  ];
  return tags.length === 0 ? undefined : new RegExp(tags.join('|'));
}

/**
 * macOS の Safe Exam Browser (SEB 3.7.2) の UA: WebKit の UA の末尾に `SEB/<版>` が 4 つ並ぶ (実機の値。#1042)。
 * editor の入口 (`app/browserSupport.ts`) は、WebKit ではこのトークンがあるときだけ通す (ADR-0064 / #1048)。
 */
const SEB_USER_AGENT = `${devices['Desktop Safari'].userAgent} SEB/3.7.2 SEB/3.7 SEB/3.7.1 SEB/3.7.1.1`;

/** WebKit でしか意味を持たない spec。Chromium の project から外す。 */
const WEBKIT_ONLY_SPEC = /seb-webkit\.spec\.ts$/;

/**
 * SEB の WebKit で記録と実行が成り立つかを見る spec (`webkit-seb`)。エンジンで経路が変わる貼り付けと IME と、
 * cross-origin isolation が要る実行 (`/seb/…` の入口。#1049) と、Python の runner の隔離 (#1050) と、`blob:` の Worker が
 * 起きない WebKit の形での実行 (#1574) に絞る。
 */
const WEBKIT_SPECS = [
  WEBKIT_ONLY_SPEC,
  /seb-entry-runtime\.spec\.ts$/,
  /python-isolation\.spec\.ts$/,
  /seb-blob-worker\.spec\.ts$/,
  /external-paste\.spec\.ts$/,
  /internal-paste\.spec\.ts$/,
  /ime-provenance\.spec\.ts$/,
  /ime-undo\.spec\.ts$/,
];

/**
 * 終了の見張り (scripts/exit-watch.mjs。`npm run test` / `test:build` が通す) が E2E_EXIT_WATCH_FILE を渡したときだけ、
 * reporter の**先頭**に段階の記録 (scripts/exit-watch-reporter.mjs) を入れる (#1068)。先頭でないと、記録から
 * 「他のレポーターの onEnd の途中」と「レポーターの後」を分けられない。playwright.build.config.ts にも同じ定義がある。
 */
const EXIT_WATCH_REPORTER: ReporterDescription[] = process.env.E2E_EXIT_WATCH_FILE
  ? [['./scripts/exit-watch-reporter.mjs']]
  : [];

// production-build.spec.ts は dist (vite preview) を対象にする専用 spec なので、
// dev サーバ向けのこの設定からは外す。実行は playwright.build.config.ts
// (`npm run test:build -w @typedcode/e2e`) が担う。
// deployed.spec.ts はデプロイ済みの staging を相手にする専用 spec (#655) で、実行は
// playwright.deployed.config.ts (`npm run test:deployed -w @typedcode/e2e`) が担う。
const OTHER_CONFIG_SPECS = [/production-build\.spec\.ts$/, /deployed\.spec\.ts$/];

export default defineConfig({
  testDir: './tests',
  testIgnore: OTHER_CONFIG_SPECS,
  // 下の webServer がこの作業ツリーのサーバか (別の worktree のサーバを再利用していないか) を、
  // テストより前に照合する (#552)。Playwright は webServer の準備を globalSetup より先に済ませる。
  globalSetup: './global-setup.ts',
  // `@shots` は人が見る証跡を撮るだけで何も assert しない (tests/shots.spec.ts / ADR-0036)。
  // 検査ではないので通常の実行と CI のシャードからは外し、`npm run shots` (SHOTS=1) のときだけ走らせる。
  // `@nightly` は長い・ランダムな検査 (tests/model/ の model-based E2E 長尺 / #436) と、外部の配信物に依存する
  // C / Python の実行のスモーク (tests/code-execution-c-python.spec.ts / #589) で、PR ゲートには重い・不安定。
  // 通常の実行と CI のシャードからは外し、NIGHTLY=1 のときだけ含める (.github/workflows/e2e-nightly.yml)。
  // `@bench` は記録側 PoSW のベンチ (tests/posw.bench.spec.ts / ADR-0045)。数値を吐くだけで assert しないので、
  // 検査から外し、`npm run bench:posw` (BENCH=1) のときだけ走らせる。
  grepInvert: excludedTags(),
  // PoSW (Web Worker でのハッシュ計算) と export + verify-cli の full 再計算が絡むため重い。
  // 遅い CI ランナーでも収まるよう長めに取る。
  timeout: 300_000,
  expect: { timeout: 15_000 },
  // 既定はファイル単位の分配 (同じファイルのテストは同じ worker で順に走る)。CI の PR ゲート (deploy.yml の e2e-shard) だけは
  // CLI の --fully-parallel でテスト単位に分配し、16 分割の各組へ均す (#1037)。nightly・撮影・ベンチと手元の実行はこのまま。
  fullyParallel: false,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  // PoSW Worker が CPU を食うため無制限並列にはしないが、テスト時間の大半は
  // 打鍵待ち・sync 待ちの wall-clock なので 2 並列までは安全域 (CI ランナーは 4 vCPU)。
  // flake が再発したら 1 に戻す (その場合も spec の --mode fast 整合は維持する)。
  workers: 2,
  // CI の json は retry で通った flaky を拾う入力 (scripts/e2e-flaky.mjs / #583)。出力先は固定で、
  // deploy.yml の e2e-shard が読む。本番ビルド向け (playwright.build.config.ts) は reports/e2e-build.json に分ける。
  // 先頭の EXIT_WATCH_REPORTER は終了の見張りが渡したときだけ入る (#1068)。
  reporter: [
    ...EXIT_WATCH_REPORTER,
    ...(isCI
      ? ([['list'], ['html', { open: 'never' }], ['github'], ['json', { outputFile: 'reports/e2e.json' }]] as const)
      : ([['list'], ['html', { open: 'never' }]] as const)),
  ],

  use: {
    baseURL: BASE_URL,
    // 言語とタイムゾーンを実行環境 (CI は UTC、手元は JST など) に依存させない (#597)。値は browser-env.ts
    ...E2E_BROWSER_ENV,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: isCI ? 'retain-on-failure' : 'off',
    // 1 つの操作・遷移の上限 (#584)。既定の 0 (上限なし) だと、止まった待ちはテスト全体の上限まで待ち、
    // 失敗もテストのタイムアウトとしか出ない。actionTimeout は context の既定 timeout になるので、click などの
    // 操作だけでなく、timeout を渡していない waitForFunction / waitForEvent / locator.waitFor もこの値で切れる。
    // 30 秒を超えて待つ箇所 (起動待ちの BOOT_TIMEOUT_MS など) は、その呼び出しに timeout を渡す。
    // expect の待ちは上の expect.timeout が決める。
    actionTimeout: 30_000,
    navigationTimeout: 30_000,
    // 外部ペースト/内部ペーストのシナリオでクリップボードを実操作するため付与。
    permissions: ['clipboard-read', 'clipboard-write'],
  },

  projects: [
    {
      name: 'chromium',
      // project の testIgnore は上の testIgnore を置き換えるので、両方を書く
      testIgnore: [...OTHER_CONFIG_SPECS, WEBKIT_ONLY_SPEC],
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: [
            // getDisplayMedia (画面共有) を headless でも自動許可・自動ソース選択する。
            // ピッカー UI を出さず本物の MediaStream を得てキャプチャ経路を検証する。
            '--use-fake-ui-for-media-stream',
            '--use-fake-device-for-media-stream',
            '--auto-select-desktop-capture-source=Entire screen',
            // 撮影だけ: 画面の一部だけを描き直すと、丸い角の色が 1〜4 段ずれ、同じ画面が違う画像になる (#1520)
            ...(process.env.SHOTS === '1' ? ['--disable-partial-raster'] : []),
          ],
        },
      },
    },
    // SEB の中の WebKit で記録できること (ADR-0064 の Decision 1 / #1048)。PR ゲートと通常の実行には入れず、
    // `npm run test:webkit` (WEBKIT=1) と毎晩の e2e-nightly.yml だけが走らせる。
    ...(process.env.WEBKIT === '1'
      ? [
          {
            name: 'webkit-seb',
            testMatch: WEBKIT_SPECS,
            use: {
              ...devices['Desktop Safari'],
              userAgent: SEB_USER_AGENT,
              // 上の clipboard-write は WebKit に無い権限で、渡すとページを開くときに落ちる。書き込みは権限なしで通る
              permissions: [],
            },
          },
        ]
      : []),
  ],

  // `port:` は TCP 応答しか見ないため、既定ポートを別プロセスが握っていると
  // reuseExistingServer 時に「自分のサーバ」と誤認しうる (ローカル開発時のみ影響、
  // CI は reuseExistingServer: false)。別の worktree の本物の editor / workers / verify が
  // 握っている場合は globalSetup (global-setup.ts) が作業ツリーの識別子を照合して落とす (#552)。
  // 起動コマンド自体にもポートを渡し、E2E_EDITOR_PORT / E2E_WORKERS_PORT を指定したときに
  // 実際にそのポートで上がるようにする (指定しない限りは無指定と同じ既定ポートに上がる)。
  // 配線は scripts/dev.mjs (「起動」の節、120-147 行目) と同じパターンを踏襲する。
  webServer: [
    {
      name: 'workers',
      // wrangler dev は env を読まないため、コマンド側に --port を渡す。作業ツリーの識別子
      // (--var DEV_WORKTREE_ID) は packages/workers の dev スクリプト自体が渡す (#552)。
      command: `npm run dev -w @typedcode/workers -- --port ${WORKERS_PORT}`,
      cwd: '../..',
      port: WORKERS_PORT,
      reuseExistingServer: !isCI,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      name: 'editor',
      // exam の出題者鍵だけ E2E 用に差し替える設定で起こす (開発者の鍵置き場 localKeys.ts は書き換えない。#229)。
      command: 'npm run dev -w @typedcode/editor -- --config ../e2e/vite.editor.config.mjs',
      // packages/editor/vite.config.ts が EDITOR_PORT (server.port + strictPort) と
      // WORKERS_PORT (VITE_API_URL 追従) を既に読む実装になっている。受け口は
      // 実装済みで、これまで渡していなかっただけなので env で渡す。
      // VERIFY_PORT / AUTHOR_PORT は editor の `/verify` と `/author` のリダイレクト先 (#829 / #807。verify-web-via-editor.spec.ts が通る。
      // 他の spec は verify と author を直接開く)。
      env: {
        EDITOR_PORT: String(EDITOR_PORT),
        WORKERS_PORT: String(WORKERS_PORT),
        VERIFY_PORT: String(VERIFY_PORT),
        AUTHOR_PORT: String(AUTHOR_PORT),
      },
      cwd: '../..',
      port: EDITOR_PORT,
      reuseExistingServer: !isCI,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      name: 'verify',
      // editor と同じく exam の出題者鍵だけ E2E 用に差し替える設定で起こす (`.tcexam` の署名検証。#229)。
      command: 'npm run dev -w @typedcode/verify -- --config ../e2e/vite.verify.config.mjs',
      // packages/verify/vite.config.ts は VERIFY_PORT があると server.port + strictPort にする
      // (別プロセスが握っていたら黙ってずらさず失敗する)。
      env: { VERIFY_PORT: String(VERIFY_PORT) },
      cwd: '../..',
      port: VERIFY_PORT,
      reuseExistingServer: !isCI,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      name: 'author',
      // 作問画面は署名鍵を持たない (出題者が入力する) ので、E2E 用の鍵の差し替えは要らない。editor 抜きで単独で起動する (#807)
      command: 'npm run dev -w @typedcode/author',
      // packages/author/vite.config.ts は AUTHOR_PORT があると server.port + strictPort にする
      // (別プロセスが握っていたら黙ってずらさず失敗する)。
      // EDITOR_PORT は、試験を開くリンク (#1603) の行き先
      env: { AUTHOR_PORT: String(AUTHOR_PORT), EDITOR_PORT: String(EDITOR_PORT) },
      cwd: '../..',
      port: AUTHOR_PORT,
      reuseExistingServer: !isCI,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],
});
