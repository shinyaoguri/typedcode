// @vitest-environment happy-dom
/**
 * 検証の進行 (#799 / #1350) のテスト。教材フォルダは fake のフォルダを包んだ本物の `AuthorWorkspace`、パネルも本物で、
 * 実行の入口だけを偽物にする。画面の「実行」ボタンは `disabled` を持つ値で代える。
 */

import type { NonInteractiveRunner } from '@typedcode/code-runtime/non-interactive';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VerificationPanel } from '../../ui/VerificationPanel.js';
import { FakeFileSystem } from '../../workspace/__tests__/fakeDirectoryHandle.js';
import { AuthorWorkspace } from '../../workspace/authorWorkspace.js';
import { MaterialFolder } from '../../workspace/materialFolder.js';
import { createFakeVerificationRunner, type FakeVerificationEntry } from '../fakeRunner.js';
import { type RunProgress, VerificationRun } from '../verificationRun.js';
import { WorkspaceChecks } from '../workspaceChecks.js';

const PROBLEM = 'max.problem.yaml';
const FILES: Record<string, string> = {
  [PROBLEM]:
    'format: tc-problem/1\nid: max\ntitle: 最大値\nstatement: max.md\nsolutions: [max.c]\ncases: max.cases.yaml\n',
  'max.md': '# 最大値\n',
  'max.c': 'int main(void) { return 0; }\n',
  'max.cases.yaml':
    'format: tc-cases/1\ncases:\n  - { name: pos, stdin: p, stdout: "8" }\n  - { name: neg, stdin: n, stdout: "-2" }\n',
};
const PASSING: FakeVerificationEntry[] = [
  { filename: 'max.c', stdin: 'p', stdout: '8' },
  { filename: 'max.c', stdin: 'n', stdout: '-2' },
];

async function openWorkspace(files: Record<string, string> = FILES): Promise<AuthorWorkspace> {
  const workspace = new AuthorWorkspace(new MaterialFolder(new FakeFileSystem('教材', files).root()));
  await workspace.refresh();
  return workspace;
}

async function setup(options: { files?: Record<string, string>; run?: NonInteractiveRunner } = {}) {
  const workspace = await openWorkspace(options.files);
  const screen = {
    workspace,
    checks: new WorkspaceChecks(workspace),
    runButton: { disabled: false },
    progress: [] as RunProgress[],
  };
  const panel = new VerificationPanel({
    onStart: () => undefined,
    onAbort: () => undefined,
    onSelectCell: () => undefined,
  });
  const verification = new VerificationRun({
    panel,
    workspace: () => screen.workspace,
    checks: () => screen.checks,
    onProgress: (progress) => screen.progress.push(progress),
    revealPanel: () => undefined,
    terminalRunning: () => false,
    setRunEnabled: (enabled) => {
      screen.runButton.disabled = !enabled;
    },
  });
  verification.setRunner(options.run ?? createFakeVerificationRunner(PASSING).run);
  /** 画面が別のフォルダを開いたとき (`CheckCenter.setWorkspace`) と同じ順で切り替える */
  const switchFolder = (next: AuthorWorkspace): void => {
    screen.workspace = next;
    screen.checks = new WorkspaceChecks(next);
    verification.reset();
  };
  const state = () => ({
    state: panel.element.dataset.verifyState,
    problem: panel.element.dataset.problemPath,
    reason: panel.element.dataset.verifyReason,
    verdicts: [...panel.element.querySelectorAll<HTMLElement>('[data-verify-cell]')].map((c) => c.dataset.verdict),
  });
  await screen.checks.sync();
  return { screen, verification, switchFolder, state };
}

const EMPTY_PANEL = { state: 'idle', problem: undefined, reason: undefined, verdicts: [] };

/** 呼ばれたら `started` を解決し、`finish` されるまで終わらない入口。中止は無視する (遅れて届く結果の代役) */
function lateRunner() {
  let start!: () => void;
  let finish!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const run: NonInteractiveRunner = async () => {
    start();
    await finished;
    return { stdout: '8', stderr: '', outcome: 'success', exitCode: 0 };
  };
  return { run, started, finish };
}

afterEach(() => vi.restoreAllMocks());

describe('VerificationRun', () => {
  it('disables the run button only while a verification is running', async () => {
    const late = lateRunner();
    const { screen, verification, state } = await setup({ run: late.run });
    const done = verification.verify(PROBLEM);
    await late.started;
    const during = [state().state, screen.runButton.disabled];
    late.finish();
    await done;
    expect([during, [state().state, screen.runButton.disabled]]).toEqual([
      ['running', true],
      ['done', false],
    ]);
  });

  it('aborting stops the remaining cases and gives the run button back', async () => {
    const fake = createFakeVerificationRunner([{ filename: 'max.c', hang: true }]);
    const { screen, verification, state } = await setup({ run: fake.run });
    const done = verification.verify(PROBLEM);
    await vi.waitFor(() => expect(fake.calls()).toHaveLength(1));
    verification.abort();
    await done;
    expect([state().state, fake.calls().length, screen.runButton.disabled]).toEqual(['aborted', 1, false]);
  });
});

describe('VerificationRun while the terminal is running', () => {
  it('refuses to start with terminal-busy and runs nothing', async () => {
    const fake = createFakeVerificationRunner(PASSING);
    const { verification, state } = await setup({ run: fake.run });
    verification.beginTerminal();
    await verification.verify(PROBLEM);
    expect([state().state, state().reason, fake.calls()]).toEqual(['blocked', 'terminal-busy', []]);
  });

  it('can verify after the terminal run ends and leaves the run button usable', async () => {
    const { screen, verification, state } = await setup();
    verification.beginTerminal();
    await verification.verify(PROBLEM);
    verification.endTerminal();
    const afterRefusal = screen.runButton.disabled;
    await verification.start();
    expect([afterRefusal, state().state, screen.runButton.disabled]).toEqual([false, 'done', false]);
  });

  it('a stopped run that settles late does not release the lock of the next run', async () => {
    const { verification, state } = await setup();
    const releaseStopped = verification.beginTerminal();
    verification.endTerminal();
    verification.beginTerminal();
    releaseStopped?.();
    await verification.verify(PROBLEM);
    expect(state().reason).toBe('terminal-busy');
  });

  it('refuses a terminal run while verifying and allows it afterwards', async () => {
    const late = lateRunner();
    const { verification } = await setup({ run: late.run });
    const done = verification.verify(PROBLEM);
    const during = verification.beginTerminal();
    late.finish();
    await done;
    expect([during, verification.beginTerminal()]).toEqual([null, expect.any(Function)]);
  });
});

describe('VerificationRun when another folder is opened', () => {
  it('stops the running verification and gives the run button back', async () => {
    const fake = createFakeVerificationRunner([{ filename: 'max.c', hang: true }]);
    const { screen, verification, switchFolder } = await setup({ run: fake.run });
    const done = verification.verify(PROBLEM);
    await vi.waitFor(() => expect(fake.calls()).toHaveLength(1));
    switchFolder(await openWorkspace());
    await done;
    expect([fake.calls().length, screen.runButton.disabled]).toEqual([1, false]);
  });

  it('does not show a late result of the previous folder', async () => {
    const late = lateRunner();
    const { screen, verification, switchFolder, state } = await setup({ run: late.run });
    const done = verification.verify(PROBLEM);
    await late.started;
    switchFolder(await openWorkspace());
    late.finish();
    await done;
    expect([state(), screen.runButton.disabled]).toEqual([EMPTY_PANEL, false]);
  });

  it('does not show why the previous folder could not be verified when it is still being read', async () => {
    const { 'max.c': _removed, ...withoutSolution } = FILES;
    const { screen, verification, switchFolder, state } = await setup({ files: withoutSolution });
    const next = await openWorkspace();
    const done = verification.verify(PROBLEM);
    switchFolder(next);
    await done;
    expect([state(), screen.runButton.disabled]).toEqual([EMPTY_PANEL, false]);
  });

  it('can verify a problem of the new folder', async () => {
    const fake = createFakeVerificationRunner([{ filename: 'max.c', hang: true }]);
    const { screen, verification, switchFolder, state } = await setup({ run: fake.run });
    const done = verification.verify(PROBLEM);
    await vi.waitFor(() => expect(fake.calls()).toHaveLength(1));
    switchFolder(await openWorkspace());
    await done;
    verification.setRunner(createFakeVerificationRunner(PASSING).run);
    await verification.verify(PROBLEM);
    expect([state().verdicts, screen.runButton.disabled]).toEqual([['match', 'match'], false]);
  });
});

describe('VerificationRun when another folder is opened while the runtime is still loading (#1382)', () => {
  it('verifies the new folder at once, and the old one changes nothing when its runtime arrives', async () => {
    let arrive!: () => void;
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const realRun = vi.fn();
    vi.doMock('@typedcode/code-runtime/non-interactive', async () => {
      await arrived;
      return { runNonInteractive: realRun };
    });
    const { screen, verification, switchFolder, state } = await setup();
    verification.setRunner(null);
    void verification.verify(PROBLEM);
    // 教材の読み取りが終わり、実行系の読み込みを待つところまで進める
    await new Promise((resolve) => setTimeout(resolve, 20));
    switchFolder(await openWorkspace());
    // 次のクリックは、フォルダの切り替えとは別のタスクで届く
    await new Promise((resolve) => setTimeout(resolve, 0));

    verification.setRunner(createFakeVerificationRunner(PASSING).run);
    await verification.verify(PROBLEM);
    const verified = [state(), screen.runButton.disabled];
    arrive();
    await import('@typedcode/code-runtime/non-interactive');
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(verified).toEqual([expect.objectContaining({ state: 'done', verdicts: ['match', 'match'] }), false]);
    expect([state(), screen.runButton.disabled]).toEqual(verified);
    expect(realRun).not.toHaveBeenCalled();
  });
});

describe('VerificationRun with a broken problem', () => {
  it('reports an unreadable problem definition and leaves the run button usable', async () => {
    const { screen, verification, state } = await setup({ files: { [PROBLEM]: 'format: tc-problem/99\n' } });
    await verification.verify(PROBLEM);
    expect([state().state, state().reason, screen.runButton.disabled]).toEqual(['blocked', 'problem-invalid', false]);
  });

  it('reports a problem that is no longer in the folder and leaves the run button usable', async () => {
    const { screen, verification, state } = await setup();
    await verification.verify('gone.problem.yaml');
    expect([state().problem, state().reason, screen.runButton.disabled]).toEqual([
      'gone.problem.yaml',
      'problem-invalid',
      false,
    ]);
  });
});

describe('VerificationRun when the runner throws', () => {
  it('ends the table as aborted and gives the run button and the terminal back', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { screen, verification, state } = await setup({
      run: async () => {
        throw new Error('boom');
      },
    });
    await verification.verify(PROBLEM);
    expect([state().state, state().verdicts, screen.runButton.disabled, verification.beginTerminal()]).toEqual([
      'aborted',
      ['pending', 'pending'],
      false,
      expect.any(Function),
    ]);
  });
});

describe('VerificationRun when the runtime cannot be loaded (#1381)', () => {
  it('shows why it did not start and leaves the run button usable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.doMock('@typedcode/code-runtime/non-interactive', () => {
      throw new Error('Failed to fetch dynamically imported module');
    });
    const { screen, verification, state } = await setup();
    verification.setRunner(null);
    await verification.verify(PROBLEM);
    expect([state().state, state().problem, state().reason, screen.runButton.disabled]).toEqual([
      'blocked',
      PROBLEM,
      'runtime-load-failed',
      false,
    ]);
  });
});

/** 問題 3 つ (a は一致・b はケースが無い・c は不一致になる) */
const THREE: Record<string, string> = {
  'a.problem.yaml': 'format: tc-problem/1\nid: a\nstatement: s.md\nsolutions: [a.c]\ncases: a.cases.yaml\n',
  's.md': '# 本文\n',
  'a.c': '',
  'a.cases.yaml': 'format: tc-cases/1\ncases:\n  - { name: one, stdin: a, stdout: "1" }\n',
  'b.problem.yaml': 'format: tc-problem/1\nid: b\nstatement: s.md\nsolutions: [b.c]\n',
  'b.c': '',
  'c.problem.yaml': 'format: tc-problem/1\nid: c\nstatement: s.md\nsolutions: [c.c]\ncases: c.cases.yaml\n',
  'c.c': '',
  'c.cases.yaml': 'format: tc-cases/1\ncases:\n  - { name: one, stdin: c, stdout: "1" }\n',
};

describe('VerificationRun.verifyAll', () => {
  const states = (screen: { checks: WorkspaceChecks }) => screen.checks.checks.map(({ state }) => state);

  it('checks every problem in order and goes on past one that cannot be checked', async () => {
    const fake = createFakeVerificationRunner([
      { filename: 'a.c', stdout: '1' },
      { filename: 'c.c', stdout: '2' },
    ]);
    const { screen, verification } = await setup({ files: THREE, run: fake.run });
    await verification.verifyAll();
    expect([states(screen), screen.checks.check('b.problem.yaml')?.reason?.kind]).toEqual([
      ['match', 'blocked', 'mismatch'],
      'no-cases',
    ]);
  });

  it('reports how many problems have finished out of all problems', async () => {
    const { screen, verification } = await setup({
      files: THREE,
      run: createFakeVerificationRunner([
        { filename: 'a.c', stdout: '1' },
        { filename: 'c.c', stdout: '1' },
      ]).run,
    });
    await verification.verifyAll();
    expect(screen.progress.map(({ state, done, total }) => `${state} ${done}/${total}`)).toEqual([
      'running 0/3',
      'running 1/3',
      'running 2/3',
      'running 3/3',
      'done 3/3',
    ]);
  });

  it('stopping partway leaves the current problem aborted and the rest unchecked', async () => {
    const fake = createFakeVerificationRunner([
      { filename: 'a.c', hang: true },
      { filename: 'c.c', stdout: '1' },
    ]);
    const { screen, verification } = await setup({ files: THREE, run: fake.run });
    const done = verification.verifyAll();
    await vi.waitFor(() => expect(fake.calls()).toHaveLength(1));
    verification.abort();
    await done;
    expect([states(screen), screen.progress.at(-1)?.state, screen.progress.at(-1)?.done]).toEqual([
      ['aborted', 'blocked', 'unchecked'],
      'aborted',
      0,
    ]);
  });

  it('keeps the terminal locked out until the last problem finishes', async () => {
    const late = lateRunner();
    const { screen, verification } = await setup({ files: THREE, run: late.run });
    const done = verification.verifyAll();
    await late.started;
    const during = [verification.beginTerminal(), screen.runButton.disabled];
    late.finish();
    await done;
    expect([during, screen.runButton.disabled]).toEqual([[null, true], false]);
  });

  it('reports terminal-busy without touching the records while the terminal is running', async () => {
    const { screen, verification } = await setup({ files: THREE });
    verification.beginTerminal();
    await verification.verifyAll();
    expect([states(screen), screen.progress.at(-1)]).toEqual([
      ['unchecked', 'blocked', 'unchecked'],
      { state: 'blocked', done: 0, total: 3, reason: 'terminal-busy' },
    ]);
  });

  it('opening another folder partway does not put results in the new folder', async () => {
    const late = lateRunner();
    const { screen, verification, switchFolder } = await setup({ files: THREE, run: late.run });
    const done = verification.verifyAll();
    await late.started;
    switchFolder(await openWorkspace(THREE));
    await screen.checks.sync();
    late.finish();
    await done;
    expect([states(screen), screen.progress.at(-1)?.state]).toEqual([['unchecked', 'blocked', 'unchecked'], 'idle']);
  });
});

describe('VerificationRun and the records', () => {
  it('a single check goes into the same record', async () => {
    const { screen, verification } = await setup();
    await verification.verify(PROBLEM);
    expect(screen.checks.check(PROBLEM)?.state).toBe('match');
  });

  it('shows the recorded result of a problem without running it again', async () => {
    const fake = createFakeVerificationRunner(PASSING);
    const { verification, state } = await setup({ run: fake.run });
    await verification.verifyAll();
    const callsAfterRun = fake.calls().length;
    verification.show(PROBLEM);
    expect([state(), fake.calls().length]).toEqual([
      { state: 'done', problem: PROBLEM, reason: undefined, verdicts: ['match', 'match'] },
      callsAfterRun,
    ]);
  });
});
