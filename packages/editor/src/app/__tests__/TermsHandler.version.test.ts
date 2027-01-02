// @vitest-environment happy-dom
/**
 * 規約の版と同意 (#1386)。
 *
 * 版を上げたら、前の版への同意は「未同意」として扱い (もう一度同意を求める)、証明にも載せない。載せると、同意し直す前の
 * タブに前の版の同意が残り、新しい版に同意していないように見える。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { buildTermsAcceptedEvent, hasAcceptedTerms, markTermsAccepted, TERMS_VERSION } from '../TermsHandler.js';

const KEY = 'typedcode-terms-accepted';

const storeAcceptance = (version: string): void =>
  localStorage.setItem(KEY, JSON.stringify({ version, timestamp: 1, agreedAt: '2026-01-01T00:00:00.000Z' }));

describe('terms version', () => {
  beforeEach(() => localStorage.clear());

  it.each([
    ['1.0', 'the terms before typing-proof@2 became the default (#1386)'],
    ['1.1', 'the terms without the Safe Exam Browser record (#1602)'],
    ['1.2', 'the terms that kept the Safe Exam Browser record to exams (#1051)'],
    ['1.3', 'the terms without the web analytics and the IP address (#1674)'],
  ])('asks again someone who accepted %s, %s', (version) => {
    storeAcceptance(version);
    expect(hasAcceptedTerms()).toBe(false);
  });

  it('builds no termsAccepted event from the acceptance of an earlier version', () => {
    storeAcceptance('1.0');
    expect(buildTermsAcceptedEvent()).toBeNull();
  });

  it('builds the event from the acceptance of the current version', () => {
    storeAcceptance('1.0');
    markTermsAccepted();
    expect(buildTermsAcceptedEvent()).toMatchObject({ type: 'termsAccepted', data: { version: TERMS_VERSION } });
  });

  it.each(['not json', '{}', 'null'])('treats an unreadable stored acceptance as none (%s)', (stored) => {
    localStorage.setItem(KEY, stored);
    expect([hasAcceptedTerms(), buildTermsAcceptedEvent()]).toEqual([false, null]);
  });
});
