import { test, expect } from '@playwright/test';
import { EditorApp } from '../helpers/app.js';
import { runVerifyCli } from '../helpers/verifyCli.js';

/**
 * #434-6: ステータスバーの `#language-selector` で新しく選べる 7 言語を 1 つのタブで順に切り替え、それぞれで打鍵する。
 * HTML / CSS は新しく選べない (#953。既存のタブを開くためだけに選択肢を残す) ので対象に入れない。
 * 言語の変更自体は proof に記録しないので、切り替えるたびに打鍵が記録され (件数が増え)、DOM と内部状態が
 * 一致し続けることを見て、最後の export が verify-cli (fast) で pass することで判定する。
 * CI 時間を抑えるため 1 タブで回す。打つのは Monaco の自動補完で括弧が閉じられない単純な語。
 */

const LANGUAGES = ['c', 'cpp', 'javascript', 'typescript', 'python', 'p5js', 'plaintext'];

test('#953 casual の言語セレクタは HTML / CSS を選ばせず、HTML プレビューのボタンとパネルも無い', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  const selector = page.locator('#language-selector');
  for (const language of ['html', 'css']) {
    const option = selector.locator(`option[value="${language}"]`);
    await expect(option, language).toBeDisabled();
    await expect(option, language).toHaveJSProperty('hidden', true);
  }
  await expect(page.locator('#toggle-preview-btn')).toHaveCount(0);
  await expect(page.locator('#browser-preview')).toHaveCount(0);
});

test('新しく選べる 7 つの言語に順に切り替えてそれぞれで打鍵しても記録が続き、export が verify (fast) で pass する', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  const [tab] = await app.tabs();
  let lastCount = await app.eventCount();

  for (const [i, language] of LANGUAGES.entries()) {
    await app.setLanguage(language);
    await app.typeCode(`w${i}`);
    await app.expectConsistent();
    const current = (await app.tabs())[0]!;
    expect(current).toMatchObject({ id: tab!.id, language });
    const count = await app.eventCount();
    expect(count, `typing in ${language} is recorded`).toBeGreaterThan(lastCount);
    lastCount = count;
  }

  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();
  const result = runVerifyCli(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  await app.expectConsistent();
});

test('#448 100 件目を超えて打鍵を止めると、contentSnapshot まで含めて DOM の件数・ハッシュが内部状態に追いつく', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  // 1 文字あたり keyDown / contentChange / cursor / selection / keyUp でおよそ 5 件。100 件を確実に越える。
  for (let i = 0; i < 4; i++) {
    await app.typeCode('abcdefgh ');
    await app.expectConsistent();
  }
  expect(await app.eventCount()).toBeGreaterThan(100);
});
