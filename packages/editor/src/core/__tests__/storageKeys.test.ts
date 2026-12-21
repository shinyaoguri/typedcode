import { describe, expect, it } from 'vitest';
import { ALL_EDITOR_MODES, modeNamespace } from '../mode.js';
import { workspaceNamespace } from '../workspace.js';
import {
  examPackagesKey,
  modeLocalStorageKeys,
  modeSessionStorageKeys,
  pendingClassPackageKey,
  pendingExamPackageKey,
  sessionActiveKey,
  sessionDbName,
  classMaterialsDbName,
  setStorageNamespace,
  tabsKey,
} from '../storageKeys.js';

describe('storage namespace for casual', () => {
  it('keeps legacy un-suffixed names so existing sessions migrate for free', () => {
    setStorageNamespace('');
    expect(sessionDbName()).toBe('typedcode-session');
    expect(tabsKey()).toBe('typedcode-tabs');
    expect(sessionActiveKey()).toBe('typedcode-session-active');
    expect(examPackagesKey()).toBe('typedcode-exam-packages');
  });
});

describe('storage namespace for exam', () => {
  it('suffixes every key with -exam', () => {
    setStorageNamespace('-exam');
    expect(sessionDbName()).toBe('typedcode-session-exam');
    expect(tabsKey()).toBe('typedcode-tabs-exam');
    expect(sessionActiveKey()).toBe('typedcode-session-active-exam');
    expect(examPackagesKey()).toBe('typedcode-exam-packages-exam');
  });
});

describe('storage namespace for class and assignment', () => {
  it('suffixes the session db name with -class', () => {
    setStorageNamespace('-class');
    expect(sessionDbName()).toBe('typedcode-session-class');
  });

  it('suffixes the session db name with -assignment', () => {
    setStorageNamespace('-assignment');
    expect(sessionDbName()).toBe('typedcode-session-assignment');
  });
});

describe('setStorageNamespace is the single switch that re-points every getter', () => {
  it('re-evaluates getters after the namespace changes (no module-load capture)', () => {
    setStorageNamespace('-exam');
    expect(tabsKey()).toBe('typedcode-tabs-exam');
    setStorageNamespace('');
    expect(tabsKey()).toBe('typedcode-tabs');
  });
});

describe('storage namespace for a workspace (#646 / #889)', () => {
  const workspace = workspaceNamespace('class', 'week-1', 'classroom');

  it.each([
    ['class', workspace],
    ['exam', workspaceNamespace('exam', 'midterm', 'B')],
  ])('gives every key that the reset removes a name of its own in a %s workspace, shared with no entry', (_, ns) => {
    setStorageNamespace(ns);
    const keys = [sessionDbName(), classMaterialsDbName(), ...modeLocalStorageKeys(), ...modeSessionStorageKeys()];
    for (const mode of ALL_EDITOR_MODES) {
      setStorageNamespace(modeNamespace(mode));
      const entryKeys = [
        sessionDbName(),
        classMaterialsDbName(),
        ...modeLocalStorageKeys(),
        ...modeSessionStorageKeys(),
      ];
      expect(keys.filter((key) => entryKeys.includes(key))).toEqual([]);
    }
  });

  it('names a key of another namespace without switching the current one', () => {
    setStorageNamespace('');
    expect(pendingClassPackageKey(workspace)).toBe('typedcode-pending-class-package-w:class:week-1:classroom');
    expect(pendingClassPackageKey()).toBe('typedcode-pending-class-package');
    expect(pendingExamPackageKey(workspaceNamespace('exam', 'midterm'))).toBe(
      'typedcode-pending-exam-package-w:exam:midterm'
    );
  });
});

describe('keys that the reset removes (modeLocalStorageKeys / modeSessionStorageKeys)', () => {
  it('lists only the current mode keys for casual (un-suffixed)', () => {
    setStorageNamespace('');
    expect(modeLocalStorageKeys()).toEqual([
      'typedcode-exam-packages',
      'typedcode-class-problems',
      'typedcode-class-problem-materials',
      'typedcode-class-policy',
      'typedcode-run-args',
      'typedcode-program-sources',
    ]);
    expect(modeSessionStorageKeys()).toEqual([
      'typedcode-tabs',
      'typedcode-session-active',
      'typedcode-pending-class-package',
      'typedcode-pending-exam-package',
    ]);
  });

  it('lists only the suffixed keys for the current mode and none of the other modes', () => {
    setStorageNamespace('-assignment');
    expect(modeLocalStorageKeys()).toEqual([
      'typedcode-exam-packages-assignment',
      'typedcode-class-problems-assignment',
      'typedcode-class-problem-materials-assignment',
      'typedcode-class-policy-assignment',
      'typedcode-run-args-assignment',
      'typedcode-program-sources-assignment',
    ]);
    expect(modeSessionStorageKeys()).toEqual([
      'typedcode-tabs-assignment',
      'typedcode-session-active-assignment',
      'typedcode-pending-class-package-assignment',
      'typedcode-pending-exam-package-assignment',
    ]);
  });

  it('never includes the mode-independent keys (terms, locale, theme)', () => {
    for (const mode of ['casual', 'class', 'assignment', 'exam'] as const) {
      setStorageNamespace(modeNamespace(mode));
      const all = [...modeLocalStorageKeys(), ...modeSessionStorageKeys()];
      expect(all).not.toContain('typedcode-terms-accepted');
      expect(all).not.toContain('typedcode-locale');
      expect(all).not.toContain('typedcode-theme');
    }
  });
});
