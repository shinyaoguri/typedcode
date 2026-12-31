import { CLASS_POLICY_PRESETS, type AnyClassPackage, type ClassPolicy } from '@typedcode/shared';
import { describe, expect, it } from 'vitest';
import { ALL_EDITOR_MODES, modeNamespace, resolveEditorLocation } from '../mode.js';
import {
  classPolicyFromName,
  classPolicyName,
  classWorkspaceFor,
  classWorkspaceFromPath,
  classWorkspacePath,
  examWorkspaceFor,
  examWorkspaceFromPath,
  examWorkspacePath,
  policyForPackage,
  settingsOfPackage,
  workspaceNamespace,
} from '../workspace.js';

const { classroom } = CLASS_POLICY_PRESETS;
const takeHome = CLASS_POLICY_PRESETS['take-home'];

/** 方針の 8 通りすべて */
const ALL_POLICIES: ClassPolicy[] = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => ({
  screenshots: (n & 4) !== 0,
  fullscreenTracking: (n & 2) !== 0,
  preExportBestEffort: (n & 1) !== 0,
}));

describe('workspaceNamespace', () => {
  it('names a class workspace by kind, encoded classId and policy', () => {
    expect(classWorkspaceFor('情報 A', classroom)?.namespace).toBe('-w:class:%E6%83%85%E5%A0%B1%20A:classroom');
  });

  it('separates two policies of the same classId', () => {
    expect(classWorkspaceFor('week-1', classroom)?.namespace).not.toBe(
      classWorkspaceFor('week-1', takeHome)?.namespace
    );
  });

  it('separates a class and an exam that share the same id', () => {
    expect(workspaceNamespace('class', 'week-1')).not.toBe(workspaceNamespace('exam', 'week-1'));
    expect(workspaceNamespace('class', 'week-1', 'classroom')).not.toBe(
      workspaceNamespace('exam', 'week-1', 'classroom')
    );
  });

  it('keeps an id that contains the separator from colliding with an id plus a qualifier', () => {
    expect(workspaceNamespace('class', 'a:classroom')).not.toBe(workspaceNamespace('class', 'a', 'classroom'));
  });

  it('never equals an entry namespace, even when the classId is the name of a mode', () => {
    const entries = ALL_EDITOR_MODES.map(modeNamespace);
    for (const id of ['casual', 'class', 'assignment', 'exam']) {
      expect(entries).not.toContain(workspaceNamespace('class', id, 'classroom'));
    }
  });
});

describe('class policy names', () => {
  it('names the two presets after the preset and the other policies after their three bits', () => {
    expect(ALL_POLICIES.map(classPolicyName)).toEqual([
      'take-home',
      'custom-001',
      'custom-010',
      'custom-011',
      'custom-100',
      'custom-101',
      'custom-110',
      'classroom',
    ]);
  });

  it('turns every name back into the same policy', () => {
    for (const policy of ALL_POLICIES) expect(classPolicyFromName(classPolicyName(policy))).toEqual(policy);
  });

  it('rejects the bit spelling of a preset, which would split one workspace into two', () => {
    expect(classPolicyFromName('custom-111')).toBeNull();
    expect(classPolicyFromName('custom-000')).toBeNull();
  });
});

describe('class workspace URL', () => {
  it('returns to the same workspace for ids that need escaping', () => {
    for (const id of ['week-1', 'a/b', 'a:b', '100%', '%2F', '情報 A', '?q#h', '...']) {
      const workspace = classWorkspaceFor(id, takeHome)!;
      const { pathname } = new URL(classWorkspacePath(workspace, ''), 'https://typedcode.test');
      expect(classWorkspaceFromPath(pathname)).toEqual(workspace);
    }
  });

  it('accepts a trailing slash and any letter case except in the classId', () => {
    expect(classWorkspaceFromPath('/W/Class/Week-1/ClassRoom/')?.namespace).toBe('-w:class:Week-1:classroom');
  });

  it.each([
    ['a missing policy', '/w/class/week-1'],
    ['an empty classId', '/w/class//classroom'],
    ['an unknown kind', '/w/exam/week-1/classroom'],
    ['an unknown policy', '/w/class/week-1/custom-12'],
    ['an extra segment', '/w/class/week-1/classroom/x'],
    ['a broken percent escape', '/w/class/%zz/classroom'],
  ])('rejects %s', (_label, path) => {
    expect(classWorkspaceFromPath(path)).toBeNull();
  });

  it('refuses a classId that cannot survive a URL, instead of opening the workspace of another id', () => {
    for (const id of ['', '.', '..', '\ud800']) expect(classWorkspaceFor(id, classroom)).toBeNull();
  });
});

describe('typing aids of a class workspace (#1315)', () => {
  const assists = [0, 1, 2, 3, 4, 5, 6].map((n) => ({
    completion: (n & 4) !== 0,
    brackets: (n & 2) !== 0,
    indent: (n & 1) !== 0,
  }));

  it('returns to the same policy and typing aids from the URL, for every combination', () => {
    for (const policy of ALL_POLICIES) {
      for (const assist of assists) {
        const workspace = classWorkspaceFor('week-1', policy, { assist })!;
        expect(classWorkspaceFromPath(classWorkspacePath(workspace, ''))).toEqual(workspace);
        expect([workspace.policy, workspace.assist]).toEqual([policy, assist]);
      }
    }
  });

  it('names what is turned off after the policy', () => {
    const workspace = classWorkspaceFor('week-1', takeHome, {
      assist: { completion: false, brackets: true, indent: true },
    })!;
    expect(classWorkspacePath(workspace, '')).toBe('/w/class/week-1/take-home-assist-011');
    expect(workspace.namespace).toBe('-w:class:week-1:take-home-assist-011');
  });

  it('keeps the URL and the storage of a package that turns nothing off', () => {
    const before = classWorkspaceFor('week-1', takeHome);
    expect(before).toMatchObject({ settingsName: 'take-home', assist: null });
    const assist = { completion: true, brackets: true, indent: true };
    expect(classWorkspaceFor('week-1', takeHome, { assist })).toEqual(before);
  });

  it.each([
    'take-home-assist-111',
    'take-home-assist-01',
    'take-home-assist-012',
    'assist-011',
    'custom-000-assist-011',
  ])('refuses the settings %s, which no package leads to', (name) => {
    expect(classWorkspaceFromPath(`/w/class/week-1/${name}`)).toBeNull();
  });

  it('takes the typing aids and the SEB setting only from the package, not from the open workspace', () => {
    const pkg = { classId: 'week-1', allowed: { languages: ['c'] }, bundle: { schema: 'tcexam-exam/1', problems: [] } };
    const assist = { completion: true, brackets: false, indent: true };
    const seb = { configKeys: ['a'.repeat(64)] };
    expect([
      settingsOfPackage({ ...pkg, schema: 'tcclass/1' } as AnyClassPackage),
      settingsOfPackage({ ...pkg, schema: 'tcclass/3', assist } as AnyClassPackage),
      settingsOfPackage({ ...pkg, schema: 'tcclass/4', seb } as AnyClassPackage),
      settingsOfPackage({ ...pkg, schema: 'tcclass/4', seb, assist } as AnyClassPackage),
    ]).toEqual([
      { assist: null, seb: false },
      { assist, seb: false },
      { assist: null, seb: true },
      { assist, seb: true },
    ]);
  });
});

describe('Safe Exam Browser of a class workspace (#1051)', () => {
  it('returns to the same settings from the URL, with and without typing aids, for every policy', () => {
    for (const policy of ALL_POLICIES) {
      for (const assist of [null, { completion: false, brackets: true, indent: false }]) {
        const workspace = classWorkspaceFor('week-1', policy, { assist, seb: true })!;
        expect(classWorkspaceFromPath(classWorkspacePath(workspace, ''))).toEqual(workspace);
        expect([workspace.policy, workspace.assist, workspace.seb]).toEqual([policy, assist, true]);
      }
    }
  });

  it('is named last, and is a different workspace from the one without it', () => {
    const assist = { completion: false, brackets: true, indent: true };
    const workspace = classWorkspaceFor('week-1', takeHome, { assist, seb: true })!;
    expect(classWorkspacePath(workspace, '/seb')).toBe('/seb/w/class/week-1/take-home-assist-011-seb');
    expect(workspace.namespace).not.toBe(classWorkspaceFor('week-1', takeHome, { assist })?.namespace);
    expect(classWorkspaceFor('week-1', takeHome, { seb: true })?.settingsName).toBe('take-home-seb');
  });

  it('keeps the URL and the storage of a package that does not ask for it', () => {
    expect(classWorkspaceFor('week-1', takeHome)).toMatchObject({
      settingsName: 'take-home',
      seb: false,
      namespace: '-w:class:week-1:take-home',
    });
  });

  it.each(['seb', '-seb', 'take-home-seb-seb', 'take-home-seb-assist-011', 'take-home-assist-111-seb'])(
    'refuses the settings %s, which no package leads to',
    (name) => {
      expect(classWorkspaceFromPath(`/w/class/week-1/${name}`)).toBeNull();
    }
  );
});

describe('exam workspace (#889)', () => {
  it('separates the variants of an exam from each other and from the exam without a variant', () => {
    const namespaces = [null, 'A', 'B'].map((variant) => examWorkspaceFor('midterm', variant)?.namespace);
    expect(namespaces).toEqual(['-w:exam:midterm', '-w:exam:midterm:A', '-w:exam:midterm:B']);
  });

  it('keeps an examId that contains the separators from colliding with an examId plus a variant', () => {
    expect(examWorkspaceFor('midterm:A', null)?.namespace).not.toBe(examWorkspaceFor('midterm', 'A')?.namespace);
    expect(examWorkspaceFor('midterm/A', null)?.namespace).not.toBe(examWorkspaceFor('midterm', 'A')?.namespace);
  });

  it('separates a .tcclass and a .tcexam of the same id, even when the variant is the name of a policy', () => {
    const classNamespaces = ALL_POLICIES.map((policy) => classWorkspaceFor('week-1', policy)!.namespace);
    for (const variant of [null, ...ALL_POLICIES.map(classPolicyName)]) {
      expect(classNamespaces).not.toContain(examWorkspaceFor('week-1', variant)!.namespace);
    }
  });

  it('never opens a class workspace from an exam URL, nor the other way round', () => {
    expect(classWorkspaceFromPath('/w/exam/week-1/classroom')).toBeNull();
    expect(examWorkspaceFromPath('/w/class/week-1/classroom')).toBeNull();
  });

  it('returns to the same workspace for ids and variants that need escaping', () => {
    const names = ['midterm', 'a/b', 'a:b', '100%', '%2F', '情報 A', '?q#h', '...'];
    for (const examId of names) {
      for (const variant of [null, ...names]) {
        const workspace = examWorkspaceFor(examId, variant)!;
        const { pathname } = new URL(examWorkspacePath(workspace, ''), 'https://typedcode.test');
        expect(examWorkspaceFromPath(pathname)).toEqual(workspace);
      }
    }
  });

  it('accepts a trailing slash and any letter case except in the examId and the variant', () => {
    expect(examWorkspaceFromPath('/W/Exam/Midterm/B/')?.namespace).toBe('-w:exam:Midterm:B');
    expect(examWorkspaceFromPath('/w/exam/Midterm/')?.namespace).toBe('-w:exam:Midterm');
  });

  it.each([
    ['a missing examId', '/w/exam'],
    ['an empty examId', '/w/exam//B'],
    ['an empty variant', '/w/exam/midterm//'],
    ['an extra segment', '/w/exam/midterm/B/x'],
    ['a broken percent escape in the examId', '/w/exam/%zz'],
    ['a broken percent escape in the variant', '/w/exam/midterm/%zz'],
  ])('rejects %s', (_label, path) => {
    expect(examWorkspaceFromPath(path)).toBeNull();
  });

  it('refuses an examId or variant that cannot survive a URL, instead of opening another workspace', () => {
    for (const name of ['', '.', '..', '\ud800']) {
      expect(examWorkspaceFor(name, null)).toBeNull();
      expect(examWorkspaceFor('midterm', name)).toBeNull();
    }
  });
});

describe('workspace URL under the SEB entry (#1049)', () => {
  const locationOf = (path: string) => resolveEditorLocation(new URL(path, 'https://typedcode.test').pathname);

  it('returns to the same workspace and keeps the prefix, for ids that need escaping', () => {
    for (const id of ['week-1', 'a/b', '%2F', '情報 A', 'seb', '...']) {
      const classWorkspace = classWorkspaceFor(id, takeHome)!;
      expect(locationOf(classWorkspacePath(classWorkspace, '/seb'))).toMatchObject({
        classWorkspace,
        entryPrefix: '/seb',
      });
      const examWorkspace = examWorkspaceFor(id, 'B')!;
      expect(locationOf(examWorkspacePath(examWorkspace, '/seb'))).toMatchObject({
        examWorkspace,
        entryPrefix: '/seb',
      });
    }
  });
});

describe('policyForPackage', () => {
  it('uses the policy of the package wherever it is loaded', () => {
    expect(policyForPackage(takeHome, { mode: 'class', classWorkspace: null })).toEqual(takeHome);
  });

  it('treats a package without a policy as take-home when it is loaded from practice', () => {
    expect(policyForPackage(undefined, { mode: 'casual', classWorkspace: null })).toEqual(takeHome);
  });

  it('gives a package without a policy the policy of the /class or /assignment entry', () => {
    expect(policyForPackage(undefined, { mode: 'class', classWorkspace: null })).toEqual(classroom);
    expect(policyForPackage(undefined, { mode: 'assignment', classWorkspace: null })).toEqual(takeHome);
  });

  it('keeps the policy of the open workspace for a package without a policy', () => {
    const custom: ClassPolicy = { screenshots: true, fullscreenTracking: false, preExportBestEffort: false };
    const classWorkspace = classWorkspaceFor('week-1', custom);
    expect(policyForPackage(undefined, { mode: 'class', classWorkspace })).toEqual(custom);
  });
});
