// @vitest-environment happy-dom
/**
 * 解答例の確認と指摘の配線 (#1444): 確かめた結果が、ツリー・確認のビュー・テスト結果・ステータスバーに同じ状態で出ることと、
 * 選んだケースが両側で一致すること。教材フォルダは fake のフォルダを包んだ本物の `AuthorWorkspace`、実行の入口だけを偽物にする。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeVerificationRunner } from '../../verification/fakeRunner.js';
import type { ProblemCheck } from '../../verification/workspaceChecks.js';
import { FakeFileSystem } from '../../workspace/__tests__/fakeDirectoryHandle.js';
import { AuthorWorkspace } from '../../workspace/authorWorkspace.js';
import { MaterialFolder } from '../../workspace/materialFolder.js';
import { CheckCenter } from '../CheckCenter.js';

const PROBLEM = 'max.problem.yaml';
const FILES: Record<string, string> = {
  [PROBLEM]: 'format: tc-problem/1\nid: max\nstatement: max.md\nsolutions: [max.c]\ncases: max.cases.yaml\n',
  'max.md': '',
  'max.c': 'x',
  'max.cases.yaml':
    'format: tc-cases/1\ncases:\n  - { name: a, stdin: a, stdout: "1" }\n  - { name: b, stdin: b, stdout: "2" }\n',
};

async function openWorkspace(files = FILES): Promise<AuthorWorkspace> {
  const workspace = new AuthorWorkspace(new MaterialFolder(new FakeFileSystem('教材', files).root()));
  await workspace.refresh();
  return workspace;
}

async function setup(files = FILES) {
  const statusButton = (): HTMLButtonElement => {
    const button = document.createElement('button');
    button.innerHTML = '<span data-label></span>';
    return button;
  };
  const host = {
    explorer: { setChecks: vi.fn<(checks: readonly ProblemCheck[]) => void>() },
    checksStatus: statusButton(),
    findingsStatus: statusButton(),
    revealPanel: vi.fn(),
    revealChecks: vi.fn(),
    setFindingCount: vi.fn(),
    onFindingsChange: vi.fn(),
    openFile: vi.fn(),
    terminalRunning: () => false,
    setRunEnabled: () => undefined,
  };
  const center = new CheckCenter(host);
  document.body.append(center.view.element, center.panel.element, center.issues.element);
  center.setRunner(
    createFakeVerificationRunner([
      { filename: 'max.c', stdin: 'a', stdout: '1' },
      { filename: 'max.c', stdin: 'b', stdout: 'x' },
    ]).run
  );
  const workspace = await openWorkspace(files);
  center.setWorkspace(workspace);
  await center.reload();
  return { center, host, workspace };
}

const q = (selector: string): HTMLElement => document.querySelector<HTMLElement>(selector)!;

beforeEach(() => document.body.replaceChildren());

describe('CheckCenter', () => {
  it('a finished check reaches the tree, the view and the status bar', async () => {
    const { center, host } = await setup();
    await center.run.verifyAll();
    expect([
      host.explorer.setChecks.mock.lastCall?.[0][0]?.state,
      q('[data-check-item="problem"]').dataset.checkState,
      host.checksStatus.dataset.matches,
      host.checksStatus.dataset.failures,
    ]).toEqual(['mismatch', 'mismatch', '1', '1']);
  });

  it('choosing a case in the tree shows that case in the test results', async () => {
    const { center, host } = await setup();
    await center.run.verifyAll();
    q('[data-check-item="case"][data-verdict="mismatch"]').click();
    const { solutionIndex, caseIndex } = q('#author-verify-detail').dataset;
    expect([host.revealPanel.mock.lastCall, solutionIndex, caseIndex]).toEqual([['verify'], '0', '1']);
  });

  it('choosing a cell in the test results selects the same case in the tree', async () => {
    const { center } = await setup();
    await center.run.verify(PROBLEM);
    q('[data-verify-cell][data-case-index="0"]').click();
    expect(q('[data-check-item="case"][aria-selected="true"]').dataset.caseIndex).toBe('0');
  });

  it('an edit after the check marks the shown result as stale without removing it', async () => {
    const { center, workspace } = await setup();
    await workspace.open('max.c');
    await center.run.verify(PROBLEM);
    workspace.setText('max.c', 'changed');
    expect([center.panel.element.dataset.stale, q('[data-verify-cell]').dataset.verdict]).toEqual(['true', 'match']);
  });

  it('opening another folder clears the results of the previous one', async () => {
    const { center, host } = await setup();
    await center.run.verify(PROBLEM);
    center.setWorkspace(await openWorkspace());
    expect([
      q('[data-check-item="problem"]').dataset.checkState,
      center.panel.element.dataset.problemPath,
      host.checksStatus.dataset.failures,
    ]).toEqual(['unchecked', undefined, '0']);
  });

  it('choosing an issue opens its file, and the count goes to the tab and the status bar', async () => {
    const { host } = await setup({ ...FILES, [PROBLEM]: FILES[PROBLEM]!.replace('max.md', 'gone.md') });
    q('[data-finding="missing-file"]').click();
    expect([
      host.openFile.mock.lastCall,
      host.setFindingCount.mock.lastCall,
      host.findingsStatus.dataset.count,
    ]).toEqual([[PROBLEM], [1], '1']);
  });
});
