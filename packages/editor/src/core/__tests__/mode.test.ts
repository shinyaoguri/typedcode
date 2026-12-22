import { describe, expect, it } from 'vitest';
import {
  ALL_EDITOR_MODES,
  capabilitiesFor,
  capabilitiesWithPolicy,
  instanceGuardName,
  MODE_CAPABILITIES,
  resolveEditorLocation,
  resolveRoute,
  type EditorMode,
} from '../mode.js';

describe('resolveEditorLocation for the entry URLs', () => {
  it.each([
    ['/', 'casual', ''],
    ['/casual', 'casual', ''],
    ['/class', 'class', '-class'],
    ['/assignment', 'assignment', '-assignment'],
    ['/exam', 'exam', '-exam'],
  ])('opens %s in %s with the namespace it has always had (%j)', (path, mode, namespace) => {
    expect(resolveEditorLocation(path)).toEqual({
      mode,
      namespace,
      classWorkspace: null,
      examWorkspace: null,
      entryPrefix: '',
    });
  });

  it('is case-insensitive on the segment and tolerates leading slashes', () => {
    expect(resolveEditorLocation('/EXAM')?.mode).toBe('exam');
    expect(resolveEditorLocation('//exam')?.mode).toBe('exam');
  });

  it('does not treat a substring match as the mode (examples is not exam)', () => {
    expect(resolveEditorLocation('/examples')).toBeNull();
  });
});

describe('resolveEditorLocation for a class workspace (#646)', () => {
  it('binds the proof mode to the policy in the URL: class with screenshots, assignment without', () => {
    expect(resolveEditorLocation('/w/class/week-1/classroom')?.mode).toBe('class');
    expect(resolveEditorLocation('/w/class/week-1/take-home')?.mode).toBe('assignment');
    expect(resolveEditorLocation('/w/class/week-1/custom-100')?.mode).toBe('class');
    expect(resolveEditorLocation('/w/class/week-1/custom-011')?.mode).toBe('assignment');
  });

  it('routes a broken workspace URL to not-found instead of recording into another workspace', () => {
    for (const path of ['/w', '/w/class/week-1', '/w/class/week-1/unknown', '/w/class/%E0%A4%A/classroom']) {
      expect(resolveRoute(path)).toBe('not-found');
    }
  });
});

describe('resolveEditorLocation for an exam workspace (#889)', () => {
  it('always records as exam, whatever the examId and variant are called', () => {
    for (const path of ['/w/exam/midterm', '/w/exam/midterm/B', '/w/exam/class/take-home']) {
      expect(resolveEditorLocation(path)?.mode).toBe('exam');
      expect(resolveEditorLocation(path)?.classWorkspace).toBeNull();
    }
  });

  it('routes a broken exam workspace URL to not-found instead of recording into another workspace', () => {
    for (const path of ['/w/exam', '/w/exam//B', '/w/exam/midterm/B/x', '/w/exam/%E0%A4%A']) {
      expect(resolveRoute(path)).toBe('not-found');
    }
  });
});

describe('resolveEditorLocation under the SEB entry (#1049)', () => {
  const withoutPrefix = (path: string) => ({ ...resolveEditorLocation(path)!, entryPrefix: '/seb' });

  it.each([
    '/casual',
    '/class',
    '/assignment',
    '/exam',
    '/w/class/week-1/take-home',
    '/w/exam/midterm/B',
    '/w/exam/seb',
  ])('opens /seb%s in the same mode, workspace and storage namespace as the URL without the prefix', (path) => {
    expect(resolveEditorLocation(`/seb${path}`)).toEqual(withoutPrefix(path));
  });

  it('opens /seb and /seb/ as the practice editor, like /', () => {
    for (const path of ['/seb', '/seb/']) expect(resolveEditorLocation(path)).toEqual(withoutPrefix('/'));
  });

  it('routes a broken URL below the prefix to not-found, like the same URL without the prefix', () => {
    for (const path of ['/seb/exsm', '/seb/w/class/week-1', '/seb/w/exam', '/seb/seb/casual']) {
      expect(resolveRoute(path), path).toBe('not-found');
    }
  });

  it('routes a look-alike of the prefix to not-found, where the require-corp header rule would not match', () => {
    for (const path of ['/sebx', '/sebx/casual', '/seb-probe', '/SEB/casual', '//seb/casual']) {
      expect(resolveRoute(path), path).toBe('not-found');
    }
  });
});

describe('instanceGuardName', () => {
  const nameOf = (path: string): string => instanceGuardName(resolveEditorLocation(path)!);

  it('keeps the mode id for the entry URLs so it competes with tabs opened by an older version', () => {
    expect(['/', '/class', '/assignment', '/exam'].map(nameOf)).toEqual(['casual', 'class', 'assignment', 'exam']);
  });

  it('competes for the same name with and without the SEB prefix, because both open the same storage', () => {
    for (const path of ['/casual', '/exam', '/w/class/week-1/classroom', '/w/exam/midterm']) {
      expect(nameOf(`/seb${path}`)).toBe(nameOf(path));
    }
  });

  it('gives each workspace its own name so only the same workspace counts as a duplicate', () => {
    const names = [
      '/class',
      '/w/class/week-1/classroom',
      '/w/class/week-1/take-home',
      '/w/class/week-2/classroom',
      '/exam',
      '/w/exam/week-1',
      '/w/exam/week-1/classroom',
      '/w/exam/week-2',
    ].map(nameOf);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('resolveRoute', () => {
  it('routes the bare root path straight to the casual editor', () => {
    expect(resolveRoute('/')).toBe('casual');
  });

  it('routes an empty path straight to the casual editor', () => {
    expect(resolveRoute('')).toBe('casual');
  });

  it('routes an unknown/typo path to not-found instead of silently casual', () => {
    expect(resolveRoute('/exsm')).toBe('not-found');
    expect(resolveRoute('/playground')).toBe('not-found');
  });

  it('keeps /casual as a compatible entry to the casual editor', () => {
    expect(resolveRoute('/casual')).toBe('casual');
  });

  it('routes each editor mode path to its mode', () => {
    expect(resolveRoute('/class')).toBe('class');
    expect(resolveRoute('/assignment')).toBe('assignment');
    expect(resolveRoute('/exam')).toBe('exam');
  });

  it('uses only the first path segment', () => {
    expect(resolveRoute('/exam/problem-1')).toBe('exam');
  });
});

describe('capabilitiesFor', () => {
  it('grants exam the sealed-problem capability', () => {
    expect(capabilitiesFor('exam').sealedProblem).toBe(true);
  });

  it('denies casual the sealed-problem capability', () => {
    expect(capabilitiesFor('casual').sealedProblem).toBe(false);
  });

  it('disables screenshots for assignment (take-home privacy)', () => {
    expect(capabilitiesFor('assignment').screenshots).toBe(false);
  });

  it('gives the run files (#705) to casual only, also when a class package policy overrides the capabilities', () => {
    expect(ALL_EDITOR_MODES.filter((m) => capabilitiesFor(m).runFiles)).toEqual(['casual']);
    const policy = { screenshots: true, fullscreenTracking: true, preExportBestEffort: true };
    expect(ALL_EDITOR_MODES.filter((m) => capabilitiesWithPolicy(m, policy).runFiles)).toEqual(['casual']);
  });

  it('gives the program sources (#713) to casual only, also when a class package policy overrides the capabilities', () => {
    expect(ALL_EDITOR_MODES.filter((m) => capabilitiesFor(m).programSources)).toEqual(['casual']);
    const policy = { screenshots: true, fullscreenTracking: true, preExportBestEffort: true };
    expect(ALL_EDITOR_MODES.filter((m) => capabilitiesWithPolicy(m, policy).programSources)).toEqual(['casual']);
  });

  it('gives the p5.js sketches (#1295) to casual only, also when a class package policy overrides the capabilities', () => {
    const policy = { screenshots: true, fullscreenTracking: true, preExportBestEffort: true };
    expect(ALL_EDITOR_MODES.filter((m) => capabilitiesFor(m).sketch)).toEqual(['casual']);
    expect(ALL_EDITOR_MODES.filter((m) => capabilitiesWithPolicy(m, policy).sketch)).toEqual(['casual']);
  });

  it('keeps assignment like casual but with screenshots, run files, program sources and sketches off and a problem panel (ADR-0015)', () => {
    const casual = capabilitiesFor('casual');
    const assignment = capabilitiesFor('assignment');
    expect(assignment).toEqual({
      ...casual,
      screenshots: false,
      problemPanel: true,
      runFiles: false,
      programSources: false,
      sketch: false,
    });
  });

  it('lets class and assignment load an unsealed problem (problemPanel without a seal)', () => {
    for (const mode of ['class', 'assignment'] as const) {
      const caps = capabilitiesFor(mode);
      expect(caps.problemPanel).toBe(true);
      expect(caps.sealedProblem).toBe(false);
    }
  });

  it('gives class the problem panel without the sealed-problem crypto (ADR-0014)', () => {
    const cls = capabilitiesFor('class');
    expect(cls.problemPanel).toBe(true);
    expect(cls.sealedProblem).toBe(false);
  });

  it('tracks fullscreen passively for class (no request banner)', () => {
    const cls = capabilitiesFor('class');
    expect(cls.fullscreenTracking).toBe(true);
    expect(cls.fullscreenBanner).toBe(false);
  });

  it('shows the fullscreen request banner only for exam', () => {
    const withBanner = ALL_EDITOR_MODES.filter((m) => capabilitiesFor(m).fullscreenBanner);
    expect(withBanner).toEqual(['exam']);
  });

  it('does not prompt screen-share at start for casual (opt-in via banner)', () => {
    expect(capabilitiesFor('casual').promptScreenShareAtStart).toBe(false);
    expect(capabilitiesFor('casual').screenshots).toBe(true);
  });

  it('prompts screen-share at start for the proctored modes (class, exam)', () => {
    const prompts = ALL_EDITOR_MODES.filter((m) => capabilitiesFor(m).promptScreenShareAtStart);
    expect(prompts).toEqual(['class', 'exam']);
  });

  it('keeps tabs unlocked for class (looser than exam)', () => {
    expect(capabilitiesFor('class').tabLock).toBe(false);
  });

  it('enables best-effort pre-export for the proctored in-room modes (class, exam)', () => {
    const withBestEffort = ALL_EDITOR_MODES.filter((m) => capabilitiesFor(m).preExportBestEffort);
    expect(withBestEffort).toEqual(['class', 'exam']);
  });
});

describe('mode model invariants', () => {
  it('lists exactly the four known modes', () => {
    expect(ALL_EDITOR_MODES).toEqual(['casual', 'class', 'assignment', 'exam']);
  });

  it('defines capabilities for every mode', () => {
    for (const mode of ALL_EDITOR_MODES) {
      expect(MODE_CAPABILITIES[mode as EditorMode]).toBeDefined();
    }
  });
});
