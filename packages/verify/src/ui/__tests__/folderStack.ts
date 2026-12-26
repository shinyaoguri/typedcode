/**
 * FSA フォルダを開く・監視する経路の UI テスト用の組み立て (#683 / #703)。
 *
 * 実物の FolderController / FileController / FileProcessor / VerifyTabManager / Sidebar / TabBar /
 * VerificationController / StatusBarUI をつなぐ。ステータスバーの表示は AppController と同じ `renderStatusBar`
 * で決める。検証キューは記録するだけの fake で、`drain` が `runProofVerification` を実際に呼んで
 * `handleComplete` に渡す (Worker の代わり)。監視 (FolderSyncManager) はポーリングに任せず `sync` で 1 回ずつ回す。
 */

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SubmissionInput, SubmissionReadLimits } from '@typedcode/verifier';
import { vi } from 'vitest';
import { FileProcessor } from '../../services/FileProcessor.js';
import { runProofVerification } from '../../services/proofVerification.js';
import { readSubmissionInput, type SubmissionFormat } from '../../services/submissionReading.js';
import { UIStateManager } from '../../state/UIStateManager.js';
import { VerifyTabManager } from '../../state/VerifyTabManager.js';
import type { QueueItem, VerifyTabState } from '../../types.js';
import { FileController } from '../controllers/FileController.js';
import { FolderController } from '../controllers/FolderController.js';
import {
  VerificationController,
  type VerificationControllerDependencies,
} from '../controllers/VerificationController.js';
import { Sidebar } from '../Sidebar.js';
import { StatusBarUI } from '../StatusBarUI.js';
import { renderStatusBar } from '../statusBarView.js';
import { TabBar } from '../TabBar.js';

/**
 * 実 PoSW 付きの有効 proof (content === "ok"、filename `valid` / language `javascript`。スクショの記録は無い)。
 * happy-dom 環境では import.meta.url が file: にならないので、パッケージルート (= cwd) から引く。
 */
export const VALID = readFileSync(
  join(resolve(process.cwd(), '../verify-cli'), 'src/__tests__/fixtures/proofs/valid.json'),
  'utf-8'
);

/** 監視 (FolderSyncManager) はテストから 1 回ずつ回し、終わったら止める。 */
interface SyncInternals {
  syncManager: { forceSync(): Promise<void>; stopWatching(): void };
}

const opened: FolderController[] = [];

/** `afterEach` で呼ぶ。開いたフォルダの監視 (setInterval) を止める。 */
export function stopAllWatching(): void {
  for (const folder of opened.splice(0)) (folder as unknown as SyncInternals).syncManager.stopWatching();
}

export function folderStack() {
  const tabManager = new VerifyTabManager();
  const sidebar = new Sidebar({ onFileSelect: () => {}, onAddFile: () => {} });
  const tabBar = new TabBar({ onTabSelect: () => {}, onTabClose: () => {} });
  const uiState = new UIStateManager();
  const statusBar = new StatusBarUI();

  /** AppController.updateStatusBar と同じ決め方 */
  const render = (message?: string) => renderStatusBar(statusBar, tabManager.getAllTabs(), uiState.getState(), message);

  /** 検証キューの代わり。待ち行列と、検証に回した id の順を記録する。 */
  const waiting = new Map<string, QueueItem>();
  const enqueued: string[] = [];
  const queue = {
    enqueue: (item: QueueItem) => {
      enqueued.push(item.id);
      waiting.set(item.id, item);
    },
    remove: (id: string) => waiting.delete(id),
    reverifyWithManifest: vi.fn(),
    endSubmission: vi.fn(),
  };

  const verification = new VerificationController({
    tabManager,
    sidebar,
    tabBar,
    uiState,
    statusBar,
    resultPanel: { finishProgress: vi.fn(), errorProgress: vi.fn() },
    tabController: { showTabContent: vi.fn(), openTabForFile: vi.fn(), updateVerificationProgressUI: vi.fn() },
  } as unknown as VerificationControllerDependencies);

  /** 提出物の読み込み (検証 Worker の代わり)。`failWith` を入れている間は、Worker の障害として例外で止まる */
  const reads = {
    formats: [] as SubmissionFormat[],
    failWith: null as Error | null,
    limits: undefined as SubmissionReadLimits | undefined,
    /** 読み終えた結果を返す前に待つ */
    hold: undefined as Promise<void> | undefined,
  };

  let n = 0;
  const generateId = () => `t${++n}`;
  const files = new FileController({
    fileProcessor: new FileProcessor(),
    tabManager,
    uiState,
    verificationQueue: queue,
    readSubmission: async (input: SubmissionInput, format: SubmissionFormat) => {
      reads.formats.push(format);
      if (reads.failWith) throw reads.failWith;
      const { hold } = reads;
      const { reading } = await readSubmissionInput(input, { format, limits: reads.limits });
      await hold;
      return { reading };
    },
    sidebar,
    statusBar,
    generateId,
    tabBar,
    onStatusBarUpdate: () => render(),
    onSubmissionChange: (id: string) => verification.recomputeStatus(id),
  } as unknown as ConstructorParameters<typeof FileController>[0]);

  /** AppController.handleFileRemove と同じ外し方 (検証キュー・tabManager・サイドバー・照合の材料から) */
  function removeFile(id: string): void {
    queue.remove(id);
    tabManager.removeTab(id);
    sidebar.removeFile(id);
    files.forgetSubmissionFiles([id]);
  }

  /** 操作の知らせの文 (追加・変更・削除など)。検証中・集約の間は、出してもステータスバーの表示にはならない */
  const notices: string[] = [];
  const folder = new FolderController({
    fileProcessor: new FileProcessor(),
    sidebar,
    statusBar,
    generateId,
    registerFolder: (rootId, readState) => files.registerFolder(rootId, readState),
    addFolderFile: (rootId, fileData, folderId) => files.addFolderFile(rootId, fileData, folderId),
    replaceFile: (id, fileData) => files.replaceFile(id, fileData),
    replaceUnlistedFile: (rootId, fileData) => files.replaceUnlistedFile(rootId, fileData),
    deleteFolderFile: (rootId, path) => files.deleteFolderFile(rootId, path),
    openZip: (bytes) => files.openZip(bytes),
    settleSubmission: (rootId) => files.settleSubmission(rootId),
    onStatusBarUpdate: (message) => {
      if (message !== undefined) notices.push(message);
      render(message);
    },
    onFileRemove: removeFile,
  });
  opened.push(folder);

  /** 待ち行列の proof を実際に検証して完了を渡す。完了後のステータスバー更新も AppController と同じ。 */
  async function drain(): Promise<void> {
    for (const [id, item] of [...waiting]) {
      waiting.delete(id);
      verification.handleComplete(id, await runProofVerification(JSON.parse(item.rawData), { mode: 'fast' }));
      render();
    }
  }

  /** 監視を 1 回回す。変わったファイルの読み込みと照合は待たない (読み込みを止めておくテスト用) */
  function scan(): Promise<void> {
    return (folder as unknown as SyncInternals).syncManager.forceSync();
  }

  /** 監視を 1 回回し、変わったファイルの読み込みと、フォルダの照合の付け直し (#703 / #1281) の終わりまで待つ。 */
  async function sync(): Promise<void> {
    await scan();
    await folder.whenSettled();
  }

  /** 監視中のフォルダの照合の付け直しが終わるまで待つ (一覧から外した後など) */
  async function settleFolder(): Promise<void> {
    await files.settleSubmission(folder.getWatchedRootFolderId()!);
  }

  function tabOf(id: string | undefined, path: string): VerifyTabState {
    const tab = id ? tabManager.getTab(id) : undefined;
    if (!tab) throw new Error(`no tab for ${path}`);
    return tab;
  }

  /** 監視中のフォルダのファイルのタブ ID (`path` はフォルダ内の FSA パス。監視の通知と同じ引き方) */
  function fileIdAt(path: string): string | undefined {
    return sidebar.getFileIdByPath(folder.getWatchedRootFolderId(), path);
  }

  /** 監視中のフォルダの行の ID */
  function folderIdAt(path: string): string | undefined {
    return sidebar.getFolderIdByPath(folder.getWatchedRootFolderId(), path);
  }

  /**
   * フォルダ内の ZIP (`zipPath` はその FSA パス) から開いたタブの ID。`path` はタブのパス (`sub.zip` の中の
   * `a_proof.json` なら `sub/a_proof.json`。#836 / #974)
   */
  function zipFileIdAt(zipPath: string, path: string): string | undefined {
    return sidebar.getFileIdByPath(folder.getZipFolderId(zipPath), path);
  }

  /** フォルダ内の ZIP から開いた行の ID (`path` は行のパス。`sub.zip` なら `sub`・`sub/src`) */
  function zipFolderIdAt(zipPath: string, path: string): string | undefined {
    return sidebar.getFolderIdByPath(folder.getZipFolderId(zipPath), path);
  }

  /** 監視中のフォルダのファイルのタブ */
  function tabAt(path: string): VerifyTabState {
    return tabOf(fileIdAt(path), path);
  }

  /** フォルダ内の ZIP から開いたタブ */
  function zipTabAt(zipPath: string, path: string): VerifyTabState {
    return tabOf(zipFileIdAt(zipPath, path), `${zipPath}: ${path}`);
  }

  /** フォルダの外からファイル (ZIP など) を入れる (ドロップ・ファイル選択と同じ FileController.processFile) */
  function importFile(file: File): Promise<void> {
    return files.processFile(file);
  }

  return {
    folder,
    sidebar,
    tabManager,
    /** 検証の進み・キャンセル・再検証の待ちを、検証キューの代わりに渡す (#1090) */
    verification,
    waiting,
    enqueued,
    reads,
    notices,
    drain,
    scan,
    sync,
    removeFile,
    settleFolder,
    fileIdAt,
    folderIdAt,
    zipFileIdAt,
    zipFolderIdAt,
    tabAt,
    zipTabAt,
    importFile,
  };
}
