/**
 * 解答例の確認の記録 (#1444) の規則: 状態の決まり方、内容が変わったときの「古い」と元に戻したとき、足りないものの出方、
 * 開いている文書のファイルを裏で読み直さないこと。教材フォルダは fake のフォルダを包んだ本物の `AuthorWorkspace`。
 */

import { describe, expect, it, vi } from 'vitest';
import { FakeFileSystem } from '../../workspace/__tests__/fakeDirectoryHandle.js';
import { AuthorWorkspace } from '../../workspace/authorWorkspace.js';
import { MaterialFolder } from '../../workspace/materialFolder.js';
import type { CellStatus, VerificationTable } from '../verificationTable.js';
import { WorkspaceChecks } from '../workspaceChecks.js';

const PROBLEM = 'max.problem.yaml';
const DEFINITION =
  'format: tc-problem/1\nid: max\ntitle: 最大値\nstatement: max.md\nsolutions: [max.c]\ncases: max.cases.yaml\n';
const CASES = 'format: tc-cases/1\ncases:\n  - { name: one, stdin: x, stdout: "8" }\n';
const FILES: Record<string, string> = {
  [PROBLEM]: DEFINITION,
  'max.md': '# 最大値\n',
  'max.c': 'int main(void) { return 0; }\n',
  'max.cases.yaml': CASES,
};
const NOW = new Date('2026-01-02T03:04:05Z');

function table(statuses: CellStatus[], state: VerificationTable['state'] = 'done'): VerificationTable {
  return {
    problemPath: PROBLEM,
    state,
    solutions: [{ name: 'max.c', filename: 'max.c' }],
    cases: statuses.map((_, index) => ({ name: `case ${index}`, match: 'trim' })),
    cells: [statuses.map((status, caseIndex) => ({ solutionIndex: 0, caseIndex, status, result: null }))],
  } as unknown as VerificationTable;
}

async function open(files: Record<string, string> = FILES) {
  const fs = new FakeFileSystem('教材', files);
  const folder = new MaterialFolder(fs.root());
  const workspace = new AuthorWorkspace(folder);
  await workspace.refresh();
  const checks = new WorkspaceChecks(workspace, () => NOW);
  await checks.sync();
  /** 今の内容で確かめたことにする */
  const finish = async (statuses: CellStatus[], state: VerificationTable['state'] = 'done'): Promise<void> => {
    const contents = new Map<string, string>([[PROBLEM, workspace.definitionText(PROBLEM)!]]);
    for (const path of ['max.c', 'max.cases.yaml']) contents.set(path, await workspace.readCurrentText(path));
    checks.finish(PROBLEM, table(statuses, state), contents);
  };
  const state = () => checks.check(PROBLEM)?.state;
  return { fs, folder, workspace, checks, finish, state };
}

describe('WorkspaceChecks states', () => {
  it.each([
    [['match', 'match'], 'done', 'match'],
    [['match', 'mismatch'], 'done', 'mismatch'],
    [['match', 'runtime-error'], 'done', 'mismatch'],
    [['match', 'timeout'], 'done', 'mismatch'],
    [['match', 'unsupported'], 'done', 'blocked'],
    [['match', 'pending'], 'aborted', 'aborted'],
  ] as const)('cells %j with the table %s are %s', async (statuses, tableState, expected) => {
    const { finish, state } = await open();
    await finish([...statuses], tableState);
    expect(state()).toBe(expected);
  });

  it('a problem that has not been checked is unchecked', async () => {
    const { state } = await open();
    expect(state()).toBe('unchecked');
  });

  it('a problem being checked is running even when an old result exists', async () => {
    const { checks, finish, state } = await open();
    await finish(['match']);
    checks.progress(PROBLEM, table(['running'], 'running'));
    expect(state()).toBe('running');
  });
});

describe('WorkspaceChecks staleness', () => {
  it.each(['max.c', 'max.cases.yaml', PROBLEM])(
    'an unsaved edit of %s makes the result stale, and undoing the edit makes it current again',
    async (path) => {
      const { workspace, finish, state } = await open();
      await workspace.open(path);
      await finish(['match']);
      const original = workspace.document(path)!.text;
      const seen = [state()];
      workspace.setText(path, `${original}\n# x\n`);
      seen.push(state());
      workspace.setText(path, original);
      seen.push(state());
      expect(seen).toEqual(['match', 'stale', 'match']);
    }
  );

  it('keeps the old table so that the result can still be read', async () => {
    const { workspace, checks, finish } = await open();
    await workspace.open('max.c');
    await finish(['mismatch']);
    workspace.setText('max.c', 'changed');
    const check = checks.check(PROBLEM)!;
    expect([check.stale, check.table?.cells[0]?.[0]?.status]).toEqual([true, 'mismatch']);
  });

  it('a saved change stays stale after the document is closed', async () => {
    const { workspace, finish, state } = await open();
    await workspace.open('max.c');
    await finish(['match']);
    workspace.setText('max.c', 'changed');
    await workspace.save('max.c');
    workspace.close('max.c');
    expect(state()).toBe('stale');
  });

  it('an edit that was checked before saving is not stale after saving and closing', async () => {
    const { workspace, finish, state } = await open();
    await workspace.open('max.c');
    workspace.setText('max.c', 'changed');
    await finish(['match']);
    await workspace.save('max.c');
    workspace.close('max.c');
    expect(state()).toBe('match');
  });

  it('discarding an edit that was checked makes the result stale', async () => {
    const { workspace, finish, state } = await open();
    await workspace.open('max.c');
    workspace.setText('max.c', 'changed');
    await finish(['match']);
    workspace.close('max.c');
    expect(state()).toBe('stale');
  });

  it('a change made outside the page is found when the folder is reloaded', async () => {
    const { fs, workspace, checks, finish, state } = await open();
    await finish(['match']);
    fs.writeExternally('max.c', 'changed outside');
    const before = state();
    await workspace.refresh();
    await checks.reload();
    expect([before, state()]).toEqual(['match', 'stale']);
  });
});

describe('WorkspaceChecks file operations (#1508)', () => {
  it('keeps the result of a problem whose definition file was renamed', async () => {
    const { workspace, checks, finish } = await open();
    await finish(['match']);
    await workspace.renameFile(PROBLEM, '最大値.problem.yaml');
    await vi.waitFor(() => expect(checks.check('最大値.problem.yaml')?.state).toBe('match'));
  });

  it('compares with the new content after a file is deleted and made again', async () => {
    const { fs, workspace, checks, finish, state } = await open();
    await finish(['match']);
    await workspace.deleteEntries(['max.c']);
    fs.writeExternally('max.c', 'int main(void) { return 1; }\n');
    await workspace.refresh();
    await finish(['match']);
    expect(state()).toBe('match');
    checks.dispose();
  });
});

describe('WorkspaceChecks findings', () => {
  const kinds = (checks: WorkspaceChecks) => checks.findings.map(({ issue }) => issue.kind);

  it('blocks a problem without cases before anything is run', async () => {
    const { checks } = await open({ ...FILES, [PROBLEM]: DEFINITION.replace(/^cases.*\n/m, '') });
    expect([checks.check(PROBLEM)?.state, checks.check(PROBLEM)?.reason?.kind, kinds(checks)]).toEqual([
      'blocked',
      'no-cases',
      ['no-cases'],
    ]);
  });

  it('follows an unsaved edit that breaks the case file and one that repairs it', async () => {
    const { workspace, checks } = await open();
    await workspace.open('max.cases.yaml');
    workspace.setText('max.cases.yaml', 'cases: [');
    const broken = [checks.check(PROBLEM)?.reason?.kind, kinds(checks)];
    workspace.setText('max.cases.yaml', CASES);
    expect([broken, checks.check(PROBLEM)?.state, kinds(checks)]).toEqual([
      ['cases-invalid', ['invalid-definition']],
      'unchecked',
      [],
    ]);
  });

  it('reports a reason found by the exam conversion once, even when two exams use the problem', async () => {
    const exam = (id: string) =>
      `format: tc-exam/1\nexamId: ${id}\nkind: exam\nlanguages: [c]\nproblems:\n  - ${PROBLEM}\n`;
    const { checks } = await open({
      ...FILES,
      [PROBLEM]: DEFINITION.replace('max.md', 'gone.md'),
      'a.exam.yaml': exam('a'),
      'b.exam.yaml': exam('b'),
    });
    expect(kinds(checks)).toEqual(['missing-file']);
  });

  it('never rereads the file of an open document, so an outside change is still caught as a conflict on save', async () => {
    const { fs, workspace, checks } = await open();
    await workspace.open('max.cases.yaml');
    workspace.setText('max.cases.yaml', `${CASES}# mine\n`);
    fs.writeExternally('max.cases.yaml', `${CASES}# theirs\n`);
    await workspace.refresh();
    await checks.reload();
    expect((await workspace.save('max.cases.yaml')).status).toBe('conflict');
  });

  it('reads each file in the folder at most once while the author types', async () => {
    const { folder, workspace, finish } = await open();
    await finish(['match']);
    await workspace.open('max.md');
    const reads = [vi.spyOn(folder, 'readText'), vi.spyOn(folder, 'readBytes')];
    for (const text of ['a', 'ab', 'abc']) workspace.setText('max.md', text);
    expect(reads.map((spy) => spy.mock.calls.length)).toEqual([0, 0]);
  });
});

describe('WorkspaceChecks summary', () => {
  it('counts matches and mismatches by case and the rest by problem, with the time of the last check', async () => {
    const { checks, finish } = await open({
      ...FILES,
      'other.problem.yaml':
        'format: tc-problem/1\nid: other\nstatement: max.md\nsolutions: [max.c]\ncases: max.cases.yaml\n',
      'bare.problem.yaml': 'format: tc-problem/1\nid: bare\nstatement: max.md\n',
    });
    await finish(['match', 'match', 'mismatch', 'timeout']);
    expect(checks.summary).toEqual({
      matches: 2,
      failures: 2,
      unchecked: 1,
      stale: 0,
      blocked: 1,
      lastCheckedAt: NOW,
    });
  });

  it('does not count a stale result as a match', async () => {
    const { workspace, checks, finish } = await open();
    await workspace.open('max.c');
    await finish(['match']);
    workspace.setText('max.c', 'changed');
    expect([checks.summary.matches, checks.summary.stale]).toEqual([0, 1]);
  });
});

describe('WorkspaceChecks.dispose', () => {
  it('stops following the folder', async () => {
    const { workspace, checks } = await open();
    const listener = vi.fn();
    checks.onChange(listener);
    checks.dispose();
    await workspace.open('max.cases.yaml');
    workspace.setText('max.cases.yaml', 'cases: [');
    expect(listener).not.toHaveBeenCalled();
  });
});

// 配布のビューが、試験定義ごとに「書き出せない理由」を押す前から出す (ADR-1445)
describe('WorkspaceChecks exam findings', () => {
  const exam = (id: string) => `format: tc-exam/1\nexamId: ${id}\nkind: exam\nlanguages: [c]\nproblems: [${PROBLEM}]\n`;

  it('gives every exam its own reasons even when the same reason is listed once in the issues', async () => {
    const { 'max.c': _missing, ...files } = FILES;
    const { checks } = await open({ ...files, 'a.exam.yaml': exam('a'), 'b.exam.yaml': exam('b') });
    const kinds = (path: string) => checks.examFindings(path).map(({ issue }) => issue.kind);
    expect([kinds('a.exam.yaml'), kinds('b.exam.yaml')]).toEqual([['missing-file'], ['missing-file']]);
  });

  it('tells listeners when an exam gets a reason that is already listed as an issue of the problem', async () => {
    const { 'max.c': _missing, ...files } = FILES;
    const { workspace, checks } = await open({ ...files, 'a.exam.yaml': exam('a').replace(PROBLEM, '') });
    await workspace.open('a.exam.yaml');
    const seen: number[] = [];
    checks.onChange(() => seen.push(checks.examFindings('a.exam.yaml').length));
    workspace.setText('a.exam.yaml', exam('a'));
    await workspace.save('a.exam.yaml');
    await vi.waitFor(() => expect(seen.at(-1)).toBe(1));
  });
});
