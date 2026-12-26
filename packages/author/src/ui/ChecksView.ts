/**
 * 作問画面の「解答例の確認」のビュー (#1444)。左のサイドバーに、エクスプローラーと入れ替わりに出る。DOM の描画だけで、状態は
 * `verification/workspaceChecks.ts` と `verificationRun.ts` が持つ。
 *
 * - 見出しに「すべて確かめる」「止める」、その下に進みとまとめ (件数と最後に確かめた時刻)
 * - 問題 → 解答例 → ケースの木 (`@typedcode/app-ui/file-tree`。キー操作もその部品の作法)。合わないものを含む枝だけを
 *   始めから開いておく。ケースを選ぶと、下のパネルの「テスト結果」に違いが出る
 * - 状態契約: `#author-checks` に `data-run-state` (`idle` / `running` / `done` / `aborted` / `blocked`)・`data-run-done`・
 *   `data-run-total`・`blocked` のときだけ `data-run-reason`。操作は `data-action` = `check-all` / `check-stop`。まとめは
 *   `[data-check-summary]` に `data-matches` / `data-failures` / `data-unchecked` / `data-stale` / `data-blocked`。木の行は
 *   `data-check-item` (`problem` / `solution` / `case`)・`data-problem-path`・`data-solution-index`・`data-case-index`、
 *   問題の行に `data-check-state`、解答例とケースの行に `data-verdict`、結果が古ければ `data-stale="true"`
 */

import { FileTree, type FileTreeNode } from '@typedcode/app-ui/file-tree';
import { t } from '../i18n/index.js';
import type { RunProgress } from '../verification/verificationRun.js';
import type { CellStatus, TableCell, VerificationTable } from '../verification/verificationTable.js';
import { type CheckSummary, isFailure, type ProblemCheck } from '../verification/workspaceChecks.js';
import { CELL_ICONS, CHECK_ICONS, checkedAtLabel, checkLabel, summaryLabel, tableLabel } from './checkLabels.js';
import { el, iconButton } from './dom.js';
import { describeVerificationBlock } from './messages.js';
import { verdictLabel } from './VerificationPanel.js';

/** 木で選んでいるもの。問題 (結果の表が無いとき) かケース */
export interface CheckSelection {
  readonly problemPath: string;
  readonly cell?: { readonly solutionIndex: number; readonly caseIndex: number };
}

export interface ChecksViewHandlers {
  onCheckAll(): void;
  onStop(): void;
  onCheckProblem(problemPath: string): void;
  onSelect(selection: CheckSelection): void;
}

export interface ChecksViewState {
  readonly checks: readonly ProblemCheck[];
  readonly summary: CheckSummary;
  readonly progress: RunProgress;
  readonly selection: CheckSelection | null;
}

const CHECK_ACTION = 'check-problem';

/** 解答例 1 つのセルをまとめた状態。合わないものが 1 つでもあれば、最初の合わないセルの状態 */
function solutionStatus(cells: readonly TableCell[]): CellStatus {
  const first = (matches: (status: CellStatus) => boolean): CellStatus | undefined =>
    cells.find(({ status }) => matches(status))?.status;
  const failure = first(isFailure);
  if (failure) return cells.filter(({ status }) => isFailure(status)).length > 1 ? 'mismatch' : failure;
  return (
    first((status) => status === 'running') ??
    first((status) => status === 'pending') ??
    first((status) => status === 'unsupported') ??
    'match'
  );
}

export class ChecksView {
  readonly element: HTMLElement;
  private readonly allButton: HTMLButtonElement;
  private readonly stopButton: HTMLButtonElement;
  private readonly progress: HTMLElement;
  private readonly summary: HTMLElement;
  private readonly empty: HTMLElement;
  private readonly tree: FileTree;
  /** 木の行の id → 選んだときに出すもの */
  private selections = new Map<string, CheckSelection>();

  constructor(handlers: ChecksViewHandlers) {
    const root = el('aside', 'author-explorer author-checks');
    root.id = 'author-checks';
    root.setAttribute('aria-label', t('author.checks.heading'));
    root.hidden = true;

    const head = el('div', 'author-explorer-head');
    const tools = el('span', 'author-explorer-tools');
    this.allButton = iconButton('check-all', t('author.checks.checkAll'), 'codicon codicon-play');
    this.stopButton = iconButton('check-stop', t('author.checks.stop'), 'codicon codicon-debug-stop');
    this.allButton.addEventListener('click', () => handlers.onCheckAll());
    this.stopButton.addEventListener('click', () => handlers.onStop());
    tools.append(this.allButton, this.stopButton);
    head.append(el('span', 'author-explorer-title', t('author.checks.heading')), tools);

    this.progress = el('p', 'author-checks-progress');
    this.progress.setAttribute('role', 'status');
    this.summary = el('p', 'author-checks-summary');
    this.summary.dataset.checkSummary = '';
    this.empty = el('p', 'author-explorer-empty', t('author.explorer.noProblems'));

    const body = el('div', 'author-explorer-body');
    const tree = el('div');
    body.append(this.empty, tree);
    root.append(head, this.progress, this.summary, body);
    this.element = root;
    this.tree = new FileTree({
      container: tree,
      label: t('author.checks.heading'),
      onSelect: (id) => {
        const selection = this.selections.get(id);
        if (selection) handlers.onSelect(selection);
      },
      onAction: (id) => {
        const selection = this.selections.get(id);
        if (selection) handlers.onCheckProblem(selection.problemPath);
      },
    });
  }

  render(state: ChecksViewState): void {
    this.renderProgress(state.progress, state.checks.length);
    this.renderSummary(state.summary);
    this.empty.hidden = state.checks.length > 0;
    this.selections = new Map();
    this.tree.render(state.checks.map((check) => this.problemNode(check, state)));
  }

  private renderProgress({ state, done, total, reason }: RunProgress, problems: number): void {
    const { dataset } = this.element;
    dataset.runState = state;
    dataset.runDone = String(done);
    dataset.runTotal = String(total);
    if (reason) dataset.runReason = reason;
    else delete dataset.runReason;
    this.allButton.disabled = state === 'running' || problems === 0;
    this.stopButton.disabled = state !== 'running';
    const text =
      state === 'running'
        ? t('author.checks.progress.running', { done, total })
        : state === 'aborted'
          ? t('author.checks.progress.aborted', { done, total })
          : reason
            ? describeVerificationBlock({ kind: reason })
            : '';
    // 同じ文を入れ直して、読み上げを繰り返さない
    if (this.progress.textContent !== text) this.progress.textContent = text;
    this.progress.hidden = text === '';
    this.progress.classList.toggle('author-notice-error', reason !== null);
  }

  private renderSummary(summary: CheckSummary): void {
    const { dataset } = this.summary;
    dataset.matches = String(summary.matches);
    dataset.failures = String(summary.failures);
    dataset.unchecked = String(summary.unchecked);
    dataset.stale = String(summary.stale);
    dataset.blocked = String(summary.blocked);
    const lines = [summaryLabel(summary)];
    if (summary.lastCheckedAt) lines.push(checkedAtLabel(summary.lastCheckedAt));
    this.summary.replaceChildren(...lines.filter(Boolean).map((line) => el('span', undefined, line)));
    this.summary.hidden = this.summary.childElementCount === 0;
  }

  private problemNode(check: ProblemCheck, { progress, selection }: ChecksViewState): FileTreeNode {
    const { path, table, state } = check;
    const id = `problem:${path}`;
    this.selections.set(id, { problemPath: path });
    // 古い結果は、何が古いのかまで出す
    const label = checkLabel(check);
    const failing = (table?.cells ?? []).flat().some(({ status }) => isFailure(status));
    return {
      id,
      label: check.name,
      description: state === 'stale' && table ? `${label}${t('author.checks.separator')}${tableLabel(table)}` : label,
      icon: { className: `${CHECK_ICONS[state]} author-check-${state}` },
      title: path,
      selected: selection?.problemPath === path && table === null,
      dataset: {
        checkItem: 'problem',
        problemPath: path,
        checkState: state,
        ...(check.stale ? { stale: 'true' } : {}),
      },
      ...(progress.state === 'running'
        ? {}
        : {
            actions: [
              {
                id: CHECK_ACTION,
                label: t('author.checks.checkProblem', { name: check.name }),
                icon: 'codicon codicon-play',
              },
            ],
          }),
      ...(table ? { children: this.solutionNodes(check, table, selection), startsCollapsed: !failing } : {}),
    };
  }

  private solutionNodes(
    check: ProblemCheck,
    table: VerificationTable,
    selection: CheckSelection | null
  ): FileTreeNode[] {
    const stale: Record<string, string> = check.stale ? { stale: 'true' } : {};
    return table.solutions.map((solution, solutionIndex) => {
      const cells = table.cells[solutionIndex] ?? [];
      const status = solutionStatus(cells);
      const failures = cells.filter((cell) => isFailure(cell.status)).length;
      const base = { problemPath: check.path, solutionIndex: String(solutionIndex) };
      return {
        id: `solution:${solutionIndex}:${check.path}`,
        label: solution.filename,
        description:
          failures > 0
            ? t('author.checks.mismatchCount', { n: failures })
            : status === 'match'
              ? t('author.checks.matchCount', { n: cells.length })
              : verdictLabel(status),
        icon: { className: `${CELL_ICONS[status]} author-check-${status}` },
        title: solution.name,
        dataset: { checkItem: 'solution', ...base, verdict: status, ...stale },
        startsCollapsed: failures === 0,
        children: cells.map((cell) => {
          const id = `case:${solutionIndex}:${cell.caseIndex}:${check.path}`;
          const target = { solutionIndex, caseIndex: cell.caseIndex };
          this.selections.set(id, { problemPath: check.path, cell: target });
          return {
            id,
            label: table.cases[cell.caseIndex]?.name ?? '',
            description: verdictLabel(cell.status),
            icon: { className: `${CELL_ICONS[cell.status]} author-check-${cell.status}` },
            selected:
              selection?.problemPath === check.path &&
              selection.cell?.solutionIndex === solutionIndex &&
              selection.cell.caseIndex === cell.caseIndex,
            dataset: {
              checkItem: 'case',
              ...base,
              caseIndex: String(cell.caseIndex),
              verdict: cell.status,
              ...stale,
            },
          };
        }),
      };
    });
  }
}
