import { test, expect, type Page } from '@playwright/test';
import { EditorApp, readProofJson, writeZipVariant } from './helpers/app.js';
import { loadExamFixture } from './helpers/examFixture.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * 試験の許可言語 (#727) の負の対照。fixture の問題パッケージは `allowed.languages = ['c']` (starter も c)
 * なので、実行できる別の言語の Python は許可されない。
 *
 * - 言語セレクタの python の選択肢は無効 (選べない)
 * - select の値を直接 python に書き換えて change を投げても、タブの言語は c のまま (言語変更の境界。
 *   `#block-notification[data-notice="language-not-allowed"]` で断る)
 * - 保存状態 (sessionStorage のタブ状態) を python に書き換えてリロードしても、実行は始まらない
 *   (`data-exec-run` が付かない)。打鍵したコードは復元される
 * - その状態で export した proof は typing-proof@2 (試験の仕様は問題パッケージの形式が決める。#1144) なので、言語はチェーンに記録した `languageSet` から決まる
 *   (#731)。保存状態の書き換えは記録されないので、proof の言語と履歴は c のままで、verify-cli は許可言語の照合を含めて通す
 * - export 後に proof の `language` だけを python に書き換えると、言語がチェーンに束縛されているので verify-cli が exit 1 にする
 *   (#731。負のオラクル)
 *
 * 許可されない言語へ切り替えて戻した (チェーンに python が載る) proof を落とすのは shared のユニット (#731) が見る。
 *
 * 保存状態の書き換えは `addInitScript` でリロードの前に仕込む。
 */

const fixture = loadExamFixture();

/** fixture の試験の作業スペースのタブ状態 (sessionStorage。#889) */
const TABS_KEY = 'typedcode-tabs-w:exam:e2e-exam';

/** sessionStorage の試験のタブ状態の言語を、次の読み込みの前に書き換える。 */
async function tamperRestoredLanguageOnNextLoad(page: Page, language: string): Promise<void> {
  await page.addInitScript(
    ([lang, key]) => {
      if (sessionStorage.getItem('__tc_e2e_tamper_language') !== '1') return;
      sessionStorage.removeItem('__tc_e2e_tamper_language');
      const raw = sessionStorage.getItem(key);
      if (!raw) return;
      const storage = JSON.parse(raw) as { tabs: Record<string, { language: string }> };
      for (const tab of Object.values(storage.tabs)) tab.language = lang;
      sessionStorage.setItem(key, JSON.stringify(storage));
    },
    [language, TABS_KEY] as const
  );
  await page.evaluate(() => sessionStorage.setItem('__tc_e2e_tamper_language', '1'));
}

test('exam: 許可されない言語 (python) は選べず、直接の変更も復元も実行を始めず、proof の言語はチェーンの c のままで、申告だけを python に書き換えると verify-cli が exit 1 にする', async ({
  page,
}) => {
  if (!fixture) {
    if (process.env.CI)
      throw new Error('exam fixture is missing: `npm run setup -w @typedcode/e2e` did not generate it');
    test.skip(true, 'exam fixture 未生成 (npm run setup -w @typedcode/e2e で作る)');
    return;
  }

  const app = new EditorApp(page);
  await app.openExam(fixture.packagePath);
  await app.unlockExam(fixture.code);

  const selector = page.locator('#language-selector');

  await test.step('言語セレクタは許可言語 (c) だけを選ばせる', async () => {
    await expect(selector).toHaveValue('c');
    await expect(selector.locator('option[value="c"]')).toBeEnabled();
    await expect(selector.locator('option[value="python"]')).toBeDisabled();
    await expect(selector.locator('option[value="javascript"]')).toBeDisabled();
  });

  await test.step('試験の C のタブのターミナルには、コマンド行を出さない (#1619)', async () => {
    await expect(page.locator('#xterm-container')).not.toHaveAttribute('data-shell-state', /.*/);
  });

  await test.step('select の値を直接 python にして change を投げても、タブの言語は変わらない', async () => {
    await selector.evaluate((el: HTMLSelectElement) => {
      el.value = 'python';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await expect(page.locator('#block-notification')).toHaveAttribute('data-notice', 'language-not-allowed');
    await expect(selector).toHaveValue('c');
    const snapshot = await app.snapshot();
    expect(snapshot.tabs.map((t) => t.language)).toEqual(['c']);
  });

  const answer = 'int main(void) { return 0; }\n';
  await app.typeCode(answer);
  await app.waitForSynced();

  await test.step('保存状態を python に書き換えてリロードしても、実行は始まらず、コードは残る', async () => {
    await tamperRestoredLanguageOnNextLoad(page, 'python');
    // exam はリロードのたびに画面共有の選択を出すので、reloadAndResume ではなくここで選ぶ。
    await page.reload();
    const share = page.locator('.screen-share-choice-dialog [data-choice="share"]');
    await share.waitFor({ state: 'visible', timeout: 30_000 });
    await share.click();
    await app.waitReady();
    await expect.poll(async () => (await app.snapshot()).tabs.map((t) => t.language)).toEqual(['python']);
    expect((await app.snapshot()).tabs[0]?.content).toContain(answer.trim());

    await page.locator('#run-code-btn').click();
    await expect(page.locator('#block-notification')).toHaveAttribute('data-notice', 'language-not-allowed');
    await expect(page.locator('#xterm-container')).not.toHaveAttribute('data-exec-run', /.*/);
  });

  await test.step('保存状態の書き換えは proof に載らず、proof の言語と履歴はチェーンの c のまま pass する (#731)', async () => {
    const zipPath = await app.exportViaLogButton();
    const proof = (await readProofJson(zipPath)) as { kind?: string; language?: string };
    expect([proof.kind, proof.language]).toEqual(['typing-proof', 'c']);
    const result = runVerifyCliWithResult(zipPath, ['--mode', 'fast', '--exam-package', fixture.packagePath], {
      examAuthorityKeys: true,
    });
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    expect(result.results[0]!.languageHistory?.map((h) => h.language)).toEqual(['c']);
    // stdout のまま読む理由: 束縛の内訳は人向け出力にしか無い (exam-forged-starter.spec.ts と同じ)
    expect(result.stdout).toMatch(/Binding:\s+PASS/);

    await test.step('申告の language だけを python に書き換えた proof は exit 1 (言語はチェーンに束縛されている)', async () => {
      const declaredPython = await writeZipVariant(zipPath, {
        mutateProof: (p) => {
          p.language = 'python';
        },
        outName: 'declared-python.zip',
      });
      const tampered = runVerifyCliWithResult(
        declaredPython,
        ['--mode', 'fast', '--exam-package', fixture.packagePath],
        {
          examAuthorityKeys: true,
        }
      );
      expect(tampered.exitCode, tampered.stdout + tampered.stderr).toBe(1);
      expect(tampered.results[0]!.valid).toBe(false);
    });
  });
});
