import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { isProofExportFilename } from '@typedcode/shared';
import { EditorApp, readZipEntryText } from './helpers/app.js';
import type { ProofCheckpoint } from './helpers/app.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';

/**
 * #1175: dev の上書き (`?tcProofSpec=typing-proof@2`) で作ったタブを、typing-proof@2 で記録・署名・復元・export する。
 *
 * 1. 打鍵・内部ペースト・言語の切り替えを経た export が verify-cli で検証を通り、時刻の証拠 (temporal) が `anchored` になる
 *    - どのイベントも `posw` を持たず、PoSW の Worker も起動しない。`contentChange` はどれも `edit` を持つ
 *    - 最初のイベントに署名済みの cp がある (typing-proof@1 と legacy は 100 イベント目から)
 * 2. 上書きの無い editor で開き直して復元しても typing-proof@2 のまま続き、`edit.group` は前の番号と重ならない。新しい
 *    タブは既定の typing-proof@1 になり (上書きは残らない)、混ざった ZIP がどちらも verify-cli で通る
 */

const V2_ENTRY = '/casual?tcProofSpec=typing-proof@2';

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

/** ZIP の proof.json を、仕様の版 (`specVersion`) で引けるようにして返す */
async function readProofsByVersion(zipPath: string): Promise<Map<unknown, RecordedProof>> {
  const zip = await JSZip.loadAsync(readFileSync(zipPath));
  const proofs = new Map<unknown, RecordedProof>();
  for (const name of Object.keys(zip.files).filter(isProofExportFilename)) {
    const proof = JSON.parse(await zip.files[name]!.async('string')) as RecordedProof;
    proofs.set(proof.specVersion, proof);
  }
  return proofs;
}

const editGroups = (events: RecordedProof['proof']['events']): number[] =>
  events.filter((event) => event.type === 'contentChange').map((event) => event.edit?.group ?? -1);

test('typing-proof@2 のタブ: 打鍵・内部ペースト・言語の切り替えを経た export が、PoSW 無しで verify-cli を通り anchored になる', async ({
  page,
}) => {
  const recordingErrors = collectRecordingErrors(page);
  const poswWorkers = collectPoswWorkers(page);
  const app = new EditorApp(page);
  await page.goto(V2_ENTRY);
  await app.waitReady();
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

  const proof = (await readProofsByVersion(zipPath)).get(2)!;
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

test('typing-proof@2 のタブは上書きの無い editor で復元しても続き、edit の番号が重ならず、新しいタブは typing-proof@1 になる', async ({
  page,
}) => {
  const recordingErrors = collectRecordingErrors(page);
  const poswWorkers = collectPoswWorkers(page);
  /** session/start と sign に申告した仕様 */
  const declaredSpecs: Array<[string, unknown]> = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() !== 'POST' || !['/api/session/start', '/api/checkpoint/sign'].includes(pathname)) return;
    declaredSpecs.push([pathname, (request.postDataJSON() as { proofSpec?: unknown } | null)?.proofSpec]);
  });
  const app = new EditorApp(page);
  await page.goto(V2_ENTRY);
  await app.waitReady();
  await app.typeCode('int a = 1;\n');
  await app.waitForSynced();
  const eventsBeforeReload = (await app.snapshot()).tabs[0]!.totalEvents;

  await app.reloadAndResume({ url: '/casual' });
  expect(
    (await app.snapshot()).tabs.map((t) => t.proofSpec),
    'the restored tab keeps its spec'
  ).toEqual(['typing-proof@2']);
  await app.typeCode('int b = 2;\n');
  await app.waitForSynced();
  expect(poswWorkers, 'PoSW workers of the typing-proof@2 tab').toEqual([]);
  expect(new Set(declaredSpecs.map(([, spec]) => spec))).toEqual(new Set(['typing-proof@2']));

  await app.addTab();
  await app.typeCode('int c = 3;\n');
  await app.waitForSynced();
  expect(
    (await app.snapshot()).tabs.map((t) => t.proofSpec),
    'a new tab uses the default spec'
  ).toEqual(['typing-proof@2', 'typing-proof@1']);
  // Worker を見つける仕掛けが効いていること (正の対照)
  expect(poswWorkers.length, 'the typing-proof@1 tab starts a PoSW worker').toBeGreaterThan(0);

  const zipPath = await app.exportAllTabs();
  const { passed, stdout, stderr, verdicts } = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);

  expect(recordingErrors, 'no event was dropped while recording').toEqual([]);
  expect(passed, stdout + stderr).toBe(true);
  expect(verdicts.map((v) => [v.spec, v.valid, v.assurance.temporal]).sort()).toEqual([
    ['typing-proof@1', true, 'anchored'],
    ['typing-proof@2', true, 'anchored'],
  ]);

  const { events } = (await readProofsByVersion(zipPath)).get(2)!.proof;
  const before = editGroups(events.slice(0, eventsBeforeReload));
  const after = editGroups(events.slice(eventsBeforeReload));
  expect(before.length, 'edits before the reload').toBeGreaterThan(0);
  expect(after.length, 'edits after the reload').toBeGreaterThan(0);
  expect(Math.min(...after), 'the first edit group after the reload').toBeGreaterThan(Math.max(...before));
});
