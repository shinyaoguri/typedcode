// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { decideNewTabProofSpec, parseProofSpecOverride, resolveNewTabProofSpec } from '../proofSpec.js';

describe('decideNewTabProofSpec', () => {
  it('defaults to legacy when nothing overrides it', () => {
    expect(decideNewTabProofSpec({ devOverride: null })).toBe('legacy');
  });

  it('uses the dev override for a non-exam tab', () => {
    expect(decideNewTabProofSpec({ devOverride: 'typing-proof@1' })).toBe('typing-proof@1');
  });

  it('lets an exam-package@1 package force typing-proof@1 even when the dev override says legacy', () => {
    expect(decideNewTabProofSpec({ examPackageFormat: 'exam-package@1', devOverride: 'legacy' })).toBe(
      'typing-proof@1'
    );
  });

  it('lets a legacy package force legacy even when the dev override says typing-proof@1', () => {
    expect(decideNewTabProofSpec({ examPackageFormat: 'legacy', devOverride: 'typing-proof@1' })).toBe('legacy');
  });
});

describe('parseProofSpecOverride', () => {
  it('accepts only known spellings and ignores everything else', () => {
    expect(parseProofSpecOverride('typing-proof@1')).toBe('typing-proof@1');
    expect(parseProofSpecOverride('v1')).toBe('typing-proof@1');
    expect(parseProofSpecOverride('legacy')).toBe('legacy');
    expect(parseProofSpecOverride('typing-proof@2')).toBeNull();
    expect(parseProofSpecOverride(null)).toBeNull();
  });
});

describe('resolveNewTabProofSpec (dev build)', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
    window.localStorage.removeItem('typedcode.dev.proofSpec');
  });

  it('reads the localStorage override', () => {
    window.localStorage.setItem('typedcode.dev.proofSpec', 'typing-proof@1');
    expect(resolveNewTabProofSpec()).toBe('typing-proof@1');
  });

  it('prefers the URL query over localStorage', () => {
    window.localStorage.setItem('typedcode.dev.proofSpec', 'typing-proof@1');
    window.history.replaceState(null, '', '/?tcProofSpec=legacy');
    expect(resolveNewTabProofSpec()).toBe('legacy');
  });

  it('falls back to legacy with no override', () => {
    expect(resolveNewTabProofSpec()).toBe('legacy');
  });
});
