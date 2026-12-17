/**
 * 授業・課題の問題 (`.tcclass`) を、配布物の作業スペース (#646 / ADR-0062) で開く。
 *
 * - `moveToClassWorkspace`: いまの作業を保存してから、配布物の作業スペースへ移る
 * - `openClassProblems`: 作業スペースの中で問題のタブを開く (改訂版なら問題文だけ差し替える)
 */

import { computeHash, type ClassPackage, type HumanAttestationEventData } from '@typedcode/shared';
import type { AppContext } from '../core/AppContext.js';
import type { EntryPrefix } from '../core/entryPrefix.js';
import { classWorkspacePath, type ClassWorkspace } from '../core/workspace.js';
import { t } from '../i18n/index.js';
import { ClassProblemStore, type StoredClassProblem } from '../services/ClassProblemStore.js';
import { PendingClassPackageStore } from '../services/PendingClassPackageStore.js';
import { problemTabFile } from './problemFiles.js';

export interface MoveToWorkspaceDeps {
  navigate: (path: string) => void;
  /** いまのページの接頭辞。移る先でも引き継ぐ (#1049) */
  entryPrefix: EntryPrefix;
  notify: (message: string, notice?: string) => void;
}

/**
 * 配布物の作業スペースへ移る。表示言語の切替と同じく、作業を保存してから離脱の確認なしで離れる (#445)。
 *
 * 移動先へ配布物を書けない・いまの作業を保存できない・記録の計算の待ちを利用者がやめたときは、移らずに
 * いまのページに残る (移った後で失われる作業を作らない)。移ったら true。
 */
export async function moveToClassWorkspace(
  ctx: Pick<AppContext, 'tabManager' | 'processingDialog' | 'skipUnloadConfirm'>,
  pkg: ClassPackage,
  workspace: ClassWorkspace,
  deps: MoveToWorkspaceDeps
): Promise<boolean> {
  const fail = (): false => {
    PendingClassPackageStore.clear(workspace.namespace);
    deps.notify(t('notifications.workspaceMoveFailed'), 'workspace-move-failed');
    return false;
  };

  // 移動先には作業スペースの方針を持つ配布物を渡す (方針の無い旧ファイルは、ここで読み込んだ場所の方針になる)
  if (!PendingClassPackageStore.put(workspace.namespace, { ...pkg, policy: workspace.policy })) return fail();

  const tabManager = ctx.tabManager;
  if (tabManager) {
    // 計算中の打鍵が残ったまま離れると、戻ったときに証明に載っていない編集として外される (#413) ので待つ。
    // 待ちの件数は 100ms ごとに読むので、events を走査しない getRecordingStatus で読む (#1088)
    const recorded = await ctx.processingDialog.waitForComplete(() => ({
      pendingCount: tabManager
        .getAllTabs()
        .reduce((sum, tab) => sum + tab.typingProof.getRecordingStatus().pendingCount, 0),
    }));
    if (!recorded) {
      PendingClassPackageStore.clear(workspace.namespace);
      return false;
    }
    // 戻ったときは sessionStorage の控えと IndexedDB の記録の両方から復元するので、どちらの保存も要る
    const saved = await tabManager.flushToIndexedDB();
    if (!saved.idbOk || !saved.sessionStorageOk) return fail();
  }

  ctx.skipUnloadConfirm = true;
  deps.navigate(classWorkspacePath(workspace, deps.entryPrefix));
  return true;
}

/**
 * バンドル各問を 1 タブで開き、問題文を問題パネルに出す (封印・root 束縛なし。ADR-0014)。
 *
 * 読み込む前からあるファイル名のタブは作り直さず、問題文だけを差し替える (改訂版の読み込み。#646)。無い問題だけ
 * タブを足す。作ったタブのうち先頭の #0 を残りで共有し、Turnstile を問題の数だけ走らせない。
 * starter は templateInjection で「与えられた雛形」として記録し、`templateName='tcclass/<classId>/<problemId>'` が
 * self-asserted な problemId を proof に残す (tier ①)。
 */
export async function openClassProblems(
  ctx: Pick<AppContext, 'tabManager' | 'problemPanel'>,
  pkg: ClassPackage
): Promise<void> {
  const tabManager = ctx.tabManager;
  if (!tabManager) return;
  const alreadyOpen = new Set(tabManager.getAllTabs().map((tab) => tab.filename));
  const loaded = new Map<string, StoredClassProblem>();
  let sharedAttestation: HumanAttestationEventData | null = null;

  for (const problem of pkg.bundle.problems) {
    const { language, filename } = problemTabFile(problem, pkg.allowed.languages);
    const stored: StoredClassProblem = {
      problemId: problem.problemId,
      statement: problem.statement,
      ...(problem.examples ? { examples: problem.examples } : {}),
    };
    loaded.set(filename, stored);
    ClassProblemStore.save(filename, stored);
    if (alreadyOpen.has(filename)) continue;

    const starterContent = problem.starter?.content ?? '';
    const tab = await tabManager.createTab(
      filename,
      language,
      starterContent,
      sharedAttestation ? { sharedAttestation } : {}
    );
    if (!tab) continue;
    sharedAttestation ??= tab.typingProof.getHumanAttestation();

    // starter は「タイプされていない雛形」なので注入イベントで明示する (純タイピング判定を汚さない)
    if (starterContent.length > 0) {
      const contentHash = await computeHash(starterContent);
      await tab.typingProof.recordTemplateInjection({
        templateName: `tcclass/${pkg.classId}/${problem.problemId}`,
        templateHash: contentHash,
        filename,
        content: starterContent,
        contentHash,
        contentLength: starterContent.length,
        totalFilesInTemplate: 1,
        injectionSource: 'file_import',
      });
    }
  }

  // 書いていた問題のタブはそのまま前に残し、問題でないタブが前なら先頭の問題へ移る
  const problemOf = (filename: string | undefined): StoredClassProblem | null =>
    filename === undefined ? null : (loaded.get(filename) ?? ClassProblemStore.get(filename));
  if (!problemOf(tabManager.getActiveTab()?.filename)) {
    const [firstFilename] = loaded.keys();
    const first = tabManager.getAllTabs().find((tab) => tab.filename === firstFilename);
    if (first) await tabManager.switchTab(first.id);
  }
  const shown = problemOf(tabManager.getActiveTab()?.filename);
  ctx.problemPanel.setProblem(shown?.statement ?? '', shown?.examples);
  if (!ctx.problemPanel.isVisible) ctx.problemPanel.show();
}
