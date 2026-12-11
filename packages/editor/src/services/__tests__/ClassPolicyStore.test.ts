// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classPolicyKey, setStorageNamespace } from '../../core/storageKeys.js';
import { ClassPolicyStore } from '../ClassPolicyStore.js';

const TAKE_HOME = { screenshots: false, fullscreenTracking: false, preExportBestEffort: false };

describe('ClassPolicyStore', () => {
  beforeEach(() => {
    setStorageNamespace('-class');
    localStorage.clear();
  });
  afterEach(() => {
    localStorage.clear();
    setStorageNamespace('');
  });

  it('returns the policy saved before #646 so the old entry URL starts with the same capabilities', () => {
    localStorage.setItem('typedcode-class-policy-class', JSON.stringify(TAKE_HOME));
    expect(ClassPolicyStore.get()).toEqual(TAKE_HOME);
  });

  it('keeps the policy of one mode out of the other modes', () => {
    localStorage.setItem(classPolicyKey(), JSON.stringify(TAKE_HOME));
    setStorageNamespace('-assignment');
    expect(ClassPolicyStore.get()).toBeNull();
  });

  it('falls back to no policy for a stored value that is partial or not JSON', () => {
    localStorage.setItem(classPolicyKey(), JSON.stringify({ screenshots: false }));
    expect(ClassPolicyStore.get()).toBeNull();
    localStorage.setItem(classPolicyKey(), '{broken');
    expect(ClassPolicyStore.get()).toBeNull();
  });
});
