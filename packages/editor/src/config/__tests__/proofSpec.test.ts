// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import {
  decideNewTabProofSpec,
  isExamPackageV2Enabled,
  isLegacyWritingEnabled,
  parseProofSpecOverride,
  recordsFindReplace,
  recordsSebEvidence,
  resolveExamTokenSpec,
  resolveNewTabProofSpec,
} from '../proofSpec.js';

describe('decideNewTabProofSpec', () => {
  it('defaults to typing-proof@2 when nothing overrides it (#1386)', () => {
    expect(decideNewTabProofSpec({ devOverride: null })).toBe('typing-proof@2');
  });

  it('uses the dev override for a non-exam tab', () => {
    expect(decideNewTabProofSpec({ devOverride: 'legacy' })).toBe('legacy');
  });

  it('lets an exam-package@1 package force typing-proof@1 even when the dev override says legacy', () => {
    expect(decideNewTabProofSpec({ examPackageFormat: 'exam-package@1', devOverride: 'legacy' })).toBe(
      'typing-proof@1'
    );
  });

  it.each([null, 'typing-proof@2'] as const)(
    'keeps an exam-package@1 tab on typing-proof@1 while other new tabs are typing-proof@2 (dev override: %s)',
    (devOverride) => {
      expect(decideNewTabProofSpec({ examPackageFormat: 'exam-package@1', devOverride })).toBe('typing-proof@1');
    }
  );

  it('records an exam-package@2 exam as typing-proof@2 whatever the dev override says (#1144)', () => {
    expect(decideNewTabProofSpec({ examPackageFormat: 'exam-package@2', devOverride: 'typing-proof@1' })).toBe(
      'typing-proof@2'
    );
  });

  it('lets a legacy package force legacy even when the dev override says typing-proof@1', () => {
    expect(decideNewTabProofSpec({ examPackageFormat: 'legacy', devOverride: 'typing-proof@1' })).toBe('legacy');
  });
});

describe('recordsFindReplace', () => {
  it('is true only for the spec whose edits carry the source of the replacement text', () => {
    expect((['legacy', 'typing-proof@1', 'typing-proof@2'] as const).filter(recordsFindReplace)).toEqual([
      'typing-proof@2',
    ]);
  });
});

describe('recordsSebEvidence (#1054)', () => {
  it('is true only for the spec that has the SEB events, which is also the spec of an exam-package@2 tab', () => {
    expect((['legacy', 'typing-proof@1', 'typing-proof@2'] as const).filter(recordsSebEvidence)).toEqual([
      'typing-proof@2',
    ]);
    expect(recordsSebEvidence(decideNewTabProofSpec({ examPackageFormat: 'exam-package@2', devOverride: null }))).toBe(
      true
    );
  });
});

describe('parseProofSpecOverride', () => {
  it('accepts only known spellings and ignores everything else', () => {
    expect(parseProofSpecOverride('typing-proof@1')).toBe('typing-proof@1');
    expect(parseProofSpecOverride('v1')).toBe('typing-proof@1');
    expect(parseProofSpecOverride('legacy')).toBe('legacy');
    expect(parseProofSpecOverride('typing-proof@2')).toBe('typing-proof@2');
    expect(parseProofSpecOverride('v2')).toBe('typing-proof@2');
    expect(parseProofSpecOverride('typing-proof@3')).toBeNull();
    expect(parseProofSpecOverride(null)).toBeNull();
  });
});

describe('resolveNewTabProofSpec (dev build)', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
    window.localStorage.removeItem('typedcode.dev.proofSpec');
  });

  it('reads the localStorage override', () => {
    window.localStorage.setItem('typedcode.dev.proofSpec', 'legacy');
    expect(resolveNewTabProofSpec()).toBe('legacy');
  });

  it('prefers the URL query over localStorage', () => {
    window.localStorage.setItem('typedcode.dev.proofSpec', 'legacy');
    window.history.replaceState(null, '', '/?tcProofSpec=typing-proof@1');
    expect(resolveNewTabProofSpec()).toBe('typing-proof@1');
  });

  it('creates typing-proof@1 tabs only while the URL asks for them (#1175)', () => {
    window.history.replaceState(null, '', '/casual?tcProofSpec=typing-proof@1');
    const overridden = resolveNewTabProofSpec();
    window.history.replaceState(null, '', '/casual');

    expect([overridden, resolveNewTabProofSpec()]).toEqual(['typing-proof@1', 'typing-proof@2']);
  });

  it('falls back to typing-proof@2 with no override', () => {
    expect(resolveNewTabProofSpec()).toBe('typing-proof@2');
  });
});

describe('isLegacyWritingEnabled (#937 / #916 decision 3)', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
    window.localStorage.removeItem('typedcode.dev.proofSpec');
  });

  it('is off for the default editor, so it never newly writes legacy', () => {
    expect(isLegacyWritingEnabled()).toBe(false);
  });

  it('is on only when the dev override makes new tabs legacy', () => {
    window.localStorage.setItem('typedcode.dev.proofSpec', 'legacy');
    expect(isLegacyWritingEnabled()).toBe(true);
  });
});

describe('isExamPackageV2Enabled (#1144)', () => {
  afterEach(() => window.localStorage.removeItem('typedcode.dev.proofSpec'));

  it('is off without a dev override although new tabs are typing-proof@2, so production never opens the unfrozen format (#1386)', () => {
    expect(resolveNewTabProofSpec()).toBe('typing-proof@2');
    expect(isExamPackageV2Enabled()).toBe(false);
    window.localStorage.setItem('typedcode.dev.proofSpec', 'legacy');
    expect(isExamPackageV2Enabled()).toBe(false);
  });

  it('is on while the dev override asks for typing-proof@2', () => {
    window.localStorage.setItem('typedcode.dev.proofSpec', 'typing-proof@2');
    expect(isExamPackageV2Enabled()).toBe(true);
  });
});

describe('resolveExamTokenSpec (#1144)', () => {
  afterEach(() => window.localStorage.removeItem('typedcode.dev.proofSpec'));

  it.each([null, 1, 2] as const)(
    'asks for a session-token@1 where exam-package@2 cannot be opened, even when new tabs are legacy (package version: %s)',
    (version) => {
      const byDefault = resolveExamTokenSpec(version);
      window.localStorage.setItem('typedcode.dev.proofSpec', 'legacy');

      expect([byDefault, resolveExamTokenSpec(version)]).toEqual(['typing-proof@1', 'typing-proof@1']);
    }
  );

  it('follows the version of the chosen package where both can be opened, and expects @2 before one is chosen', () => {
    window.localStorage.setItem('typedcode.dev.proofSpec', 'typing-proof@2');

    expect([resolveExamTokenSpec(1), resolveExamTokenSpec(2), resolveExamTokenSpec(null)]).toEqual([
      'typing-proof@1',
      'typing-proof@2',
      'typing-proof@2',
    ]);
  });
});
