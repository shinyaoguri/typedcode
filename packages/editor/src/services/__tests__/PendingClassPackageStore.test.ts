// @vitest-environment happy-dom
import type { ClassPackage } from '@typedcode/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pendingClassPackageKey, setStorageNamespace } from '../../core/storageKeys.js';
import { workspaceNamespace } from '../../core/workspace.js';
import { PendingClassPackageStore } from '../PendingClassPackageStore.js';

const WEEK_1 = workspaceNamespace('class', 'week-1', 'classroom');
const WEEK_2 = workspaceNamespace('class', 'week-2', 'classroom');

const PKG: ClassPackage = {
  schema: 'tcclass/1',
  classId: 'week-1',
  allowed: { languages: ['c'] },
  bundle: { schema: 'tcexam-exam/1', problems: [{ problemId: 'q1', statement: '# Q1' }] },
};

describe('PendingClassPackageStore', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
    setStorageNamespace('');
  });

  it('hands the package only to the workspace it was written for', () => {
    expect(PendingClassPackageStore.put(WEEK_1, { package: PKG, materials: [] })).toBe(true);
    expect(PendingClassPackageStore.get()).toBeNull();
    setStorageNamespace(WEEK_2);
    expect(PendingClassPackageStore.get()).toBeNull();
    setStorageNamespace(WEEK_1);
    expect(PendingClassPackageStore.get()?.package).toMatchObject({ classId: 'week-1' });
  });

  it('reports that the package was not written when the storage is full', () => {
    vi.stubGlobal('sessionStorage', {
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
      clear: () => undefined,
    });
    expect(PendingClassPackageStore.put(WEEK_1, { package: PKG, materials: [] })).toBe(false);
  });

  it('hands over which material belongs to which problem along with the package (ADR-0715)', () => {
    const materials = [{ problemId: 'q1', path: 'input.txt', size: 3, sha256: 'a'.repeat(64) }];
    PendingClassPackageStore.put(WEEK_1, { package: PKG, materials });
    setStorageNamespace(WEEK_1);
    expect(PendingClassPackageStore.get()).toEqual({ package: PKG, materials });
  });

  it('hands over nothing when the materials it carries do not follow the package rules (ADR-0715)', () => {
    const materials = [{ problemId: 'q1', path: '../input.txt', size: 3, sha256: 'a'.repeat(64) }];
    PendingClassPackageStore.put(WEEK_1, { package: PKG, materials });
    setStorageNamespace(WEEK_1);
    expect(PendingClassPackageStore.get()).toBeNull();
  });

  it('ignores a broken value instead of failing the boot', () => {
    sessionStorage.setItem(pendingClassPackageKey(), '{broken');
    expect(PendingClassPackageStore.get()).toBeNull();
  });
});
