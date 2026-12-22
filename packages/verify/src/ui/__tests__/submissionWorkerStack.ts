/**
 * 提出物 (ZIP・JSON 単体) を検証 Web で開いて検証し終えるまでを、本番と同じ組み立て (FileController → VerificationQueue → Worker →
 * VerificationController) で動かすテスト用の一式。Worker だけを同じスレッドで動かす (`inProcessWorker.ts`)。
 * 使ったテストは `afterEach` で `closeSubmissions` を呼ぶ。
 */
import { vi } from 'vitest';
import { FileProcessor } from '../../services/FileProcessor.js';
import { UIStateManager } from '../../state/UIStateManager.js';
import { VerificationQueue } from '../../state/VerificationQueue.js';
import { VerifyTabManager } from '../../state/VerifyTabManager.js';
import type { VerificationMode, VerifyTabState } from '../../types.js';
import type { WorkerDefaults } from '../../workers/verificationWorkerCore.js';
import { FileController, type SubmissionReader } from '../controllers/FileController.js';
import {
  VerificationController,
  type VerificationControllerDependencies,
} from '../controllers/VerificationController.js';
import { Sidebar, type SidebarFile } from '../Sidebar.js';
import { TabBar } from '../TabBar.js';
import { inProcessWorkerClass } from './inProcessWorker.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

const queues: VerificationQueue[] = [];

/** 開いた提出物の検証の Worker を止め、差し替えた `Worker` を戻す */
export function closeSubmissions(): void {
  for (const queue of queues.splice(0)) queue.terminate();
  vi.unstubAllGlobals();
}

export interface OpenedSubmission {
  files: FileController;
  tabManager: VerifyTabManager;
  statusBar: { setError: ReturnType<typeof vi.fn> };
  /** 照合の結果が付いたと知らされたタブ (`onClassMaterialsChange`) */
  classMaterialsChanged: string[];
  /** proof のタブ (平文・画像を除く) */
  proofTabs(): VerifyTabState[];
  /** タブの、提出物の中のパス (JSON 単体は undefined) */
  pathOf(tabId: string): string | undefined;
}

/** 提出物を検証 Web で開き、proof の検証がすべて終わるまで待つ */
export async function openSubmission(
  file: File,
  defaults: WorkerDefaults,
  mode: VerificationMode = 'full'
): Promise<OpenedSubmission> {
  vi.stubGlobal('Worker', inProcessWorkerClass(defaults));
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
  queue.setMode(mode);
  queue.setOnProgress(({ id, progress, details }) => verification.handleProgress(id, progress, details));
  queue.setOnComplete((id, result) => verification.handleComplete(id, result));
  queue.setOnError((id, error) => verification.handleError(id, error));
  queue.setOnCancelled(vi.fn());
  queue.initialize();
  let n = 0;
  const statusBar = { setError: vi.fn() };
  const classMaterialsChanged: string[] = [];
  const files = new FileController({
    fileProcessor: new FileProcessor(),
    tabManager,
    uiState,
    verificationQueue: queue,
    readSubmission: ((bytes, format) => queue.readSubmission(bytes, format)) satisfies SubmissionReader,
    sidebar,
    statusBar,
    generateId: () => `t${++n}`,
    tabBar,
    onSubmissionChange: (id: string) => verification.recomputeStatus(id),
    onClassMaterialsChange: (id: string) => classMaterialsChanged.push(id),
  } as unknown as ConstructorParameters<typeof FileController>[0]);

  await files.processFile(file);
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
  return {
    files,
    tabManager,
    statusBar,
    classMaterialsChanged,
    proofTabs,
    pathOf: (tabId) => rows.get(tabId)?.relativePath,
  };
}
