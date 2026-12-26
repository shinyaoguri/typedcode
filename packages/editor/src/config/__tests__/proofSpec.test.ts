// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import {
  decideNewTabProofSpec,
  isLegacyWritingEnabled,
  parseProofSpecOverride,
  recordsFindReplace,
  recordsSebEvidence,
  resolveNewTabProofSpec,
} from '../proofSpec.js';

describe('decideNewTabProofSpec', () => {
  it('defaults to typing-proof@2 when nothing overrides it (#1386)', () => {
    expect(decideNewTabProofSpec({ devOverride: null })).toBe('typing-proof@2');
  });

  it('uses the dev override for a non-exam tab', () => {
    expect(decideNewTabProofSpec({ devOverride: 'legacy' })).toBe('legacy');
  });

  it('records an exam-package@2 exam as typing-proof@2 whatever the dev override says (#1144)', () => {
    expect(decideNewTabProofSpec({ examPackageFormat: 'exam-package@2', devOverride: 'legacy' })).toBe(
      'typing-proof@2'
    );
  });

  it('lets a legacy package force legacy even when the dev override says typing-proof@2', () => {
    expect(decideNewTabProofSpec({ examPackageFormat: 'legacy', devOverride: 'typing-proof@2' })).toBe('legacy');
  });
});

describe('recordsFindReplace', () => {
  it('is true only for the spec whose edits carry the source of the replacement text', () => {
    expect((['legacy', 'typing-proof@2'] as const).filter(recordsFindReplace)).toEqual(['typing-proof@2']);
  });
});

describe('recordsSebEvidence (#1054)', () => {
  it('is true only for the spec that has the SEB events, which is also the spec of an exam-package@2 tab', () => {
    expect((['legacy', 'typing-proof@2'] as const).filter(recordsSebEvidence)).toEqual(['typing-proof@2']);
    expect(recordsSebEvidence(decideNewTabProofSpec({ examPackageFormat: 'exam-package@2', devOverride: null }))).toBe(
      true
    );
  });
});

describe('parseProofSpecOverride', () => {
  it('accepts only known spellings and ignores everything else', () => {
    expect(parseProofSpecOverride('legacy')).toBe('legacy');
    expect(parseProofSpecOverride('typing-proof@2')).toBe('typing-proof@2');
    expect(parseProofSpecOverride('v2')).toBe('typing-proof@2');
    expect(parseProofSpecOverride('typing-proof@3')).toBeNull();
    expect(parseProofSpecOverride('typing-proof@1')).toBeNull(); // もう書けない (#1403)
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
    window.history.replaceState(null, '', '/?tcProofSpec=typing-proof@2');
    expect(resolveNewTabProofSpec()).toBe('typing-proof@2');
  });

  it('creates legacy tabs only while the URL asks for them (#1175)', () => {
    window.history.replaceState(null, '', '/casual?tcProofSpec=legacy');
    const overridden = resolveNewTabProofSpec();
    window.history.replaceState(null, '', '/casual');

    expect([overridden, resolveNewTabProofSpec()]).toEqual(['legacy', 'typing-proof@2']);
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
