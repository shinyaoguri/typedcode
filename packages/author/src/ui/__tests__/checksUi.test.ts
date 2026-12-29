// @vitest-environment happy-dom
/**
 * 解答例の確認と指摘 (#1444) の画面の部品: 状態契約 (E2E が読む data-*)、読み上げの名前、キー操作、教材の文字列を HTML に
 * しないこと。記録の規則は workspaceChecks.test.ts、進行は verificationRun.test.ts が見る。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../../i18n/index.js';
import type { Finding } from '../../verification/problemFindings.js';
import { IDLE_PROGRESS, type RunProgress } from '../../verification/verificationRun.js';
import type { CellStatus, VerificationTable } from '../../verification/verificationTable.js';
import type { CheckSummary, ProblemCheck } from '../../verification/workspaceChecks.js';
import type { WorkspaceIndex } from '../../workspace/authorWorkspace.js';
import { BottomPanel, type BottomView } from '../BottomPanel.js';
import { type CheckSelection, ChecksView } from '../ChecksView.js';
import { checkLabel, explorerLabel, findingText, summaryLabel } from '../checkLabels.js';
import { type ExplorerHandlers, ExplorerView } from '../ExplorerView.js';
import { IssuesPanel } from '../IssuesPanel.js';
import { SideBar } from '../SideBar.js';

const PROBLEM = 'max.problem.yaml';
const NO_SUMMARY: CheckSummary = {
  matches: 0,
  failures: 0,
  unchecked: 0,
  stale: 0,
  blocked: 0,
  lastCheckedAt: null,
};

function table(rows: CellStatus[][]): VerificationTable {
  return {
    problemPath: PROBLEM,
    state: 'done',
    solutions: rows.map((_, index) => ({ name: `s${index}.c`, filename: `s${index}.c` })),
    cases: (rows[0] ?? []).map((_, index) => ({ name: `case ${index}`, match: 'trim' })),
    cells: rows.map((row, solutionIndex) =>
      row.map((status, caseIndex) => ({ solutionIndex, caseIndex, status, result: null }))
    ),
  } as unknown as VerificationTable;
}

function check(over: Partial<ProblemCheck> = {}): ProblemCheck {
  return {
    path: PROBLEM,
    name: '最大値',
    state: 'unchecked',
    reason: null,
    table: null,
    stale: false,
    findings: [],
    ...over,
  };
}

const gap = (kind: 'no-solutions' | 'no-cases'): Finding => ({ problem: PROBLEM, source: PROBLEM, issue: { kind } });
const missing = (path: string): Finding => ({
  problem: PROBLEM,
  source: PROBLEM,
  issue: { kind: 'missing-file', problem: PROBLEM, path },
});

const q = <T extends HTMLElement = HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const press = (target: HTMLElement, key: string): void => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
};

beforeEach(() => document.body.replaceChildren());

describe('check labels', () => {
  it('names the count of cases that do not match, including runtime errors and timeouts', () => {
    const label = checkLabel(
      check({ state: 'mismatch', table: table([['match', 'mismatch', 'runtime-error', 'timeout']]) })
    );
    expect(label).toBe(t('author.checks.mismatchCount', { n: 3 }));
  });

  it('says both when a problem has neither solutions nor cases', () => {
    const label = checkLabel(
      check({ state: 'blocked', reason: { kind: 'no-solutions' }, findings: [gap('no-solutions'), gap('no-cases')] })
    );
    expect(label).toBe(t('author.checks.blocked.noSolutionsOrCases'));
  });

  it('the tree says nothing about a complete problem that has not been checked', () => {
    expect(explorerLabel(check())).toBe('');
  });

  it('the tree prefers a missing file to a match, because such a problem cannot be distributed', () => {
    const label = explorerLabel(check({ state: 'match', table: table([['match']]), findings: [missing('gone.md')] }));
    expect(label).toBe(t('author.checks.blocked.missingFile'));
  });

  it('the summary leaves out the counts that are zero', () => {
    expect(summaryLabel({ ...NO_SUMMARY, matches: 2, stale: 1 })).toBe(
      [t('author.checks.summary.matches', { n: 2 }), t('author.checks.summary.stale', { n: 1 })].join(
        t('author.checks.separator')
      )
    );
  });
});

describe('ExplorerView check states', () => {
  const index = {
    problems: [
      {
        path: PROBLEM,
        status: 'ok',
        definition: { id: 'max', title: '最大値', statement: 'max.md', hints: [], solutions: [], materials: [] },
        parts: [],
      },
      { path: 'broken.problem.yaml', status: 'invalid', issues: [] },
    ],
    exams: [],
    examDefinitions: [],
    sebFiles: [],
    files: [PROBLEM, 'broken.problem.yaml'],
    folders: [],
  } as unknown as WorkspaceIndex;

  function mount(): ExplorerView {
    const view = new ExplorerView(new Proxy({} as ExplorerHandlers, { get: () => () => undefined }));
    document.body.append(view.element);
    view.render(index, '教材', null);
    return view;
  }
  const row = (path: string) => q(`[data-explorer-path="${path}"]`);

  it('puts the state, the gaps and the short label on the row, so the label is part of its name', () => {
    const view = mount();
    view.setChecks([check({ state: 'blocked', reason: { kind: 'no-cases' }, findings: [gap('no-cases')] })]);
    expect([row(PROBLEM).dataset.checkState, row(PROBLEM).dataset.gaps, row(PROBLEM).textContent]).toEqual([
      'blocked',
      'no-cases',
      expect.stringMatching(new RegExp(`最大値\\s+${t('author.checks.blocked.noCases')}`)),
    ]);
  });

  it('keeps the states when the tree is drawn again', () => {
    const view = mount();
    view.setChecks([check({ state: 'match', table: table([['match']]) })]);
    view.render(index, '教材', PROBLEM);
    expect(row(PROBLEM).dataset.checkState).toBe('match');
  });

  it('updating the states keeps the focused row', () => {
    const view = mount();
    row(PROBLEM).focus();
    view.setChecks([check({ state: 'match', table: table([['match']]) })]);
    expect(document.activeElement).toBe(row(PROBLEM));
  });

  it('marks an unreadable definition too', () => {
    const view = mount();
    view.setChecks([
      check({ path: 'broken.problem.yaml', state: 'blocked', reason: { kind: 'problem-invalid', path: PROBLEM } }),
    ]);
    expect(row('broken.problem.yaml').dataset.checkState).toBe('blocked');
  });
});

describe('ChecksView', () => {
  function mount() {
    const handlers = { onCheckAll: vi.fn(), onStop: vi.fn(), onCheckProblem: vi.fn(), onSelect: vi.fn() };
    const view = new ChecksView(handlers);
    document.body.append(view.element);
    view.element.hidden = false;
    const render = (
      checks: ProblemCheck[],
      progress: RunProgress = IDLE_PROGRESS,
      selection: CheckSelection | null = null,
      summary = NO_SUMMARY
    ) => view.render({ checks, summary, progress, selection });
    return { view, handlers, render };
  }
  const items = () =>
    [...document.querySelectorAll<HTMLElement>('[data-check-item]')].map(
      ({ dataset }) => `${dataset.checkItem} ${dataset.checkState ?? dataset.verdict}`
    );
  const FAILING = check({
    state: 'mismatch',
    table: table([
      ['match', 'match'],
      ['match', 'timeout'],
    ]),
  });

  it('opens only the branches that contain a case that does not match', () => {
    const { render } = mount();
    render([check({ path: 'ok.problem.yaml', state: 'match', table: table([['match']]) }), FAILING]);
    expect(items()).toEqual([
      'problem match',
      'problem mismatch',
      'solution match',
      'solution timeout',
      'case match',
      'case timeout',
    ]);
  });

  it('choosing a case reports the problem, the solution and the case', () => {
    const { handlers, render } = mount();
    render([FAILING]);
    q('[data-check-item="case"][data-verdict="timeout"]').click();
    expect(handlers.onSelect).toHaveBeenCalledWith({
      problemPath: PROBLEM,
      cell: { solutionIndex: 1, caseIndex: 1 },
    });
  });

  it('choosing a problem that has no result reports the problem', () => {
    const { handlers, render } = mount();
    render([check()]);
    q('[data-check-item="problem"]').click();
    expect(handlers.onSelect).toHaveBeenCalledWith({ problemPath: PROBLEM });
  });

  it('the button on a problem checks only that problem', () => {
    const { handlers, render } = mount();
    render([check()]);
    q('[data-check-item="problem"] [data-action="check-problem"]').click();
    expect([handlers.onCheckProblem.mock.calls, handlers.onSelect.mock.calls]).toEqual([[[PROBLEM]], []]);
  });

  it('marks every row of a stale result and says so in words', () => {
    const { render } = mount();
    render([{ ...FAILING, state: 'stale', stale: true }]);
    const rows = [...document.querySelectorAll<HTMLElement>('[data-check-item]')];
    expect([
      rows.every(({ dataset }) => dataset.stale === 'true'),
      rows[0]!.textContent!.includes(t('author.checks.states.stale')),
    ]).toEqual([true, true]);
  });

  it('shows the progress and lets the run be stopped but not started again while running', () => {
    const { view, render } = mount();
    render([FAILING], { state: 'running', done: 1, total: 3, reason: null });
    const disabled = (action: string) => q<HTMLButtonElement>(`[data-action="${action}"]`).disabled;
    expect([
      view.element.dataset.runState,
      view.element.dataset.runDone,
      view.element.dataset.runTotal,
      disabled('check-all'),
      disabled('check-stop'),
    ]).toEqual(['running', '1', '3', true, false]);
  });

  it('says why a run could not start', () => {
    const { view, render } = mount();
    render([FAILING], { state: 'blocked', done: 0, total: 1, reason: 'terminal-busy' });
    expect([view.element.dataset.runReason, q('[role="status"]').textContent]).toEqual([
      'terminal-busy',
      t('author.verify.reasons.terminalBusy'),
    ]);
  });

  it('puts the counts on the summary', () => {
    const { render } = mount();
    render([FAILING], IDLE_PROGRESS, null, { ...NO_SUMMARY, matches: 3, failures: 1, lastCheckedAt: new Date() });
    const { matches, failures } = q('[data-check-summary]').dataset;
    expect([matches, failures, q('[data-check-summary]').childElementCount]).toEqual(['3', '1', 2]);
  });
});

describe('IssuesPanel', () => {
  function mount(findings: Finding[], exists: (path: string) => boolean = () => true) {
    const onOpen = vi.fn();
    const panel = new IssuesPanel(onOpen);
    document.body.append(panel.element);
    panel.render(findings, exists);
    return { panel, onOpen };
  }

  it('choosing an issue opens the file it is about', () => {
    const { onOpen } = mount([
      { ...missing('x'), issue: { kind: 'unreadable-file', problem: PROBLEM, path: 'a.md', message: '' } },
    ]);
    q('[data-finding]').click();
    expect(onOpen).toHaveBeenCalledWith('a.md');
  });

  it('opens the definition when the file it is about does not exist', () => {
    const { onOpen } = mount([missing('gone.md')], (path) => path === PROBLEM);
    q('[data-finding]').click();
    expect(onOpen).toHaveBeenCalledWith(PROBLEM);
  });

  it('separates errors that stop distribution from warnings', () => {
    mount([missing('gone.md'), gap('no-cases')]);
    expect(
      [...document.querySelectorAll<HTMLElement>('[data-finding]')].map(({ dataset }) => dataset.severity)
    ).toEqual(['error', 'warning']);
  });

  it('shows names from the materials as text, not HTML', () => {
    const { panel } = mount([missing('<img src=x>.md')]);
    expect([panel.element.querySelector('img'), panel.element.textContent!.includes('<img src=x>.md')]).toEqual([
      null,
      true,
    ]);
  });

  it('keeps the items while the list is the same, so the focused one is not lost', () => {
    const { panel } = mount([gap('no-cases')]);
    const item = q('[data-finding]');
    panel.render([gap('no-cases')], () => true);
    expect(q('[data-finding]')).toBe(item);
  });

  it('names the problem of an issue that has no file of its own', () => {
    expect(findingText(gap('no-cases'))).toContain(PROBLEM);
  });
});

describe('BottomPanel', () => {
  function mount() {
    const panel = (id: string): HTMLElement => Object.assign(document.createElement('div'), { id });
    const shown: (BottomView | null)[] = [];
    const bottom = new BottomPanel({ issues: panel('i'), terminal: panel('t'), verify: panel('v') }, (view) =>
      shown.push(view)
    );
    document.body.append(bottom.element);
    return { bottom, shown };
  }
  const visible = () => ['i', 't', 'v'].filter((id) => !q(`#${id}`).hidden);

  it('toggle opens the issues the first time, and the view that was last shown after that', () => {
    const { bottom } = mount();
    bottom.toggle();
    expect([bottom.view, visible()]).toEqual(['issues', ['i']]);
    bottom.show('verify');
    bottom.toggle();
    expect(bottom.view).toBeNull();
    bottom.toggle();
    expect([bottom.view, visible()]).toEqual(['verify', ['v']]);
  });

  it('shows one view at a time with its tab selected', () => {
    const { bottom } = mount();
    bottom.show('issues');
    const selected = [...document.querySelectorAll<HTMLElement>('[role="tab"][aria-selected="true"]')];
    expect([bottom.view, visible(), selected.map(({ dataset }) => dataset.action)]).toEqual([
      'issues',
      ['i'],
      ['bottom-issues'],
    ]);
  });

  it.each([
    ['ArrowRight', 'issues', 'terminal'],
    ['ArrowRight', 'verify', 'issues'],
    ['ArrowLeft', 'issues', 'verify'],
    ['Home', 'verify', 'issues'],
    ['End', 'issues', 'verify'],
  ] as const)('%s on the %s tab moves the focus and the view to %s', (key, from, to) => {
    const { bottom } = mount();
    bottom.show(from);
    press(q(`#author-bottom-tab-${from}`), key);
    expect([bottom.view, document.activeElement?.id]).toEqual([to, `author-bottom-tab-${to}`]);
  });

  it('only the selected tab can be reached with Tab', () => {
    const { bottom } = mount();
    bottom.show('verify');
    expect([...document.querySelectorAll<HTMLElement>('[role="tab"]')].map(({ tabIndex }) => tabIndex)).toEqual([
      -1, -1, 0,
    ]);
  });

  it('closing reports null and remembers the last view', () => {
    const { bottom, shown } = mount();
    bottom.show('verify');
    q('[data-action="close-bottom"]').click();
    expect([shown, bottom.view, bottom.element.dataset.bottomView]).toEqual([['verify', null], null, 'verify']);
  });

  it('shows the count of issues on the tab only when there are some', () => {
    const { bottom } = mount();
    const badge = q('.count-badge');
    const empty = badge.hidden;
    bottom.setIssueCount(4);
    expect([empty, badge.hidden, badge.textContent, q('#author-bottom-tab-issues').dataset.count]).toEqual([
      true,
      false,
      '4',
      '4',
    ]);
  });
});

describe('SideBar', () => {
  it('toggle closes the bar and brings back the view that was last shown', () => {
    const { side, workspace, onShow } = mount();
    side.show('search');
    side.toggle();
    const closed = workspace.dataset.sideView;
    side.toggle();
    expect([closed, workspace.dataset.sideView]).toEqual(['', 'search']);
    expect(onShow.mock.calls.map(([view]) => view)).toEqual(['explorer', 'search', null, 'search']);
  });

  function mount() {
    const make = () => ({ button: document.createElement('button'), element: document.createElement('div') });
    const views = { explorer: make(), search: make(), checks: make(), export: make() };
    const workspace = document.createElement('div');
    const onShow = vi.fn();
    return { side: new SideBar(workspace, views, onShow), views, workspace, onShow };
  }

  it('shows only the chosen view and tells which is shown with aria-pressed', () => {
    const { views, workspace } = mount();
    views.checks.button.click();
    expect([
      workspace.dataset.sideView,
      views.explorer.element.hidden,
      views.checks.element.hidden,
      views.export.element.hidden,
      views.explorer.button.getAttribute('aria-pressed'),
      views.checks.button.getAttribute('aria-pressed'),
    ]).toEqual(['checks', true, false, true, 'false', 'true']);
  });

  it('pressing the button of the shown view closes the side bar', () => {
    const { views, workspace } = mount();
    views.explorer.button.click();
    expect([workspace.dataset.sideView, views.explorer.element.hidden]).toEqual(['', true]);
  });
});
