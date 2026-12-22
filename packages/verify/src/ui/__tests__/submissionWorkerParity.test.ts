// @vitest-environment happy-dom
/**
 * ZIP をそのまま開いたときの検証 Web の一覧とファイルごとの結論が、verifier の `verifySubmission` と一致する (#1264 受け入れ条件 3)。
 *
 * 材料は verify-cli の `submissionParity.test.ts` が verifySubmission と CLI を比べている #1180・#1181・#1182・#1185 の比較の例。
 * Web 側は本番と同じ組み立て (FileController → VerificationQueue → Worker → VerificationController) で、Worker だけを同じスレッドで
 * 動かす (`createVerificationWorkerCore` を、構造化複製でメッセージを渡す偽の Worker に載せる)。Web の結論は proof の行の
 * `status` が error でないこと、verifier の結論は `decision === 'accepted'`。
 */

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import JSZip from 'jszip';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256HexOfBytes } from '@typedcode/shared';
import { officialTrustSnapshot, verifySubmission } from '@typedcode/verifier';
import { buildMonitoringProof } from '../../../../verify-cli/src/__tests__/helpers/monitoringProof.js';
import { FileProcessor } from '../../services/FileProcessor.js';
import { UIStateManager } from '../../state/UIStateManager.js';
import { VerificationQueue } from '../../state/VerificationQueue.js';
import { VerifyTabManager } from '../../state/VerifyTabManager.js';
import {
  createVerificationWorkerCore,
  type WorkerDefaults,
  type WorkerRequest,
  type WorkerResponse,
} from '../../workers/verificationWorkerCore.js';
import { FileController, type SubmissionReader } from '../controllers/FileController.js';
import {
  VerificationController,
  type VerificationControllerDependencies,
} from '../controllers/VerificationController.js';
import { Sidebar, type SidebarFile } from '../Sidebar.js';
import { TabBar } from '../TabBar.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

// happy-dom 環境では import.meta.url が file: にならないので、パッケージルート (= cwd) から引く
const FIXTURES = join(resolve(process.cwd(), '../verify-cli'), 'src/__tests__/fixtures/proofs');
/** 実 PoSW 付きの有効 proof (`content: ok`・`language: javascript`)。`filename` はチェーンの外の自己申告 */
const VALID = JSON.parse(readFileSync(join(FIXTURES, 'valid.json'), 'utf-8')) as Record<string, unknown>;
const EVALUATION_TIME = '2026-01-01T00:00:00.000Z';
const DEFAULTS: WorkerDefaults = { evaluationTime: EVALUATION_TIME, trustStagingKeys: false, trustBetaKeys: false };

const valid = (filename: string, overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ ...VALID, filename, ...overrides });

/** 最初のイベントの PoSW だけを書き換えた有効 proof のコピー (#1185) */
function withFirstPosw(filename: string, posw: Record<string, unknown>): string {
  const proof = JSON.parse(valid(filename)) as { proof: { events: Array<{ posw: Record<string, unknown> }> } };
  Object.assign(proof.proof.events[0]!.posw, posw);
  return JSON.stringify(proof);
}

/** macOS が ZIP に足す AppleDouble のファイルの先頭 (#1182) */
const APPLE_DOUBLE = new Uint8Array([0x00, 0x05, 0x16, 0x07]);

type Entries = Record<string, string | Uint8Array>;
/** パス → そのファイルが通ったか */
type Verdicts = Record<string, boolean>;

const HONEST_TAB: Entries = { 'honest_proof.json': valid('honest'), 'honest.js': 'ok' };

/** 検証 Worker の中身を同じスレッドで動かす偽の Worker。メッセージは本物と同じく構造化複製 (移すバッファは移す) で渡す */
class InProcessWorker {
  onmessage: ((event: { data: WorkerResponse }) => void) | null = null;
  onerror: ((error: { message: string }) => void) | null = null;
  private terminated = false;
  private readonly handle = createVerificationWorkerCore((message, transfer) => {
    const data = structuredClone(message, { transfer: (transfer ?? []) as Transferable[] });
    setTimeout(() => {
      if (!this.terminated) this.onmessage?.({ data });
    });
  }, DEFAULTS);

  postMessage(request: WorkerRequest): void {
    const data = structuredClone(request);
    setTimeout(() => {
      if (!this.terminated) void this.handle(data);
    });
  }

  terminate(): void {
    this.terminated = true;
  }
}

async function zipOf(entries: Entries): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  return zip.generateAsync({ type: 'uint8array' });
}

const queues: VerificationQueue[] = [];

/** ZIP を検証 Web で開き、検証がすべて終わったときの proof の行ごとの結論 (パス → error でないか) */
async function webVerdicts(zip: Uint8Array): Promise<Verdicts> {
  mountVerifyIndexHtml();
  const tabManager = new VerifyTabManager();
  const sidebar = new Sidebar({ onFileSelect: () => {}, onAddFile: () => {} });
  const tabBar = new TabBar({ onTabSelect: () => {}, onTabClose: () => {} });
  const uiState = new UIStateManager();
  const verification = new VerificationController({
    tabManager,
    sidebar,
    tabBar,
    uiState,
    statusBar: { setError: vi.fn() },
    resultPanel: { finishProgress: vi.fn(), errorProgress: vi.fn() },
    tabController: { showTabContent: vi.fn(), openTabForFile: vi.fn(), updateVerificationProgressUI: vi.fn() },
  } as unknown as VerificationControllerDependencies);
  const queue = new VerificationQueue();
  queues.push(queue);
  queue.setMode('full');
  queue.setOnProgress(({ id, progress, details }) => verification.handleProgress(id, progress, details));
  queue.setOnComplete((id, result) => verification.handleComplete(id, result));
  queue.setOnError((id, error) => verification.handleError(id, error));
  queue.setOnCancelled(vi.fn());
  queue.initialize();
  let n = 0;
  const files = new FileController({
    fileProcessor: new FileProcessor(),
    tabManager,
    uiState,
    verificationQueue: queue,
    readSubmission: ((bytes, format) => queue.readSubmission(bytes, format)) satisfies SubmissionReader,
    sidebar,
    statusBar: { setError: vi.fn() },
    generateId: () => `t${++n}`,
    tabBar,
    onSubmissionChange: (id: string) => verification.recomputeStatus(id),
  } as unknown as ConstructorParameters<typeof FileController>[0]);

  await files.processFile(new File([zip as BlobPart], 'export.zip'));
  const proofTabs = () => tabManager.getAllTabs().filter((tab) => !tab.isPlaintext && !tab.isImage);
  await vi.waitFor(
    () => {
      if (proofTabs().some((tab) => tab.status === 'pending' || tab.status === 'verifying')) {
        throw new Error('still verifying');
      }
    },
    { timeout: 60_000, interval: 20 }
  );

  const rows = (sidebar as unknown as { files: Map<string, SidebarFile> }).files;
  return Object.fromEntries(proofTabs().map((tab) => [rows.get(tab.id)!.relativePath!, tab.status !== 'error']));
}

/** verifier の提出物の検証でのファイルごとの「受理できる」 */
async function sdkVerdicts(zip: Uint8Array): Promise<Verdicts> {
  const result = await verifySubmission(zip, {
    mode: 'full',
    evaluationTime: EVALUATION_TIME,
    trust: officialTrustSnapshot(),
  });
  if (result.status !== 'readable') throw new Error(`unexpected unreadable submission: ${result.code}`);
  return Object.fromEntries(result.files.map((file) => [file.path!, file.decision === 'accepted']));
}

async function verdictsOf(entries: Entries): Promise<{ web: Verdicts; sdk: Verdicts }> {
  const zip = await zipOf(entries);
  return { web: await webVerdicts(zip), sdk: await sdkVerdicts(zip) };
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal('Worker', InProcessWorker);
});

afterEach(() => {
  for (const queue of queues.splice(0)) queue.terminate();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the verify web app and verifySubmission on the comparison examples of #1180, #1182 and #1185', () => {
  /** `main.c` の 2 タブと `main_1.c` のタブ。2 つ目の `main.c` のソースは、別のタブの実名を飛ばして `main_2.c` になる (#1180) */
  const colliding: Entries = {
    'main_proof.json': valid('main.c', { language: 'c' }),
    'main_proof_1.json': valid('main.c', { language: 'c' }),
    'main_1_proof.json': valid('main_1.c', { language: 'c' }),
    'main.c': 'ok',
    'main_1.c': 'ok',
  };

  it.each<[string, Entries, Verdicts]>([
    [
      'tabs whose automatic number skips another tab name (#1180)',
      { ...colliding, 'main_2.c': 'ok' },
      { 'main_proof.json': true, 'main_proof_1.json': true, 'main_1_proof.json': true },
    ],
    [
      'a replaced source under the number that skipped another tab name (#1180)',
      { ...colliding, 'main_2.c': 'FAKE' },
      { 'main_proof.json': true, 'main_proof_1.json': false, 'main_1_proof.json': true },
    ],
    [
      'an older ZIP whose sources overwrote each other (#1180)',
      colliding,
      { 'main_proof.json': true, 'main_proof_1.json': false, 'main_1_proof.json': false },
    ],
    [
      'a replaced source of a tab whose name starts with a dot (#1182)',
      { ...HONEST_TAB, '.draft_proof.json': valid('.draft.c', { language: 'c' }), '.draft.c': 'FAKE' },
      { 'honest_proof.json': true, '.draft_proof.json': false },
    ],
    [
      'a submission zipped again on macOS (#1182)',
      { ...HONEST_TAB, '._honest_proof.json': APPLE_DOUBLE, '__MACOSX/._honest_proof.json': APPLE_DOUBLE },
      { 'honest_proof.json': true },
    ],
    [
      'a proof whose PoSW iteration count was changed (#1185)',
      { ...HONEST_TAB, 'posw_proof.json': withFirstPosw('posw', { iterations: 9_999 }), 'posw.js': 'ok' },
      { 'honest_proof.json': true, 'posw_proof.json': false },
    ],
    [
      'a proof whose recomputed PoSW does not match (#1185)',
      {
        ...HONEST_TAB,
        'posw_proof.json': withFirstPosw('posw', { intermediateHash: '0'.repeat(64) }),
        'posw.js': 'ok',
      },
      { 'honest_proof.json': true, 'posw_proof.json': false },
    ],
  ])(
    'list the same proofs and reach the same conclusion on each for %s',
    async (_label, entries, expected) => {
      const { web, sdk } = await verdictsOf(entries);

      expect({ web, sdk }).toEqual({ web: expected, sdk: expected });
    },
    60_000
  );
});

describe('opening a ZIP in the verify web app (#1264)', () => {
  it('loads the ZIP once through listing its files and verifying all of its proofs', async () => {
    const zip = await zipOf({
      ...HONEST_TAB,
      'second_proof.json': valid('second'),
      'second.js': 'ok',
      'README.md': '#',
    });
    const load = vi.spyOn(JSZip, 'loadAsync');

    const verdicts = await webVerdicts(zip);

    expect({ loads: load.mock.calls.length, verified: Object.keys(verdicts).sort() }).toEqual({
      loads: 1,
      verified: ['honest_proof.json', 'second_proof.json'],
    });
  });
});

describe('the verify web app and verifySubmission on the screenshots of a submission (#1181)', () => {
  const IMAGE = new Uint8Array([1, 2, 3, 4]);
  const OTHER = new Uint8Array([9, 9, 9, 9]);
  let tabs: Entries;

  beforeAll(async () => {
    const shot = await buildMonitoringProof('shot', [
      { kind: 'start' },
      { kind: 'capture', image: IMAGE },
      { kind: 'type', ch: 'x' },
    ]);
    tabs = { 'shot_proof.json': JSON.stringify(shot), 'shot.js': 'x', ...HONEST_TAB };
  }, 60_000);

  it.each<[string, () => Promise<Entries>, boolean]>([
    [
      'the recorded image',
      async () => ({
        'screenshots/manifest.json': JSON.stringify([{ filename: 'a.webp', imageHash: await sha256HexOfBytes(IMAGE) }]),
        'screenshots/a.webp': IMAGE,
      }),
      true,
    ],
    [
      'an image no proof recorded next to the recorded one (#1181)',
      async () => ({
        'screenshots/manifest.json': JSON.stringify([
          { filename: 'a.webp', imageHash: await sha256HexOfBytes(IMAGE) },
          { filename: 'b.webp', imageHash: await sha256HexOfBytes(OTHER) },
        ]),
        'screenshots/a.webp': IMAGE,
        'screenshots/b.webp': OTHER,
      }),
      false,
    ],
  ])(
    'list the same proofs and reach the same conclusion on each for %s',
    async (_label, screenshots, expected) => {
      const { web, sdk } = await verdictsOf({ ...tabs, ...(await screenshots()) });

      const all = { 'honest_proof.json': expected, 'shot_proof.json': expected };
      expect({ web, sdk }).toEqual({ web: all, sdk: all });
    },
    60_000
  );
});
