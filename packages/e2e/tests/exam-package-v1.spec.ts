import { webcrypto } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { EditorApp, readProofJson } from './helpers/app.js';
import { authorUrl, openAuthorFolder } from './helpers/author.js';
import { EXAM_STRICT_FLAGS, loadExamFixture } from './helpers/examFixture.js';
import { runVerifyCli, runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * 試験の新仕様 (exam-package@1 / typing-proof@1) の実ブラウザでの round-trip (#936、親 #916)。
 *
 * D3 (#935) は editor が新仕様の試験を開く経路を入れたが、実ブラウザで通したのは casual だけだった。ここで、
 * 解錠 → 打鍵 → export → `verify-cli --exam-package` が束縛まで pass する流れを新仕様でも縛る。
 *
 * 1. fixture (`buildExamPackageV1` で作った p1.v1.json): editor の試験ゲートで開いて記録・export し、verify-cli で pass。
 *    別の exam-package@1・legacy の `.tcexam`・出題者鍵を信頼しない registry では通らない (負のオラクル)
 * 2. 作問画面 (dev で新仕様に切り替え) が書き出した exam-package@1: 同じ流れで pass。公開鍵は同梱されない (#916 決定 6)。
 *    既定 (切り替えなし) の作問画面は legacy の `.tcexam` を書く
 *
 * 作問画面の鍵はテストが作る使い捨て。editor には `page.route` で fixtures/exam/authority-keys.mjs の応答へ公開鍵を足し、
 * verify-cli には同じ公開鍵を足した .mjs を `examAuthorityKeysModule` で渡す (秘密鍵はディスクに置かない)。
 */

const fixture = loadExamFixture();

/** fixture が無いときの扱い (CI は配線の壊れなので落とし、手元は skip)。あれば fixture を返す */
function requireFixture() {
  if (!fixture) {
    if (process.env.CI)
      throw new Error('exam fixture is missing: `npm run setup -w @typedcode/e2e` did not generate it');
    test.skip(true, 'exam fixture 未生成 (npm run setup -w @typedcode/e2e で作る)');
    throw new Error('unreachable');
  }
  return fixture;
}

const ANSWER = 'int main(void) {\n  return 0;\n}\n';

test('exam-package@1 の fixture: 解錠 → 打鍵 → export → verify-cli --exam-package が束縛まで pass し、別のパッケージ・legacy・信頼しない registry では通らない', async ({
  page,
}) => {
  const f = requireFixture();
  const app = new EditorApp(page);
  await app.openModeFresh('exam', { screenShare: 'share', waitReady: false });
  await app.unlockExam(f.packageV1Path, f.code);
  await app.typeCode(ANSWER);
  await app.waitForSynced();
  const zipPath = await app.exportViaLogButton();

  // 新仕様の proof として記録されている (root の anchor に束縛される。legacy の `exam` ブロックは無い)
  const proof = (await readProofJson(zipPath)) as { kind?: string };
  expect(proof.kind, 'typing-proof@1 の proof は kind を持つ').toBe('typing-proof');

  const ok = runVerifyCliWithResult(zipPath, [...EXAM_STRICT_FLAGS, '--exam-package', f.packageV1Path], {
    examAuthorityKeys: true,
  });
  expect(ok.exitCode, ok.stdout + ok.stderr).toBe(0);
  expect(ok.results[0]!.spec).toBe('typing-proof@1');
  // exit 0 だけでは束縛ブロックの欠落を見逃すので、束縛の PASS 行を固定する (段ごとの行は新仕様には無く、1 行にまとまる)
  expect(ok.stdout).toContain('--- Exam binding (ADR-0006) ---');
  expect(ok.stdout).toMatch(/Root binding:\s+PASS/);
  expect(ok.stdout).toMatch(/Binding:\s+PASS/);

  const other = runVerifyCli(zipPath, ['--mode', 'fast', '--exam-package', f.otherPackageV1Path], {
    examAuthorityKeys: true,
  });
  expect(other.exitCode, other.stdout + other.stderr).toBe(1);

  const legacy = runVerifyCli(zipPath, ['--mode', 'fast', '--exam-package', f.packagePath], {
    examAuthorityKeys: true,
  });
  expect(legacy.exitCode, legacy.stdout + legacy.stderr).toBe(1);

  const untrusted = runVerifyCli(zipPath, ['--mode', 'fast', '--exam-package', f.packageV1Path]);
  expect(untrusted.exitCode, untrusted.stdout + untrusted.stderr).toBe(1);
});

const FOLDER = 'e2e-material-936';

/** 1 問の教材 (初期コードつき) と、それを採用した試験定義 */
const MATERIAL: Record<string, string> = {
  'p1.problem.yaml': 'format: tc-problem/1\nid: p1\ntitle: 最大値\nstatement: p1.md\nstarter: p1.c\n',
  'p1.md': '# 最大値\n',
  'p1.c': 'int main(void) { /* STARTER-936 */ return 0; }\n',
  '期末.exam.yaml': 'format: tc-exam/1\nexamId: final-936\nkind: exam\nlanguages: [c]\nproblems: [p1.problem.yaml]\n',
};

/** 書き出しのパネルを開く */
async function openExportPanel(page: Page): Promise<void> {
  if (await page.locator('#author-settings-panel').isHidden()) await page.locator('#author-settings-toggle').click();
  await expect(page.locator('#author-settings-panel')).toBeVisible();
}

/** このテストだけの出題者鍵を作り、editor のゲートと verify-cli がその公開鍵を信頼するようにする */
async function trustFreshAuthorityKey(page: Page, keyId: string) {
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
  await page.route('**/fixtures/exam/authority-keys.mjs*', async (route) => {
    const response = await route.fetch();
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

/** 作問画面から試験を書き出してダウンロードし、そのパスと監督コードを返す */
async function exportFromAuthor(
  page: Page,
  keyId: string,
  privateJwk: JsonWebKey
): Promise<{ path: string; code: string; filename: string }> {
  await openAuthorFolder(page, FOLDER, MATERIAL);
  await openExportPanel(page);
  await expect(page.locator('#author-build-btn')).toHaveAttribute('data-kind', 'exam');
  await page.locator('#author-keyid').fill(keyId);
  await page.locator('#author-jwk').fill(JSON.stringify(privateJwk));
  const code = await page.locator('#author-token').inputValue();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#author-build-btn').click()]);
  const path = test.info().outputPath(download.suggestedFilename());
  await download.saveAs(path);
  return { path, code, filename: download.suggestedFilename() };
}

test('作問画面を dev で新仕様にして書き出した exam-package@1 を、editor で開いて記録・export すると verify-cli --exam-package が束縛まで pass し、公開鍵は同梱されない', async ({
  page,
}) => {
  requireFixture();
  const keyId = 'exam-e2e-author-936';
  const keys = await trustFreshAuthorityKey(page, keyId);
  // 切り替えは author の origin だけに置く (editor の方には置かない。試験のタブの仕様はパッケージの形式が決める)
  const authorOrigin = new URL(authorUrl()).origin;
  await page.addInitScript((origin) => {
    if (window.location.origin === origin) window.localStorage.setItem('typedcode.dev.proofSpec', 'typing-proof@1');
  }, authorOrigin);

  // 新仕様では公開鍵を同梱する選択肢を出さない (#916 決定 6)
  await openAuthorFolder(page, FOLDER, MATERIAL);
  await openExportPanel(page);
  await expect(page.locator('#author-build-btn')).toHaveAttribute('data-package-format', 'exam-package@1');
  await expect(page.locator('#author-embed-pubkey-field')).toBeHidden();

  const exported = await exportFromAuthor(page, keyId, keys.privateJwk);
  expect(exported.filename).toBe('final-936.tcexam');
  const file = JSON.parse(readFileSync(exported.path, 'utf8')) as Record<string, unknown>;
  expect([file.kind, file.specVersion]).toEqual(['exam-package', 1]);
  expect(file).not.toHaveProperty('publicKeyJwk');

  const app = new EditorApp(page);
  await app.openModeFresh('exam', { screenShare: 'share', waitReady: false });
  await app.unlockExam(exported.path, exported.code);
  expect(keys.wasTrusted(), 'the gate loaded the authority keys through the route').toBe(true);
  expect((await app.snapshot()).tabs.map((t) => [t.filename, t.content.includes('/* STARTER-936 */')])).toEqual([
    ['p1.c', true],
  ]);
  await app.typeCode(ANSWER);
  await app.waitForSynced();
  const zipPath = await app.exportViaLogButton();

  const ok = runVerifyCliWithResult(zipPath, [...EXAM_STRICT_FLAGS, '--exam-package', exported.path], {
    examAuthorityKeys: true,
    examAuthorityKeysModule: keys.keysModule,
  });
  expect(ok.exitCode, ok.stdout + ok.stderr).toBe(0);
  expect(ok.results[0]!.spec).toBe('typing-proof@1');
  expect(ok.stdout).toMatch(/Binding:\s+PASS/);

  // 負のオラクル: この鍵を信頼しない (fixture の鍵だけの) verify-cli は通さない
  const untrusted = runVerifyCli(zipPath, ['--mode', 'fast', '--exam-package', exported.path], {
    examAuthorityKeys: true,
  });
  expect(untrusted.exitCode, untrusted.stdout + untrusted.stderr).toBe(1);
});

test('作問画面は既定 (切り替えなし) では legacy の .tcexam を書き、公開鍵の同梱の選択肢を出す', async ({ page }) => {
  requireFixture();
  const keys = await trustFreshAuthorityKey(page, 'exam-e2e-author-936-legacy');
  await openAuthorFolder(page, FOLDER, MATERIAL);
  await openExportPanel(page);
  await expect(page.locator('#author-build-btn')).toHaveAttribute('data-package-format', 'legacy');
  await expect(page.locator('#author-embed-pubkey-field')).toBeVisible();

  const exported = await exportFromAuthor(page, 'exam-e2e-author-936-legacy', keys.privateJwk);
  const file = JSON.parse(readFileSync(exported.path, 'utf8')) as Record<string, unknown>;
  expect([file.kind, file.formatVersion]).toEqual([undefined, 1]);
});
