// @vitest-environment happy-dom
/**
 * 配布物の作業スペースを開く経路 (#646)。
 *
 * - 移動: 保存できたときだけ離れ、できなければいまのページに残す (書いたものを失わせない)
 * - 改訂版: 既にあるファイル名のタブは作り直さず、問題文だけ差し替える
 * - 教材 (ADR-0715 / #1257): 中身を移動先の IndexedDB へ書き終えてから移る。改訂版は教材だけ差し替え、記録しない
 */

import {
  CLASS_POLICY_PRESETS,
  type ClassPackage,
  type ClassPackageWithMaterials,
  type ExamBundleProblem,
} from '@typedcode/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntryPrefix } from '../../core/entryPrefix.js';
import { setStorageNamespace } from '../../core/storageKeys.js';
import { classWorkspaceFor } from '../../core/workspace.js';
import type { ClassMaterialRef, ClassProblems } from '../../services/classMaterials.js';
import { ClassProblemStore } from '../../services/ClassProblemStore.js';
import { PendingClassPackageStore } from '../../services/PendingClassPackageStore.js';
import { ClassMaterialIndexError, moveToClassWorkspace, openClassProblems } from '../classWorkspace.js';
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

/** 教材入りの配布物 (`tcclass/2` を読んだもの)。中身と SHA-256 の一致は読み手 (shared) が確かめ済みとして扱う */
function withMaterials(pkg: ClassPackage, ...materials: [problemId: string, path: string, text: string][]) {
  return {
    ...pkg,
    schema: 'tcclass/2',
    materials: materials.map(([problemId, path, text]) => ({
      problemId,
      path,
      bytes: new TextEncoder().encode(text),
      sha256: text.charCodeAt(0).toString(16).padStart(2, '0').repeat(32),
    })),
  } satisfies ClassPackageWithMaterials;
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
    options: {
      outcome?: object;
      recorded?: boolean;
      pending?: number[];
      entryPrefix?: EntryPrefix;
      pkg?: ClassPackage | ClassPackageWithMaterials;
      storeFails?: boolean;
    } = {}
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
      storeMaterials: vi.fn(async (namespace: string, contents: readonly { sha256: string }[]) => {
        calls.push(`store:${namespace}:${contents.map(({ sha256 }) => sha256.slice(0, 2)).join(',')}`);
        if (options.storeFails) throw new DOMException('full', 'QuotaExceededError');
      }),
    };
    const move = () =>
      moveToClassWorkspace(
        ctx as never,
        options.pkg ?? packageOf({ problemId: 'q1', statement: '# Q1' }),
        WORKSPACE,
        deps
      );
    const delivered = (): ClassProblems | null => {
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
    expect(delivered()?.package.policy).toEqual(takeHome);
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

  it('writes the materials to the workspace before it leaves, and hands over only which material belongs to which problem', async () => {
    const pkg = withMaterials(packageOf({ problemId: 'q1', statement: '# Q1' }), ['q1', 'input.txt', '10\n']);
    const { calls, move, delivered } = setup({ pkg });

    expect(await move()).toBe(true);

    expect(calls).toEqual([
      `store:${WORKSPACE.namespace}:31`,
      'wait:0',
      'flush',
      'navigate:/w/class/week-1/take-home:true',
    ]);
    expect(delivered()).toEqual({
      package: { ...packageOf({ problemId: 'q1', statement: '# Q1' }), policy: takeHome },
      materials: [{ problemId: 'q1', path: 'input.txt', size: 3, sha256: '31'.repeat(32) }],
    });
  });

  it('stays on the page with the reason when the materials cannot be written to the workspace', async () => {
    const pkg = withMaterials(packageOf({ problemId: 'q1', statement: '# Q1' }), ['q1', 'input.txt', '10\n']);
    const { ctx, deps, move, delivered } = setup({ pkg, storeFails: true });

    expect(await move()).toBe(false);

    expect(ctx.tabManager.flushToIndexedDB).not.toHaveBeenCalled();
    expect(deps.navigate).not.toHaveBeenCalled();
    expect(deps.notify).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'class-materials-save-failed');
    expect(delivered()).toBeNull();
  });

  it('writes nothing to the materials database for a package without materials', async () => {
    const { deps, move } = setup();
    await move();
    expect(deps.storeMaterials).not.toHaveBeenCalled();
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
    const open = (pkg: ClassPackage, materials: ClassMaterialRef[] = []) =>
      openClassProblems({ tabManager, problemPanel } as never, { package: pkg, materials });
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

  describe('with materials (ADR-0715)', () => {
    const ref = (problemId: string, path: string, sha: string): ClassMaterialRef => ({
      problemId,
      path,
      size: 3,
      sha256: sha.repeat(64),
    });

    it('binds each opened tab to its problem by the tab id', async () => {
      const { tabs, open } = setup();
      await open(packageOf({ problemId: 'q1', statement: '# Q1' }, { problemId: 'q2', statement: '# Q2' }), [
        ref('q1', 'input.txt', 'a'),
      ]);
      expect(tabs.map((tab) => [tab.id, ClassProblemStore.problemIdOfTab(tab.id)])).toEqual([
        ['q1.c', 'q1'],
        ['q2.c', 'q2'],
      ]);
      expect(ClassProblemStore.materialsOf('q1')).toEqual([{ path: 'input.txt', size: 3, sha256: 'a'.repeat(64) }]);
      expect(ClassProblemStore.materialsOf('q2')).toEqual([]);
    });

    it('replaces the materials of a revision without creating a tab or recording anything', async () => {
      const { tabs, createTab, open } = setup();
      const starter = { language: 'c', filename: 'q1.c', content: 'int main(void) {}\n' };
      await open(packageOf({ problemId: 'q1', statement: '# Q1', starter }), [ref('q1', 'input.txt', 'a')]);
      const injection = tabs[0]!.typingProof.recordTemplateInjection;
      expect(injection).toHaveBeenCalledOnce();

      await open(packageOf({ problemId: 'q1', statement: '# Q1 v2', starter }), [
        ref('q1', 'input.txt', 'b'),
        ref('q1', 'data/extra.txt', 'c'),
      ]);

      expect(createTab).toHaveBeenCalledOnce();
      expect(injection).toHaveBeenCalledOnce();
      expect(ClassProblemStore.materialsOf('q1').map(({ path, sha256 }) => [path, sha256[0]])).toEqual([
        ['input.txt', 'b'],
        ['data/extra.txt', 'c'],
      ]);
    });

    it('drops the materials of a problem whose revision has none', async () => {
      const { open } = setup();
      await open(packageOf({ problemId: 'q1', statement: '# Q1' }), [ref('q1', 'input.txt', 'a')]);
      await open(packageOf({ problemId: 'q1', statement: '# Q1 v2' }));
      expect(ClassProblemStore.materialsOf('q1')).toEqual([]);
    });

    it('records the same starter injection with or without materials', async () => {
      const starter = { language: 'c', filename: 'q1.c', content: 'int main(void) {}\n' };
      const pkg = packageOf({ problemId: 'q1', statement: '# Q1', starter });
      const plain = setup();
      await plain.open(pkg);
      localStorage.clear();
      const withMaterial = setup();
      await withMaterial.open(pkg, [ref('q1', 'input.txt', 'a')]);

      expect(withMaterial.tabs[0]!.typingProof.recordTemplateInjection.mock.calls).toEqual(
        plain.tabs[0]!.typingProof.recordTemplateInjection.mock.calls
      );
    });

    it('opens no tab when it cannot write which materials belong to which problem', async () => {
      const { createTab, open } = setup();
      vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError');
      });
      try {
        await expect(
          open(packageOf({ problemId: 'q1', statement: '# Q1' }), [ref('q1', 'input.txt', 'a')])
        ).rejects.toBeInstanceOf(ClassMaterialIndexError);
      } finally {
        vi.restoreAllMocks();
      }
      expect(createTab).not.toHaveBeenCalled();
    });
  });
});
