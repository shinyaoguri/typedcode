/**
 * 作問画面の「解答例の確認」と「指摘」の配線 (#1444)。記録 (`verification/workspaceChecks.ts`)・進行 (`verificationRun.ts`) と、
 * それを出す部品 (エクスプローラーの行・確認のビュー・下のパネルの「テスト結果」「指摘」・ステータスバー) をつなぐ。
 * `AuthorPage` は、フォルダの切り替えと、実行・サイドバー・下のパネルの口だけを渡す。
 *
 * 状態契約 (ステータスバー): `#author-sb-checks` に `data-matches` / `data-failures` / `data-unchecked` / `data-stale` /
 * `data-blocked` (押すと確認のビューを出す)、`#author-sb-findings` に `data-count` (押すと「指摘」を出す)
 */

import type { NonInteractiveRunner } from '@typedcode/code-runtime/non-interactive';
import { t } from '../i18n/index.js';
import type { Finding } from '../verification/problemFindings.js';
import { IDLE_PROGRESS, type RunProgress, VerificationRun } from '../verification/verificationRun.js';
import { WorkspaceChecks } from '../verification/workspaceChecks.js';
import type { AuthorWorkspace } from '../workspace/authorWorkspace.js';
import { type CheckSelection, ChecksView } from './ChecksView.js';
import { checkedAtLabel, summaryLabel } from './checkLabels.js';
import type { ExplorerView } from './ExplorerView.js';
import { IssuesPanel } from './IssuesPanel.js';
import { VerificationPanel } from './VerificationPanel.js';

export interface CheckCenterHost {
  readonly explorer: Pick<ExplorerView, 'setChecks'>;
  /** ステータスバーの項目 */
  readonly checksStatus: HTMLButtonElement;
  readonly findingsStatus: HTMLButtonElement;
  /** 下のパネルにテスト結果 / 指摘を出す */
  revealPanel(view: 'verify' | 'issues'): void;
  /** サイドバーに確認のビューを出す */
  revealChecks(): void;
  setFindingCount(count: number): void;
  /** 指摘か、試験ごとの理由 (`examFindings`) が変わった */
  onFindingsChange(): void;
  openFile(path: string): void;
  terminalRunning(): boolean;
  setRunEnabled(enabled: boolean): void;
}

export class CheckCenter {
  readonly view: ChecksView;
  readonly panel: VerificationPanel;
  readonly issues: IssuesPanel;
  readonly run: VerificationRun;
  private workspace: AuthorWorkspace | null = null;
  private checks: WorkspaceChecks | null = null;
  private progress: RunProgress = IDLE_PROGRESS;
  private selection: CheckSelection | null = null;

  constructor(private readonly host: CheckCenterHost) {
    this.panel = new VerificationPanel({
      onStart: () => void this.run.start(),
      onAbort: () => this.run.abort(),
      onSelectCell: (problemPath, solutionIndex, caseIndex) => {
        this.selection = { problemPath, cell: { solutionIndex, caseIndex } };
        this.renderView();
      },
    });
    this.view = new ChecksView({
      onCheckAll: () => void this.run.verifyAll(),
      onStop: () => this.run.abort(),
      onCheckProblem: (path) => void this.run.verify(path),
      onSelect: (selection) => {
        this.selection = selection;
        this.host.revealPanel('verify');
        this.run.show(selection.problemPath, selection.cell);
        this.renderView();
      },
    });
    this.issues = new IssuesPanel((path) => host.openFile(path));
    this.run = new VerificationRun({
      panel: this.panel,
      workspace: () => this.workspace,
      checks: () => this.checks,
      revealPanel: () => host.revealPanel('verify'),
      terminalRunning: () => host.terminalRunning(),
      setRunEnabled: (enabled) => host.setRunEnabled(enabled),
      onProgress: (progress) => {
        this.progress = progress;
        this.renderView();
      },
    });
    host.checksStatus.addEventListener('click', () => host.revealChecks());
    host.findingsStatus.addEventListener('click', () => host.revealPanel('issues'));
    this.render();
  }

  setRunner(runner: NonInteractiveRunner | null): void {
    this.run.setRunner(runner);
  }

  /** 教材フォルダを開いた: 前のフォルダの記録を捨て、走っている検証を止める */
  setWorkspace(workspace: AuthorWorkspace): void {
    this.checks?.dispose();
    this.workspace = workspace;
    this.selection = null;
    const checks = new WorkspaceChecks(workspace);
    this.checks = checks;
    checks.onChange(() => {
      this.render();
      this.run.syncPanel();
      this.host.onFindingsChange();
    });
    this.run.reset();
    void checks.sync();
    this.render();
  }

  /** 試験定義 1 つの、採用した問題を配布できない理由 */
  examFindings(examPath: string): readonly Finding[] {
    return this.checks?.examFindings(examPath) ?? [];
  }

  /** 利用者がフォルダを読み直した */
  async reload(): Promise<void> {
    await this.checks?.reload();
  }

  private render(): void {
    const checks = this.checks?.checks ?? [];
    const findings = this.checks?.findings ?? [];
    this.host.explorer.setChecks(checks);
    this.issues.render(findings, (path) => this.workspace?.listedPath(path) !== undefined);
    this.host.setFindingCount(findings.length);
    this.renderFindingsStatus(findings.length);
    this.renderView();
  }

  private renderView(): void {
    const summary = this.checks?.summary ?? {
      matches: 0,
      failures: 0,
      unchecked: 0,
      stale: 0,
      blocked: 0,
      lastCheckedAt: null,
    };
    this.view.render({
      checks: this.checks?.checks ?? [],
      summary,
      progress: this.progress,
      selection: this.selection,
    });

    const button = this.host.checksStatus;
    for (const key of ['matches', 'failures', 'unchecked', 'stale', 'blocked'] as const) {
      button.dataset[key] = String(summary[key]);
    }
    const label = summaryLabel(summary);
    button.hidden = label === '';
    button.querySelector('[data-label]')!.textContent = label;
    button.title = [
      `${t('author.checks.heading')}: ${label}`,
      ...(summary.lastCheckedAt ? [checkedAtLabel(summary.lastCheckedAt)] : []),
    ].join('\n');
  }

  private renderFindingsStatus(count: number): void {
    const button = this.host.findingsStatus;
    button.dataset.count = String(count);
    button.hidden = this.workspace === null;
    const label = t('author.findings.count', { n: count });
    button.querySelector('[data-label]')!.textContent = label;
    button.title = label;
  }
}
