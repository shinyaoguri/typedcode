// @vitest-environment happy-dom
/**
 * 問題キャッシュの教材の対応 (ADR-0715 / #1257)。教材は問題 ID で持ち、タブは ID で問題に結び付ける。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classProblemMaterialsKey, setStorageNamespace } from '../../core/storageKeys.js';
import { workspaceNamespace } from '../../core/workspace.js';
import { ClassProblemStore } from '../ClassProblemStore.js';

const WORKSPACE = workspaceNamespace('class', 'week-5', 'classroom');
const material = (problemId: string, path: string, sha: string) => ({
  problemId,
  path,
  size: 3,
  sha256: sha.repeat(64),
});
const paths = (problemId: string) => ClassProblemStore.materialsOf(problemId).map(({ path }) => path);

beforeEach(() => {
  localStorage.clear();
  setStorageNamespace(WORKSPACE);
});

afterEach(() => {
  setStorageNamespace('');
  localStorage.clear();
});

describe('ClassProblemStore materials (ADR-0715)', () => {
  it('replaces the materials of the loaded problems and keeps those of the others', () => {
    ClassProblemStore.replaceMaterials(['p1', 'p2'], [material('p1', 'a.txt', 'a'), material('p2', 'b.txt', 'b')]);

    ClassProblemStore.replaceMaterials(['p1'], [material('p1', 'c.txt', 'c')]);

    expect([paths('p1'), paths('p2')]).toEqual([['c.txt'], ['b.txt']]);
  });

  it('does not touch the storage when a package without materials is loaded', () => {
    ClassProblemStore.replaceMaterials(['p1'], []);
    expect(localStorage.getItem(classProblemMaterialsKey())).toBeNull();
  });

  it('finds the materials of a renamed tab by the tab id', () => {
    ClassProblemStore.replaceMaterials(['p1'], [material('p1', 'a.txt', 'a')]);
    ClassProblemStore.save('p1.c', { problemId: 'p1', statement: '# 1' });
    ClassProblemStore.bindTab('tab-1', 'p1');

    expect(paths('p1')).toEqual(['a.txt']);
    expect(ClassProblemStore.materialsOfTab({ id: 'tab-1', filename: 'renamed.c' })).toHaveLength(1);
    expect(ClassProblemStore.materialsOfTab({ id: 'tab-2', filename: 'other.c' })).toEqual([]);
  });

  it('names the problem of a tab the way it finds its materials: by the tab id first, else by the filename (#1258)', () => {
    ClassProblemStore.save('p1.c', { problemId: 'p1', statement: '# 1' });
    ClassProblemStore.save('p2.c', { problemId: 'p2', statement: '# 2' });
    ClassProblemStore.bindTab('tab-1', 'p1');

    expect([
      ClassProblemStore.problemOfTab({ id: 'tab-1', filename: 'p2.c' }),
      ClassProblemStore.problemOfTab({ id: 'tab-2', filename: 'p2.c' }),
      ClassProblemStore.problemOfTab({ id: 'tab-3', filename: 'free.c' }),
    ]).toEqual(['p1', 'p2', null]);
  });

  it('keeps the materials of each workspace apart', () => {
    ClassProblemStore.replaceMaterials(['p1'], [material('p1', 'a.txt', 'a')]);
    setStorageNamespace(workspaceNamespace('class', 'week-6', 'classroom'));
    expect(paths('p1')).toEqual([]);
  });

  it('passes none of the materials of a problem when a stored one breaks the package rules', () => {
    localStorage.setItem(
      classProblemMaterialsKey(),
      JSON.stringify({
        problems: {
          p1: [
            { path: 'a.txt', size: 3, sha256: 'a'.repeat(64) },
            { path: '/etc/passwd', size: 3, sha256: 'b'.repeat(64) },
          ],
        },
        tabs: {},
      })
    );
    expect(paths('p1')).toEqual([]);
  });
});
