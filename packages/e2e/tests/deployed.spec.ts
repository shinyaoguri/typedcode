import { test, expect, type APIRequestContext } from '@playwright/test';
import { P5_RUNNER_CSP, PYTHON_RUNNER_CSP, SANDBOX_RUNNER_CSP } from '../../code-runtime/src/origins.js';
import { parseCsp } from '../../editor/src/config/deliveryHeaders.js';
import { CHECKPOINT_PUBLIC_KEYS } from '../../shared/src/checkpointKeys/registry.js';
import { EditorApp, claimsRootAnchor, readProofJson } from './helpers/app.js';
import type { ProofCheckpoint } from './helpers/app.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';
import { VerifyWebApp, expectWebCliParity, proofNames } from './helpers/verifyWeb.js';

/**
 * デプロイ済みの staging をブラウザで通す round-trip (#655)。
 *
 * 他の spec の相手は手元のサーバ (vite dev / 手元で build した dist の vite preview + wrangler dev) だけで、
 * secrets を入れて build し直した配信物・本物の staging Worker (session/start・checkpoint/sign・CORS)・
 * Cloudflare の配信 (COEP などのヘッダの下での Turnstile の読み込み) の組み合わせを利用者の操作として
 * 通したことが無い。ここでは `/casual` で打鍵 → export → verify-cli (fast) と、同じ ZIP を verify の配信物
 * (別の Pages プロジェクト・別の origin。#857。`E2E_DEPLOYED_VERIFY_URL` の `/`) に入れるところまでを、1 本で通す。
 *
 * 見るもの:
 * - console error / pageerror が 0 件 (production-build.spec と同じ収集。Cloudflare Web Analytics は除外)
 * - verify-cli (`--mode fast`) が pass
 * - proof に署名付き checkpoint が載り、その keyId (と sessionStartToken の keyId) がすべて staging の鍵。
 *   手元の E2E 鍵ではなく staging の Worker が署名した証拠
 * - sessionStartToken があり root がアンカーされ、`--analysis-bundle` の temporal が `anchored`
 *   (happy-path.spec の ④⑤ と同じ判定)
 * - verify の配信物の判定の状態契約が verify-cli の判定と一致する (`expectWebCliParity`)
 * - staging の鍵の keyId は spec の定数 (`STAGING_CHECKPOINT_KEY_ID`) で、registry.ts に staging の鍵として active で載って
 *   いることも見る
 * - runner のページと Wasmer の worker が、それぞれの CSP をちょうど 1 つだけ返す (#897。Pages の `_headers` の `!` と
 *   splat の解釈は本物の Pages でしか確かめられない)
 * - COEP は SEB 用の入口と共有の部品だけが `require-corp` を 1 つだけ返す (#1049)
 * - JS の実行が runner のページで success になる (#897)
 *
 * 見ないもの: 本物の Turnstile。staging (と PR プレビュー) は Cloudflare の公開テストキー (常に通る) で
 * 動かし、staging の Worker はテストキーの結果を staging でだけ受け付ける (ADR-0049)。production は
 * 本物の Turnstile なので headless では通らず、この spec を当てない (staging の鍵の assert でも落ちる)。
 *
 * dev フック (`__tcTestInsertBlock` / `__tcTestSnapshot`) は配信物に無いので使わない (打鍵は実キー入力)。
 *
 * author の配信物 (別の Pages プロジェクト・別の origin。#858。`E2E_DEPLOYED_AUTHOR_URL` の `/`) は、起動画面が出て
 * console / page エラーが 0 件であることだけを見る (教材フォルダを開く操作は本番ビルドの e2e が見る)。
 *
 * 実行 (専用の playwright.deployed.config.ts。既定・build の config からは外してある):
 *   E2E_DEPLOYED_URL=https://staging.typedcode.pages.dev E2E_DEPLOYED_VERIFY_URL=https://staging.typedcode-verify.pages.dev \
 *     E2E_DEPLOYED_AUTHOR_URL=https://staging.typedcode-author.pages.dev npm run test:deployed -w @typedcode/e2e
 * CI では deploy.yml の e2e-staging job が、publish-staging-{editor,verify,author} が出したその deploy の URL (editor・verify・author) を渡す。
 */

/** verify の配信物のルート (playwright.deployed.config.ts が未設定なら止める) */
function deployedVerifyUrl(): string {
  const url = process.env.E2E_DEPLOYED_VERIFY_URL;
  if (!url) throw new Error('E2E_DEPLOYED_VERIFY_URL is not set (playwright.deployed.config.ts requires it)');
  return new URL('/', url).toString();
}

/** author の配信物のルート (playwright.deployed.config.ts が未設定なら止める) */
function deployedAuthorUrl(): string {
  const url = process.env.E2E_DEPLOYED_AUTHOR_URL;
  if (!url) throw new Error('E2E_DEPLOYED_AUTHOR_URL is not set (playwright.deployed.config.ts requires it)');
  return new URL('/', url).toString();
}

/**
 * staging の Worker の checkpoint 署名鍵 (`packages/shared/src/checkpointKeys/registry.ts` の `environment: 'staging'`)。
 * keyId をここに置き、registry に staging の鍵として active で載っていることを下の test で確かめる。
 * staging の鍵を替えたら (registry に足した上で) ここを直す。
 */
const STAGING_CHECKPOINT_KEY_ID = 'tcp-202606-0e46c9';

/** Cloudflare Web Analytics のビーコン。配信物に差し込まれても本件と無関係 (production-build.spec と同じ)。 */
const isIrrelevant = (text: string) => /cloudflareinsights\.com|cdn-cgi\/rum/.test(text);

test('staging の期待する署名鍵が registry に staging の鍵として active で載っている', () => {
  const entry = CHECKPOINT_PUBLIC_KEYS.find((k) => k.keyId === STAGING_CHECKPOINT_KEY_ID);
  expect(entry, `${STAGING_CHECKPOINT_KEY_ID} が registry.ts に無い`).toBeDefined();
  expect(entry!.status).toBe('active');
  expect(entry!.environment).toBe('staging');
});

test('deployed: casual で打鍵 → export が staging の署名付きで verify-cli と verify の配信物を通る', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    // 読み込みの失敗 (`Failed to load resource: net::ERR_FAILED`) は本文に URL を含まず、URL は location にだけ載る。
    // staging の配信には Web Analytics のビーコンが差し込まれ、/cdn-cgi/rum への送信が CORS で落ちる (#655 で実測)。
    const { url } = msg.location();
    if (isIrrelevant(msg.text()) || isIrrelevant(url)) return;
    consoleErrors.push(url ? `${msg.text()} (${url})` : msg.text());
  });
  page.on('pageerror', (err) => {
    if (!isIrrelevant(err.message)) pageErrors.push(err.message);
  });
  const collected = () => `pageerror:\n${pageErrors.join('\n')}\nconsole.error:\n${consoleErrors.join('\n')}`;

  // ① 配信物の editor で打鍵して export する。
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int main(){return 0;}\n');
  const zipPath = await app.exportAllTabs();

  // ② verify-cli (fast) が pass する。三層保証は `--analysis-bundle` から読む。
  // staging の Worker が署名した proof なので、staging の鍵を時刻証拠に数える `--allow-staging-keys` を付ける
  // (既定の verify-cli は production の鍵だけを数える。#321)。verify の配信物は staging のビルドなので同じ範囲を信頼する。
  const cli = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast', '--allow-staging-keys']);
  expect(cli.passed, cli.stdout + cli.stderr).toBe(true);
  expect(cli.verdicts.length).toBeGreaterThan(0);
  expect(cli.verdicts[0]!.valid).toBe(true);

  // ③ staging の Worker が session を開始し、checkpoint に署名した。keyId が手元の E2E 鍵 (setup-env.mjs が
  // 生成する tcp-e2e-…) や production の鍵なら、別の Worker が応答している。
  const proof = (await readProofJson(zipPath)) as {
    sessionStartToken?: { keyId?: string };
    checkpoints?: ProofCheckpoint[];
    proof?: { events?: unknown[] };
  };
  expect(claimsRootAnchor(proof), 'root is anchored by the session start token').toBe(true);
  expect(proof.sessionStartToken, 'proof carries the session start token').toBeTruthy();
  expect(proof.sessionStartToken!.keyId, 'session start token is signed by the staging key').toBe(
    STAGING_CHECKPOINT_KEY_ID
  );
  const signedKeyIds = (proof.checkpoints ?? []).flatMap((cp) => (cp.signature ? [cp.signature.keyId] : []));
  expect(signedKeyIds.length, 'at least one checkpoint carries a signed envelope').toBeGreaterThan(0);
  expect(new Set(signedKeyIds), 'every signed checkpoint is signed by the staging key').toEqual(
    new Set([STAGING_CHECKPOINT_KEY_ID])
  );

  // ④ 最終イベントまで署名が届いている (happy-path.spec の ⑤ と同じ)。既定の proof は typing-proof@1 (#937) で、その時刻アンカー層も
  // post-hoc の照合 (#320) を通って anchored になる (#939)。条件そのもの (最後の署名 cp が最終イベントを指す) も proof から見る。
  expect(cli.verdicts[0]!.spec).toBe('typing-proof@1');
  const lastSigned = (proof.checkpoints ?? []).filter((cp) => cp.signature).at(-1);
  expect(lastSigned?.eventIndex, 'the last signed checkpoint points at the final event').toBe(
    (proof.proof?.events?.length ?? 0) - 1
  );
  expect(cli.verdicts[0]!.assurance.temporal, 'an honest session is anchored up to its final event').toBe('anchored');

  // ⑤ 同じ ZIP を verify の配信物 (別の origin。#857) に入れ、判定の状態契約が verify-cli の判定と一致する。
  const names = await proofNames(zipPath);
  expect(names.length).toBeGreaterThan(0);
  const web = new VerifyWebApp(page, deployedVerifyUrl());
  await web.open('fast');
  await web.load([zipPath]);
  expectWebCliParity(await web.readVerdicts(names), cli);

  // ⑥ editor と verify のどちらでも console / page エラーが出ていない。
  expect(pageErrors, collected()).toEqual([]);
  expect(consoleErrors, collected()).toEqual([]);
});

/**
 * 配信物の JS の chunk を `/` の HTML から import と URL の参照でたどり、`pattern` に合う最初のパスを返す。Wasmer の worker の
 * 名前は hash 付きで、staging のビルドの中にしか無いので、配信物そのものから探す
 */
async function findDeployedAsset(request: APIRequestContext, pattern: RegExp): Promise<string> {
  const html = await (await request.get('/')).text();
  const queue = [...html.matchAll(/(?:src|href)="(\/assets\/[\w.-]+\.js)"/g)].map((m) => m[1] as string);
  const seen = new Set<string>(queue);
  while (queue.length > 0 && seen.size < 400) {
    const path = queue.shift() as string;
    const body = await (await request.get(path)).text();
    for (const m of body.matchAll(/["'(](\.\/|\/assets\/)([\w./-]+\.js)["')]/g)) {
      const next = m[1] === './' ? new URL(m[2] as string, new URL(path, 'http://x')).pathname : `/assets/${m[2]}`;
      if (pattern.test(next)) return next;
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  throw new Error(`配信物の chunk から ${pattern} が見つからない (${seen.size} 個を見た)`);
}

/** 応答の Content-Security-Policy をすべて読む (Pages が同じ名前を重ねると、行が 2 つか、`, ` でつないだ 1 つになる) */
async function cspValues(request: APIRequestContext, path: string): Promise<string[]> {
  const response = await request.get(path);
  expect(response.status(), path).toBe(200);
  return response
    .headersArray()
    .filter((h) => h.name.toLowerCase() === 'content-security-policy')
    .map((h) => h.value);
}

/**
 * runner のページと Wasmer の worker の CSP (#897)。`_headers` の規則は `/*` の CSP を外して (`! Content-Security-Policy`)
 * から自分の CSP を付ける。Pages の外し方 (detach) は手元の preview では確かめられないので、配信物で、CSP がちょうど
 * 1 つ (2 行でも、`, ` でつないだ 1 行でもない) で、期待する値であることを見る。runner は `<meta>` にも同じ CSP を持つが、
 * ヘッダが 2 つ効くと runner の `'unsafe-eval'` が `/*` の CSP で塞がれる
 */
test('deployed: runner のページと Wasmer の worker が、それぞれの CSP をちょうど 1 つだけ返す (#897)', async ({
  request,
}) => {
  const app = await cspValues(request, '/casual');
  expect(app, 'アプリのページの CSP').toHaveLength(1);
  const appPolicy = parseCsp(app[0] ?? '');
  expect(appPolicy.get('script-src')).not.toContain("'unsafe-inline'");
  expect(appPolicy.get('script-src')).not.toContain("'unsafe-eval'");

  const runnerHtml = await (await request.get('/runner/js/')).text();
  const runnerScript = /<script src="\.\/(runner-[0-9a-f]+\.js)">/.exec(runnerHtml)?.[1];
  expect(runnerScript, runnerHtml).toBeDefined();
  for (const [path, expected] of [
    ['/runner/js/', SANDBOX_RUNNER_CSP],
    [`/runner/js/${runnerScript}`, SANDBOX_RUNNER_CSP],
    ['/runner/python/', PYTHON_RUNNER_CSP],
    ['/runner/p5/', P5_RUNNER_CSP],
  ] as const) {
    expect(await cspValues(request, path), path).toEqual([expected]);
  }

  const clangWorker = await findDeployedAsset(request, /^\/assets\/wasm-runtime\/clangWorker-[\w-]+\.js$/);
  const wasmer = await cspValues(request, clangWorker);
  expect(wasmer, clangWorker).toHaveLength(1);
  expect(parseCsp(wasmer[0] ?? '').get('script-src'), clangWorker).toEqual([
    ...(appPolicy.get('script-src') ?? []),
    "'unsafe-eval'",
  ]);
});

/**
 * COEP / CORP の分け方 (#1049)。SEB 用の入口の文書と、どの入口も使う部品だけが `require-corp` で、部品は CORP も返す。
 * CSP と同じく `/*` の値を外して付け直すので、外れずに `credentialless, require-corp` とつながっていないことを配信物で見る
 */
test('deployed: SEB 用の入口の文書と共有の部品だけが COEP require-corp を 1 つだけ返し、ほかの文書は credentialless のまま (#1049)', async ({
  request,
}) => {
  const clangWorker = await findDeployedAsset(request, /^\/assets\/wasm-runtime\/clangWorker-[\w-]+\.js$/);
  for (const [path, coep, corp] of [
    ['/casual', 'credentialless', undefined],
    ['/seb', 'require-corp', undefined],
    ['/seb/casual', 'require-corp', undefined],
    ['/runner/js/', 'require-corp', 'cross-origin'],
    ['/runner/python/', 'require-corp', 'cross-origin'],
    ['/runner/p5/', 'require-corp', 'cross-origin'],
    [clangWorker, 'require-corp', 'cross-origin'],
  ] as const) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()['cross-origin-embedder-policy'], path).toBe(coep);
    expect(response.headers()['cross-origin-resource-policy'], path).toBe(corp);
  }
});

test('deployed: author の配信物が自分の origin で起動画面を出し、console / page エラーを出さない (#858)', async ({
  page,
}) => {
  const problems: string[] = [];
  page.on('console', (msg) => {
    const { url } = msg.location();
    if (isIrrelevant(msg.text()) || isIrrelevant(url)) return;
    if (msg.type() === 'error' || /Content Security Policy/i.test(msg.text())) problems.push(`${msg.text()} (${url})`);
  });
  page.on('pageerror', (err) => {
    if (!isIrrelevant(err.message)) problems.push(err.message);
  });

  const authorUrl = deployedAuthorUrl();
  await page.goto(authorUrl);
  expect(new URL(page.url()).origin, 'author は editor の origin へ戻らない').toBe(new URL(authorUrl).origin);
  // 覚えている教材フォルダが無い新しい origin では起動画面になる
  await expect(page.locator('#author-root')).toHaveAttribute('data-workspace-state', 'welcome', { timeout: 30_000 });
  await page.waitForLoadState('networkidle');
  expect(problems, problems.join('\n')).toEqual([]);
});

test('deployed: JS の実行が runner のページの Worker で動き、success で終わる (#897)', async ({ page }) => {
  const problems: string[] = [];
  page.on('console', (msg) => {
    const { url } = msg.location();
    if (isIrrelevant(msg.text()) || isIrrelevant(url)) return;
    if (msg.type() === 'error' || /Content Security Policy/i.test(msg.text())) problems.push(`${msg.text()} (${url})`);
  });
  page.on('pageerror', (err) => {
    if (!isIrrelevant(err.message)) problems.push(err.message);
  });

  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('javascript');
  await app.focusEditor();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await page.keyboard.type('console.log("deployed-" + (6*7), self.origin)');

  const terminal = page.locator('#xterm-container');
  await page.locator('#run-code-btn').click();
  await expect(terminal).toHaveAttribute('data-exec-run', '1');
  await expect(terminal).toHaveAttribute('data-exec-state', 'idle', { timeout: 30_000 });
  await expect(terminal).toHaveAttribute('data-exec-outcome', 'success');
  // 実行コードは opaque origin (null) の runner の中で動く
  await expect(terminal.locator('.xterm-rows')).toContainText('deployed-42 null');
  expect(problems, problems.join('\n')).toEqual([]);
});
