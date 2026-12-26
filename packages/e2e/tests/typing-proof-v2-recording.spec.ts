import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { isProofExportFilename } from '@typedcode/shared';
import { EditorApp, readZipEntryText } from './helpers/app.js';
import type { ProofCheckpoint } from './helpers/app.js';
import { deleteFile } from './helpers/explorer.js';
import { openClosedTabsUntilListed, reopenClosedTab } from './helpers/closedTabs.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';

/**
 * #1175 / #1386: editor の新しいタブは typing-proof@2 で記録・署名・復元・export する (#1386 で既定にした)。
 *
 * 1. 既定の /casual (dev の上書きなし) で、打鍵・内部ペースト・言語の切り替えを経た export が verify-cli で検証を通り、
 *    時刻の証拠 (temporal) が `anchored` になる
 *    - どのイベントも `posw` を持たず、PoSW の Worker も起動しない。`contentChange` はどれも `edit` を持つ
 *    - 最初のイベントに署名済みの cp がある (legacy は 100 イベント目から)
 * 2. リロードと、閉じたタブの開き直しを経ても typing-proof@2 のまま続き、復元の後の `edit.group` は前の番号と重ならない。
 *    2 つのタブを入れた ZIP がどちらも verify-cli で通る
 */

interface RecordedProof {
  kind?: unknown;
  specVersion?: unknown;
  checkpoints?: ProofCheckpoint[];
  proof: { events: Array<{ type: string; edit?: { kind: string; group: number } | null; [key: string]: unknown }> };
}

/** 記録に失敗して捨てられたイベントがあれば editor は console.error を出す。それを集める */
function collectRecordingErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && /Event recording error|\[EventRecorder\]/.test(message.text())) {
      errors.push(message.text());
    }
  });
  return errors;
}

/** 起動した PoSW の Worker の URL を集める */
function collectPoswWorkers(page: Page): string[] {
  const urls: string[] = [];
  page.on('worker', (worker) => {
    if (worker.url().includes('poswWorker')) urls.push(worker.url());
  });
  return urls;
}

/** ZIP の proof.json を、名前で引けるようにして返す */
async function readProofs(zipPath: string): Promise<Map<string, RecordedProof>> {
  const zip = await JSZip.loadAsync(readFileSync(zipPath));
  const proofs = new Map<string, RecordedProof>();
  for (const name of Object.keys(zip.files).filter(isProofExportFilename)) {
    const proof = JSON.parse(await zip.files[name]!.async('string')) as RecordedProof;
    proofs.set(name, proof);
  }
  return proofs;
}

const editGroups = (events: RecordedProof['proof']['events']): number[] =>
  events.filter((event) => event.type === 'contentChange').map((event) => event.edit?.group ?? -1);

test('既定の /casual: typing-proof@2 で、打鍵・内部ペースト・言語の切り替えを経た export が、PoSW 無しで verify-cli を通り anchored になる', async ({
  page,
}) => {
  const recordingErrors = collectRecordingErrors(page);
  const poswWorkers = collectPoswWorkers(page);
  const app = new EditorApp(page);
  await app.openCasualFresh();
  expect((await app.snapshot()).tabs.map((t) => t.proofSpec)).toEqual(['typing-proof@2']);

  await app.typeCode('int a = 1;\n');
  await app.selectAllCopyPaste();
  await app.setLanguage('python');
  await app.typeCode('b = 2\n');
  await app.waitForSynced();

  const zipPath = await app.exportAllTabs();
  const { passed, stdout, stderr, verdicts } = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);

  expect(recordingErrors, 'no event was dropped while recording').toEqual([]);
  expect(passed, stdout + stderr).toBe(true);
  expect(verdicts.map((v) => [v.spec, v.valid, v.assurance.temporal])).toEqual([['typing-proof@2', true, 'anchored']]);
  expect(verdicts[0]!.languageHistory!.map((h) => h.language)).toEqual(['c', 'python']);

  const [proof] = [...(await readProofs(zipPath)).values()] as [RecordedProof];
  expect(proof).toMatchObject({ kind: 'typing-proof', specVersion: 2 });
  const { events } = proof.proof;
  expect(
    events.filter((event) => 'posw' in event).map((event) => event.type),
    'events with posw'
  ).toEqual([]);
  expect(poswWorkers, 'PoSW workers').toEqual([]);
  const changes = events.filter((event) => event.type === 'contentChange');
  expect(changes.map((event) => event.inputType)).toContain('insertFromInternalPaste');
  expect(
    changes.filter((event) => !event.edit).map((event) => event.sequence),
    'contentChange without an edit'
  ).toEqual([]);

  // 最初のイベントの cp に署名が付いている (signed-checkpoint@2)
  const first = proof.checkpoints![0]!;
  expect(first.eventIndex).toBe(0);
  expect(first.signature?.payload).toMatchObject({
    kind: 'signed-checkpoint',
    specVersion: 2,
    proofSpec: 'typing-proof@2',
    checkpointIndex: 0,
  });

  for (const readme of ['README.md', 'README.ja.md']) {
    expect(await readZipEntryText(zipPath, readme), readme).not.toMatch(/PoSW/i);
  }
});

test('typing-proof@2 のタブは、リロードと削除したファイルの開き直しを経ても同じ仕様で続き、復元の後の edit の番号が前と重ならない', async ({
  page,
}) => {
  const recordingErrors = collectRecordingErrors(page);
  /** session/start と sign に申告した仕様 */
  const declaredSpecs = new Set<unknown>();
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() !== 'POST' || !['/api/session/start', '/api/checkpoint/sign'].includes(pathname)) return;
    declaredSpecs.add((request.postDataJSON() as { proofSpec?: unknown } | null)?.proofSpec);
  });
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int a = 1;\n');
  await app.addTab();
  await app.typeCode('int b = 2;\n');
  await app.waitForSynced();
  const before = (await app.snapshot()).tabs.map(({ id, filename, totalEvents }) => ({
    id,
    proofName: `${filename.replace(/\.[^.]+$/, '')}_proof.json`,
    totalEvents,
  }));
  const [reloaded, reopened] = before as [(typeof before)[0], (typeof before)[0]];

  await app.reloadAndResume();
  await app.switchToTab(reloaded.id);
  await app.typeCode('int c = 3;\n');

  await app.switchToTab(reopened.id);
  await app.waitForSynced();
  await deleteFile(app, reopened.id);
  await openClosedTabsUntilListed(app, reopened.id);
  await reopenClosedTab(app, reopened.id);
  await app.typeCode('int d = 4;\n');
  await app.waitForSynced();
  expect((await app.snapshot()).tabs.map((t) => t.proofSpec)).toEqual(['typing-proof@2', 'typing-proof@2']);
  expect([...declaredSpecs], 'every request declares the spec of its tab').toEqual(['typing-proof@2']);

  const zipPath = await app.exportAllTabs();
  const { passed, stdout, stderr, verdicts } = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);

  expect(recordingErrors, 'no event was dropped while recording').toEqual([]);
  expect(passed, stdout + stderr).toBe(true);
  expect(verdicts.map((v) => [v.spec, v.valid, v.assurance.temporal])).toEqual([
    ['typing-proof@2', true, 'anchored'],
    ['typing-proof@2', true, 'anchored'],
  ]);

  const proofs = await readProofs(zipPath);
  for (const { proofName, totalEvents } of before) {
    const { events } = proofs.get(proofName)!.proof;
    const old = editGroups(events.slice(0, totalEvents));
    const added = editGroups(events.slice(totalEvents));
    expect(old.length, `${proofName}: edits before the restore`).toBeGreaterThan(0);
    expect(added.length, `${proofName}: edits after the restore`).toBeGreaterThan(0);
    expect(Math.min(...added), `${proofName}: the first edit group after the restore`).toBeGreaterThan(
      Math.max(...old)
    );
  }
});
