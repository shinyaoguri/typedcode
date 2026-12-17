// @vitest-environment happy-dom
/**
 * 配布物の作業スペースを開く経路 (#646)。
 *
 * - 移動: 保存できたときだけ離れ、できなければいまのページに残す (書いたものを失わせない)
 * - 改訂版: 既にあるファイル名のタブは作り直さず、問題文だけ差し替える
 */

import { CLASS_POLICY_PRESETS, type ClassPackage, type ExamBundleProblem } from '@typedcode/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntryPrefix } from '../../core/entryPrefix.js';
import { setStorageNamespace } from '../../core/storageKeys.js';
import { classWorkspaceFor } from '../../core/workspace.js';
import { ClassProblemStore } from '../../services/ClassProblemStore.js';
import { PendingClassPackageStore } from '../../services/PendingClassPackageStore.js';
import { moveToClassWorkspace, openClassProblems } from '../classWorkspace.js';
import { typeCountingProof } from '../../core/__tests__/fixtures/typeCountingProof.js';

const takeHome = CLASS_POLICY_PRESETS['take-home'];
const WORKSPACE = classWorkspaceFor('week-1', takeHome)!;
const ATTESTATION = { success: true };

function packageOf(...problems: ExamBundleProblem[]): ClassPackage {
  return {
    schema: 'tcclass/1',
    classId: 'week-1',
    allowed: { languages: ['c'] },
    bundle: { schema: 'tcexam-exam/1', problems },
  };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setStorageNamespace('');
});

afterEach(() => {
  setStorageNamespace('');
});

describe('moveToClassWorkspace', () => {
  const saved = { idbOk: true, sessionStorageOk: true };

  function setup(
    options: { outcome?: object; recorded?: boolean; pending?: number[]; entryPrefix?: EntryPrefix } = {}
  ) {
    const calls: string[] = [];
    const ctx = {
      skipUnloadConfirm: false,
      processingDialog: {
        waitForComplete: vi.fn(async (stats: () => { pendingCount: number }) => {
          calls.push(`wait:${stats().pendingCount}`);
          return options.recorded ?? true;
        }),
      },
      tabManager: {
        getAllTabs: () =>
          (options.pending ?? [0]).map((pendingCount) => ({
            typingProof: { getRecordingStatus: () => ({ pendingCount }) },
          })),
        flushToIndexedDB: vi.fn(async () => {
          calls.push('flush');
          return options.outcome ?? saved;
        }),
      },
    };
    const deps = {
      navigate: vi.fn((path: string) => void calls.push(`navigate:${path}:${ctx.skipUnloadConfirm}`)),
      entryPrefix: options.entryPrefix ?? '',
      notify: vi.fn(),
    };
    const move = () =>
      moveToClassWorkspace(ctx as never, packageOf({ problemId: 'q1', statement: '# Q1' }), WORKSPACE, deps);
    const delivered = (): ClassPackage | null => {
      setStorageNamespace(WORKSPACE.namespace);
      return PendingClassPackageStore.get();
    };
    return { ctx, deps, calls, move, delivered };
  }

  it('records the pending input of every tab and saves before it leaves, without a leave confirmation', async () => {
    const { calls, move } = setup({ pending: [2, 3] });
    expect(await move()).toBe(true);
    expect(calls).toEqual(['wait:5', 'flush', 'navigate:/w/class/week-1/take-home:true']);
  });

  it('stays below the SEB entry when the page it leaves was opened there (#1049)', async () => {
    const { deps, move } = setup({ entryPrefix: '/seb' });
    await move();
    expect(deps.navigate).toHaveBeenCalledWith('/seb/w/class/week-1/take-home');
  });

  it('delivers the package with the policy that was decided where it was loaded', async () => {
    const { move, delivered } = setup();
    await move();
    expect(delivered()?.policy).toEqual(takeHome);
  });

  it.each([
    ['IndexedDB', { idbOk: false, sessionStorageOk: true }],
    ['sessionStorage', { idbOk: true, sessionStorageOk: false }],
  ])('stays on the page and tells the user when the work cannot be saved to %s', async (_label, outcome) => {
    const { ctx, deps, move, delivered } = setup({ outcome });
    expect(await move()).toBe(false);
    expect(deps.navigate).not.toHaveBeenCalled();
    expect(ctx.skipUnloadConfirm).toBe(false);
    expect(deps.notify).toHaveBeenCalledWith(expect.any(String), 'workspace-move-failed');
    expect(delivered()).toBeNull();
  });

  it('stays on the page when the user stops waiting for the pending input', async () => {
    const { ctx, deps, move, delivered } = setup({ recorded: false });
    expect(await move()).toBe(false);
    expect(ctx.tabManager.flushToIndexedDB).not.toHaveBeenCalled();
    expect(deps.navigate).not.toHaveBeenCalled();
    expect(delivered()).toBeNull();
  });

  it('stays on the page when the package does not fit into the storage', async () => {
    const { deps, move } = setup();
    vi.spyOn(PendingClassPackageStore, 'put').mockReturnValueOnce(false);
    expect(await move()).toBe(false);
    expect(deps.navigate).not.toHaveBeenCalled();
    expect(deps.notify).toHaveBeenCalledWith(expect.any(String), 'workspace-move-failed');
  });

  // 待機のダイアログは待ちの件数を 100ms ごとに読むので、全タブの件数は events を走査しない
  // getRecordingStatus から取る (#1088)
  it('polls the pending count of every tab without calling getStats or reading the type of any recorded event', async () => {
    const tabs = [typeCountingProof(5_000), typeCountingProof(5_000)];
    const ctx = {
      skipUnloadConfirm: false,
      processingDialog: {
        waitForComplete: vi.fn(async (stats: () => { pendingCount: number }) => {
          stats();
          stats();
          return true;
        }),
      },
      tabManager: {
        getAllTabs: () => tabs.map(({ proof }) => ({ typingProof: proof })),
        flushToIndexedDB: vi.fn(async () => saved),
      },
    };

    await moveToClassWorkspace(ctx as never, packageOf({ problemId: 'q1', statement: '# Q1' }), WORKSPACE, {
      navigate: vi.fn(),
      entryPrefix: '',
      notify: vi.fn(),
    });

    expect(tabs.map((tab) => ({ typeReads: tab.typeReads(), getStatsCalls: tab.getStatsCalls() }))).toEqual([
      { typeReads: 0, getStatsCalls: 0 },
      { typeReads: 0, getStatsCalls: 0 },
    ]);
  });
});

describe('openClassProblems', () => {
  function setup(openTabs: string[] = [], active: string | null = openTabs[0] ?? null) {
    const tabs = openTabs.map((filename) => makeTab(filename));
    let activeId = active;
    function makeTab(filename: string) {
      return {
        id: filename,
        filename,
        typingProof: { getHumanAttestation: () => ATTESTATION, recordTemplateInjection: vi.fn(async () => undefined) },
      };
    }
    const createTab = vi.fn(
      async (filename: string, _language: string, _content: string, _options: { sharedAttestation?: unknown }) => {
        const tab = makeTab(filename);
        tabs.push(tab);
        activeId ??= tab.id;
        return tab;
      }
    );
    const tabManager = {
      getAllTabs: () => tabs,
      getActiveTab: () => tabs.find((tab) => tab.id === activeId) ?? null,
      switchTab: vi.fn(async (id: string) => {
        activeId = id;
      }),
      createTab,
    };
    const problemPanel = { isVisible: false, setProblem: vi.fn(), show: vi.fn() };
    const open = (pkg: ClassPackage) => openClassProblems({ tabManager, problemPanel } as never, pkg);
    return { tabs, createTab, problemPanel, open, activeFilename: () => activeId };
  }

  it('opens one tab per problem, shows the first one, and verifies the person only once', async () => {
    const { createTab, problemPanel, open, activeFilename } = setup();
    await open(packageOf({ problemId: 'q1', statement: '# Q1' }, { problemId: 'q2', statement: '# Q2' }));
    expect(createTab.mock.calls).toEqual([
      ['q1.c', 'c', '', {}],
      ['q2.c', 'c', '', { sharedAttestation: ATTESTATION }],
    ]);
    expect(activeFilename()).toBe('q1.c');
    expect(problemPanel.setProblem).toHaveBeenLastCalledWith('# Q1', undefined);
    expect(problemPanel.show).toHaveBeenCalled();
  });

  it('records a starter as a template injection that names the class and the problem', async () => {
    const { tabs, open } = setup();
    const content = 'int main(void) {}\n';
    await open(packageOf({ problemId: 'q1', statement: '# Q1', starter: { language: 'c', filename: 'a.c', content } }));
    expect(tabs[0]!.typingProof.recordTemplateInjection).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ templateName: 'tcclass/week-1/q1', filename: 'a.c', content })
    );
  });

  it('replaces only the statement of a problem whose tab is already open, and adds a tab for a new problem', async () => {
    const { tabs, createTab, problemPanel, open } = setup(['q1.c']);
    ClassProblemStore.save('q1.c', { problemId: 'q1', statement: '# old' });
    const starter = { language: 'c', filename: 'q1.c', content: '// new starter\n' };
    await open(packageOf({ problemId: 'q1', statement: '# new', starter }, { problemId: 'q2', statement: '# Q2' }));
    expect(createTab.mock.calls.map(([filename]) => filename)).toEqual(['q2.c']);
    expect(tabs[0]!.typingProof.recordTemplateInjection).not.toHaveBeenCalled();
    expect(ClassProblemStore.get('q1.c')?.statement).toBe('# new');
    expect(problemPanel.setProblem).toHaveBeenLastCalledWith('# new', undefined);
  });

  it('keeps the problem being written in front when a revision is loaded', async () => {
    const { problemPanel, open, activeFilename } = setup(['q1.c', 'q2.c'], 'q2.c');
    await open(packageOf({ problemId: 'q1', statement: '# Q1' }, { problemId: 'q2', statement: '# Q2 v2' }));
    expect(activeFilename()).toBe('q2.c');
    expect(problemPanel.setProblem).toHaveBeenLastCalledWith('# Q2 v2', undefined);
  });

  it('brings the first problem to the front when the active tab belongs to no problem', async () => {
    const { open, activeFilename } = setup(['memo.txt']);
    await open(packageOf({ problemId: 'q1', statement: '# Q1' }));
    expect(activeFilename()).toBe('q1.c');
  });
});
