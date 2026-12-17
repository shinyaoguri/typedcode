import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import JSZip from 'jszip';
import { isProofExportFilename } from '@typedcode/shared';
import { EditorApp, readProofEvents, readProofJson, readZipEntryText } from './helpers/app.js';
import type { ProofCheckpoint } from './helpers/app.js';
import { openClosedTabsUntilListed, reopenClosedTab } from './helpers/closedTabs.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * #935 / #937: editor の新しいタブは typing-proof@1 で記録・export する (#937 で既定を legacy から切り替えた)。
 *
 * 1. 既定の /casual (dev の上書きなし) で打鍵 → 言語の切り替え → リロード → タブを閉じて開き直し → export し、
 *    verify-cli (fast) で通す (#731: 切り替えの履歴が検証結果に出る)
 *    - 全イベントの PoSW は 1000 反復 (typing-proof@1 の固定値。legacy は 10,000)。full での再計算は happy-path が担う (不変条件 4)
 *    - 署名 cp は signed-checkpoint@1 (token の仕様で決まる。legacy の cp が混ざらない)
 *    - リロードと閉じたタブの開き直しを経ても同じ仕様で続く (復元が legacy に戻らない)
 * 2. 切り替えより前に作られた legacy のタブ (#916 の決定 3): dev の上書き (`?tcProofSpec=legacy`) で作ったタブを、
 *    上書きの無い editor で復元すると legacy のまま記録を続け、新しく作るタブは typing-proof@1 になる。1 つの ZIP に
 *    両方の proof が混ざり、どちらも verify-cli で通り、README は両方の仕様を書き分ける。legacy の経路の e2e はこの 1 本
 *    - editor は legacy の token を取らない (#963): 上書きで作った legacy のタブも session/start を呼ばず、root 未アンカー・
 *      署名 cp 無しで記録する。editor が送る session/start の body は常に `proofSpec: "typing-proof@1"` を持つ
 */

test('既定の /casual: typing-proof@1 で、打鍵・言語の切り替え・リロード・閉じたタブの開き直しを経た export が verify-cli で pass し、言語の履歴が出る', async ({
  page,
}) => {
  // 記録に失敗したイベント (チェーンに載らず捨てられた) があれば、editor は console.error を出す
  const recordingErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && message.text().includes('Event recording error')) {
      recordingErrors.push(message.text());
    }
  });
  const app = new EditorApp(page);
  await app.openCasualFresh();
  expect((await app.snapshot()).tabs.map((t) => t.proofSpec)).toEqual(['typing-proof@1']);

  await app.typeCode('int a = 1;\n');
  await app.setLanguage('python');
  await app.typeCode('b = 2\n');
  await app.waitForSynced();

  // リロードしても新仕様のまま続く
  await app.reloadAndResume();
  await app.typeCode('c = 3\n');

  // 2 本目のタブを作って閉じ、閉じたタブから開き直しても新仕様のまま続く
  await app.addTab();
  const second = (await app.tabs())[1]!;
  await app.typeCode('d = 4\n');
  await app.waitForSynced();
  await app.requestCloseTab(second.id);
  await app.answerCloseTab('confirm');
  await openClosedTabsUntilListed(app, second.id);
  await reopenClosedTab(app, second.id);
  await app.typeCode('e = 5\n');
  await app.waitForSynced();
  expect((await app.snapshot()).tabs.map((t) => t.proofSpec)).toEqual(['typing-proof@1', 'typing-proof@1']);

  const zipPath = await app.exportAllTabs();
  const result = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);

  expect(recordingErrors, 'no event was dropped while recording').toEqual([]);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(result.results.length).toBeGreaterThan(0);
  for (const entry of result.results) {
    expect(entry.valid, `${entry.filename}: ${entry.errorMessage ?? ''}`).toBe(true);
    expect(entry.spec).toBe('typing-proof@1');
  }

  // 言語の切り替えの履歴 (#731): 最初のタブは c で始まり python に切り替えた
  const first = result.results.find((entry) => (entry.languageHistory ?? []).some((h) => h.language === 'python'));
  expect(first, 'a proof whose language history shows the switch').toBeDefined();
  expect(first!.languageHistory!.map((h) => h.language)).toEqual(['c', 'python']);

  // 最初のタブの proof: 全イベントが 1000 反復で、署名 cp は signed-checkpoint@1
  const events = await readProofEvents(zipPath);
  expect(events.length).toBeGreaterThan(0);
  for (const event of events) {
    expect((event.posw as { iterations?: number } | undefined)?.iterations, `event ${String(event.type)}`).toBe(1000);
  }
  const proof = (await readProofJson(zipPath)) as { checkpoints?: ProofCheckpoint[] };
  const signed = (proof.checkpoints ?? []).filter((cp) => cp.signature);
  expect(signed.length, 'at least one signed checkpoint').toBeGreaterThan(0);
  for (const cp of signed) {
    expect(cp.signature!.payload).toMatchObject({ kind: 'signed-checkpoint', proofSpec: 'typing-proof@1' });
  }
});

test('切り替えより前の legacy のタブは、上書きの無い editor で復元しても legacy のまま続き、新しいタブは typing-proof@1 になり、混ざった ZIP がどちらも verify-cli で通る', async ({
  page,
}) => {
  // editor が送る session/start の body を全部記録する (#963: `proofSpec` を省略した要求を 1 件も出さない)
  const sessionStartBodies: Array<Record<string, unknown>> = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/session/start') {
      sessionStartBodies.push((request.postDataJSON() ?? {}) as Record<string, unknown>);
    }
  });
  const app = new EditorApp(page);
  // 切り替えより前の editor の代わりに、dev の上書きで legacy のタブを作る (URL のクエリだけ。localStorage には残さない)
  await page.goto('/casual?tcProofSpec=legacy');
  await app.waitReady();
  expect((await app.snapshot()).tabs.map((t) => t.proofSpec)).toEqual(['legacy']);
  await app.typeCode('int a = 1;\n');

  // 上書きの無い editor で開き直して復元する
  await app.reloadAndResume({ url: '/casual' });
  expect(
    (await app.snapshot()).tabs.map((t) => t.proofSpec),
    'the restored tab keeps its spec'
  ).toEqual(['legacy']);
  await app.typeCode('int b = 2;\n');

  await app.addTab();
  await app.typeCode('int c = 3;\n');
  await app.waitForSynced();
  expect(
    (await app.snapshot()).tabs.map((t) => t.proofSpec),
    'a new tab uses the default spec'
  ).toEqual(['legacy', 'typing-proof@1']);

  const zipPath = await app.exportAllTabs();
  const result = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(result.results.map((entry) => [entry.valid, entry.spec]).sort()).toEqual([
    [true, 'legacy-typing-proof@1.2.0'],
    [true, 'typing-proof@1'],
  ]);

  // legacy のタブは legacy の token を取らない (#963): root 未アンカー・署名 cp 無し。typing-proof@1 のタブは従来どおり
  // token で root をアンカーし、署名 cp を持つ (正の対照)
  expect(
    result.results.map((entry) => [entry.spec, entry.rootAnchored]).sort(),
    'only the typing-proof@1 tab anchors its root'
  ).toEqual([
    ['legacy-typing-proof@1.2.0', false],
    ['typing-proof@1', true],
  ]);
  const signedBySpec = await signedCheckpointCountsBySpec(zipPath);
  expect(signedBySpec.legacy, 'the legacy proof has no signed checkpoint').toBe(0);
  expect(signedBySpec.v1, 'the typing-proof@1 proof has signed checkpoints').toBeGreaterThan(0);

  // session/start は typing-proof@1 のタブの分だけで、どれも `proofSpec` を持つ
  expect(sessionStartBodies.length, 'the typing-proof@1 tab called session/start').toBeGreaterThan(0);
  expect(
    sessionStartBodies.filter((body) => body.proofSpec !== 'typing-proof@1'),
    'no session/start without proofSpec: typing-proof@1'
  ).toEqual([]);

  // README は入っている両方の仕様を、proof ごとの仕様と反復回数で書き分ける (#611)
  for (const readme of ['README.md', 'README.ja.md']) {
    const text = await readZipEntryText(zipPath, readme);
    expect(text, readme).toMatch(/_proof\.json` \(legacy 1\.2\.0\)/);
    expect(text, readme).toMatch(/_proof\.json` \(typing-proof@1\)/);
    expect(text, readme).toContain('1,000 (typing-proof@1) / 10,000 (legacy 1.2.0)');
  }
});

/** ZIP の proof ごとの署名付き checkpoint の数を、仕様 (legacy / typing-proof@1) ごとに数える */
async function signedCheckpointCountsBySpec(zipPath: string): Promise<{ legacy: number; v1: number }> {
  const zip = await JSZip.loadAsync(readFileSync(zipPath));
  const counts = { legacy: 0, v1: 0 };
  const names = Object.keys(zip.files).filter(isProofExportFilename);
  expect(names.length, 'two proofs in the ZIP').toBe(2);
  for (const name of names) {
    const proof = JSON.parse(await zip.files[name]!.async('string')) as {
      kind?: unknown;
      checkpoints?: ProofCheckpoint[];
    };
    const signed = (proof.checkpoints ?? []).filter((cp) => cp.signature).length;
    if (proof.kind === 'typing-proof') counts.v1 += signed;
    else counts.legacy += signed;
  }
  return counts;
}
