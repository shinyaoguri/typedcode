/**
 * TabChangeHandler - タブ変更時の処理
 */

import type { AppContext } from '../core/AppContext.js';
import { showLanguageDescriptionInTerminal } from './TerminalHandler.js';
import { updateProofStatus } from './AppHelpers.js';
import { ExamPackageStore } from '../services/ExamPackageStore.js';
import { examProblemIdOf } from './examBinding.js';
import { ClassProblemStore } from '../services/ClassProblemStore.js';
import { syncLanguageSelector, type LanguagePolicyTab } from './examLanguageGuard.js';
import { tabFullFilename } from '../ui/tabs/TabUIController.js';

interface TabInfo extends LanguagePolicyTab {
  filename: string;
  language: string;
}

/**
 * ブラウザのタイトル。タブに見える名前 (`tabFullFilename` = 状態契約の `data-filename`) に揃える (#831)。
 * `tab.filename` は拡張子なし (`Untitled-1`) でも拡張子込み (`p1.c`) でもあるので直には使わない。
 */
export function documentTitleFor(tab: Pick<TabInfo, 'filename' | 'language'>): string {
  return `${tabFullFilename(tab)} - TypedCode`;
}

/**
 * タブ変更時のハンドラ
 */
export function handleTabChange(ctx: AppContext, tab: TabInfo): void {
  ctx.tabUIController?.updateUI();
  updateProofStatus(ctx);
  document.title = documentTitleFor(tab);

  // 値と選択肢 (試験の許可言語。#727) をタブに合わせる
  syncLanguageSelector(ctx, tab);

  showLanguageDescriptionInTerminal(ctx, tab.language);
  ctx.runtime.updateIndicator(tab.language);
  ctx.runArgsButton?.refresh();
  ctx.programSourcesButton?.refresh();
  // 授業の教材と生成物 (ADR-0715) はアクティブなタブの問題のものを見せる
  ctx.classRunFiles?.refresh();

  if (ctx.logViewer && ctx.tabManager) {
    const activeTab = ctx.tabManager.getActiveTab();
    if (activeTab) {
      ctx.logViewer.setTypingProof(activeTab.typingProof);
    }
  }

  // 問題表示モード (ADR-0012/0014): 1問1タブなので、アクティブタブの問題文を ProblemPanel に
  // 出し分ける。exam は problemId → ExamPackageStore、class は filename → ClassProblemStore で引く
  // (class は examContext を持たないため filename で照合する)。
  if (ctx.capabilities.problemPanel && ctx.tabManager) {
    const activeTab = ctx.tabManager.getActiveTab();
    if (ctx.examMode) {
      const problemId = examProblemIdOf(activeTab?.typingProof);
      const pkg = problemId ? ExamPackageStore.get(problemId) : null;
      if (pkg) ctx.problemPanel.setProblem(pkg.plaintext, pkg.examples);
    } else {
      const problem = activeTab?.filename ? ClassProblemStore.get(activeTab.filename) : null;
      if (problem) ctx.problemPanel.setProblem(problem.statement, problem.examples);
    }
  }
}
