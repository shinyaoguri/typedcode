import { webcrypto } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { openAuthorFolder, openExamSettings, openExportView, saveAllDocuments } from './author.js';
import { refetch } from './refetch.js';

/**
 * 作問画面で試験を書き出して受験につなぐ e2e の手順 (#936 / #1144)。鍵はテストごとの使い捨てで、秘密鍵はディスクに置かない。
 */

/**
 * Safe Exam Browser の設定ファイル (author のユニットテストと同じもの)。`configKey` は実機の SEB が使った値で、画面の取得を
 * 許しているので警告が 1 件出る
 */
export const SEB_FILE = {
  path: fileURLToPath(new URL('../../../author/src/seb/__tests__/fixtures/local-exam-capture.seb', import.meta.url)),
  configKey: 'ca3ea64236ffac923f664f6fd971c0d4680ca5571a152072d6b8e296d8fed97f',
} as const;

/** このテストだけの出題者鍵を作り、editor のゲート (このページから開いた別のウィンドウも) と verify-cli がその公開鍵を信頼するようにする */
export async function trustFreshAuthorityKey(page: Page, keyId: string) {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const privateJwk = await webcrypto.subtle.exportKey('jwk', pair.privateKey);
  const publicJwk = await webcrypto.subtle.exportKey('jwk', pair.publicKey);
  const entry = {
    keyId,
    algorithm: 'ECDSA-P256',
    publicKeyJwk: { kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x, y: publicJwk.y },
    status: 'active',
    validFrom: '2026-01-01T00:00:00.000Z',
  };
  let trusted = false;
  await page.context().route('**/fixtures/exam/authority-keys.mjs*', async (route) => {
    const response = await refetch(route);
    const body = await response.text();
    const marker = 'LOCAL_EXAM_AUTHORITY_KEYS = [';
    if (!body.includes(marker)) throw new Error(`unexpected authority keys module: ${body.slice(0, 200)}`);
    trusted = true;
    await route.fulfill({ response, body: body.replace(marker, `${marker}${JSON.stringify(entry)},`) });
  });
  const keysModule = test.info().outputPath('authority-keys.mjs');
  writeFileSync(keysModule, `export const LOCAL_EXAM_AUTHORITY_KEYS = [${JSON.stringify(entry)}];\n`);
  return { privateJwk, keysModule, wasTrusted: () => trusted };
}

/** 作問画面から試験を書き出してダウンロードし、そのパスと監督コードを返す。`choose` は、書き出す前に試験の設定で選ぶ操作 (保存はここでする) */
export async function exportFromAuthor(
  page: Page,
  material: { folder: string; files: Record<string, string> },
  keyId: string,
  privateJwk: JsonWebKey,
  choose?: () => Promise<void>
): Promise<{ path: string; code: string; filename: string }> {
  await openAuthorFolder(page, material.folder, material.files);
  if (choose) {
    await openExamSettings(page, Object.keys(material.files).find((path) => path.endsWith('.exam.yaml'))!);
    await choose();
    // 何も選ばなければ、保存するものは無い
    if (await page.locator('#author-save-all-btn').isEnabled()) await saveAllDocuments(page);
  }
  await openExportView(page);
  await expect(page.locator('#author-build-btn')).toHaveAttribute('data-kind', 'exam');
  await page.locator('#author-keyid').fill(keyId);
  await page.locator('#author-jwk').fill(JSON.stringify(privateJwk));
  const code = await page.locator('#author-token').inputValue();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#author-build-btn').click()]);
  const path = test.info().outputPath(`${material.folder}-${download.suggestedFilename()}`);
  await download.saveAs(path);
  return { path, code, filename: download.suggestedFilename() };
}
