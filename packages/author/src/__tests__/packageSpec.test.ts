// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_PACKAGE_FORMAT,
  DEV_PROOF_SPEC_STORAGE_KEY,
  parsePackageFormatOverride,
  resolvePackageFormat,
} from '../config/packageSpec.js';

afterEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('parsePackageFormatOverride', () => {
  it('maps the editor override values to a package format and ignores anything else, the retired @1 included (#1403)', () => {
    expect([
      parsePackageFormatOverride('typing-proof@1'),
      parsePackageFormatOverride('v1'),
      parsePackageFormatOverride('typing-proof@2'),
      parsePackageFormatOverride('v2'),
      parsePackageFormatOverride('legacy'),
      parsePackageFormatOverride('nonsense'),
      parsePackageFormatOverride(null),
    ]).toEqual([null, null, 'exam-package@2', 'exam-package@2', 'legacy', null, null]);
  });
});

describe('resolvePackageFormat', () => {
  it('defaults to exam-package@2 when nothing overrides it (#1402)', () => {
    expect(DEFAULT_PACKAGE_FORMAT).toBe('exam-package@2');
    expect(resolvePackageFormat()).toBe('exam-package@2');
  });

  it('follows the dev localStorage override, and the URL query wins over it', () => {
    window.localStorage.setItem(DEV_PROOF_SPEC_STORAGE_KEY, 'legacy');
    expect(resolvePackageFormat()).toBe('legacy');
    window.history.replaceState(null, '', '/?tcProofSpec=typing-proof@2');
    expect(resolvePackageFormat()).toBe('exam-package@2');
  });
});
