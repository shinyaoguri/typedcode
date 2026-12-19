import { test, expect, type Page } from '@playwright/test';
import { CLANG_BUNDLE_URL, PYODIDE_CDN_URL, PYPI_ORIGINS } from '../../code-runtime/src/origins.js';
import { TURNSTILE_ORIGIN } from '../../editor/src/config/deliveryHeaders.js';
import { FONT_AWESOME_FONT, PYPI_PROBE_PACKAGE } from '../../editor/src/dev/sebProbeCore.js';
import { EditorApp, readProofEvents } from './helpers/app.js';
import {
  FIRST_RUN_TIMEOUT_MS,
  TERMINAL,
  replaceCode,
  runAndWait,
  startRun,
  terminalText,
  waitOutcome,
} from './helpers/cExecution.js';
import { runVerifyCli } from './helpers/verifyCli.js';

/**
 * SEB 用の入口 (`/seb/casual`。COEP `require-corp`) で、実物の実行系と本物の配信元が使えること
 * (ADR-0064 の Decision 6 / #1049)。Chromium と、SEB の UA の WebKit (project `webkit-seb`) の両方で回す。
 *
 * - C・C++・Python の hello が動き、export した proof が verify-cli (fast) を通る。Python は `input()` も通す。WebKit でも
 *   Python が動くのは、runner が isolation を文書の値ではなく検査用の Worker 同士の受け渡しで確かめるから (#1050)
 * - editor が別 origin から読む部品 (Turnstile・Font Awesome・clang・Pyodide・PyPI) が `require-corp` の文書で読める。
 *   `page.route` で差し替えた応答は CORS / CORP の検査に掛からないので、**本物の配信元に繋ぐ** (差し替えない)
 *
 * 外部の配信物に依存するので `@nightly` (code-execution-c-python.spec.ts と同じ扱い)。ヘッダの値・作業スペースへの移動・
 * JavaScript の実行は、PR ゲートの seb-entry.spec.ts が見る。
 */

test.describe.configure({ timeout: 360_000 });

async function openSebEntry(page: Page): Promise<EditorApp> {
  const app = new EditorApp(page);
  await page.goto('/seb/casual');
  await app.waitReady();
  // WebKit は `credentialless` を実装していないので、true になるのは `require-corp` が効いているときだけ
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  return app;
}

async function expectExportPasses(app: EditorApp): Promise<void> {
  await app.waitForSynced();
  const result = runVerifyCli(await app.exportAllTabs(), ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
}

async function expectHelloRoundTrip(app: EditorApp, code: string, expected: string): Promise<void> {
  await replaceCode(app, code);
  expect(await runAndWait(app.page), `terminal:\n${await terminalText(app.page)}`).toBe('success');
  await expect.poll(() => terminalText(app.page)).toContain(expected);
  await expectExportPasses(app);
}

for (const { language, code } of [
  {
    language: 'c',
    code: '#include <stdio.h>\n\nint main(void) {\n    printf("seb-c-%d\\n", 6 * 7);\n    return 0;\n}\n',
  },
  {
    language: 'cpp',
    code: '#include <cstdio>\n\nint main() {\n    std::printf("seb-cpp-%d\\n", 6 * 7);\n    return 0;\n}\n',
  },
]) {
  test(`${language}: @nightly SEB 用の入口で hello が実行され、export が verify-cli を通る (#1049)`, async ({
    page,
  }) => {
    const app = await openSebEntry(page);
    await app.setLanguage(language);
    await expectHelloRoundTrip(app, code, `seb-${language}-42`);
  });
}

// WebKit では runner (opaque origin の sandbox iframe) の文書の crossOriginIsolated が false になる。runner は文書の値ではなく、
// 検査用の Worker と SharedArrayBuffer を共有して確かめるので、WebKit でも hello と input() (Atomics.wait) が通る (#1050)
test('python: @nightly SEB 用の入口で hello と input() が実行され、export が verify-cli を通る (#1049 / #1050)', async ({
  page,
}) => {
  const app = await openSebEntry(page);
  await app.setLanguage('python');
  await replaceCode(app, 'print("seb-py-" + str(6 * 7))\nname = input("name? ")\nprint("seb-py-input-" + name)\n');
  const run = await startRun(page);
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-stdin-state', 'open', { timeout: FIRST_RUN_TIMEOUT_MS });
  await page.locator(TERMINAL).click();
  await page.keyboard.type('webkit');
  await page.keyboard.press('Enter');
  expect(await waitOutcome(page, run, 60_000), `terminal:\n${await terminalText(page)}`).toBe('success');
  await expect
    .poll(async () => (await terminalText(page)).split('\n').map((line) => line.trim()))
    .toEqual(expect.arrayContaining(['seb-py-42', 'name? webkit', 'seb-py-input-webkit']));
  await expectExportPasses(app);
});

test('@nightly SEB 用の入口で、本物の Turnstile・Font Awesome・clang・Pyodide・PyPI が読める (#1049)', async ({
  page,
}) => {
  const app = await openSebEntry(page);

  // Turnstile: api.js とウィジェットの iframe が動いて token が出ないと、セッションは始まらず #0 は verified にならない
  expect(await page.evaluate(() => typeof (window as unknown as { turnstile?: unknown }).turnstile)).toBe('object');
  expect(
    await page.locator(`script[src^="${TURNSTILE_ORIGIN}/"]`).count(),
    'Turnstile を本物の配信元から読んでいない'
  ).toBeGreaterThan(0);
  await app.typeCode('int a;');
  await app.waitForSynced();
  const [root] = await readProofEvents(await app.exportAllTabs());
  expect(root?.type).toBe('humanAttestation');
  expect(root?.data).toMatchObject({ verified: true, success: true });

  const [pypi] = PYPI_ORIGINS;
  const parts = await page.evaluate(
    async ({ font, clang, pyodide, pypiJson }) => {
      const script = document.createElement('script');
      // `crossorigin` を付けない: runner の importScripts と同じ no-cors の読み込みで、CORP の検査に掛かる
      script.src = pyodide;
      const pyodideLoaded = new Promise<boolean>((resolve) => {
        script.onload = () => resolve(true);
        script.onerror = () => resolve(false);
      });
      document.head.append(script);
      const json = await fetch(pypiJson);
      const { urls } = (await json.clone().json()) as { urls: { url: string }[] };
      return {
        fontFaces: (await document.fonts.load(font)).map((face) => face.status),
        clang: (await fetch(clang, { method: 'HEAD' })).status,
        pyodideLoaded: await pyodideLoaded,
        pypi: json.status,
        pypiFileOrigin: new URL(urls[0]!.url).origin,
        pypiFile: (await fetch(urls[0]!.url)).status,
      };
    },
    {
      font: FONT_AWESOME_FONT,
      clang: CLANG_BUNDLE_URL,
      pyodide: `${PYODIDE_CDN_URL}pyodide.js`,
      pypiJson: `${pypi}/pypi/${PYPI_PROBE_PACKAGE}/json`,
    }
  );
  expect(parts).toEqual({
    fontFaces: ['loaded'],
    clang: 200,
    pyodideLoaded: true,
    pypi: 200,
    pypiFileOrigin: PYPI_ORIGINS[1],
    pypiFile: 200,
  });
});
