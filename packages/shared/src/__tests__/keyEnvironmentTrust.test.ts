/**
 * checkpoint 鍵の環境の信頼の範囲 (#321 / #845)。verify-cli (`--allow-staging-keys` / `--allow-beta-keys`) と
 * verify (staging / beta のビルド) が同じ関数で決めるので、ここで範囲そのものを固定する。
 */

import { describe, expect, it } from 'vitest';
import {
  ALL_CHECKPOINT_KEY_ENVIRONMENTS,
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  isCheckpointKeyEnvironmentTrusted,
  trustedCheckpointKeyEnvironments,
} from '../index.js';

describe('trustedCheckpointKeyEnvironments (#321 / #845)', () => {
  it('trusts production and development but neither staging nor beta by default', () => {
    const trusted = trustedCheckpointKeyEnvironments({ allowStaging: false, allowBeta: false });

    expect([...trusted].sort()).toEqual(['development', 'production']);
  });

  it('adds staging but not beta when only staging is allowed', () => {
    const trusted = trustedCheckpointKeyEnvironments({ allowStaging: true, allowBeta: false });

    expect([...trusted].sort()).toEqual(['development', 'production', 'staging']);
  });

  it('adds beta but not staging when only beta is allowed', () => {
    const trusted = trustedCheckpointKeyEnvironments({ allowStaging: false, allowBeta: true });

    expect([...trusted].sort()).toEqual(['beta', 'development', 'production']);
  });

  it('adds both when staging and beta are allowed separately', () => {
    const trusted = trustedCheckpointKeyEnvironments({ allowStaging: true, allowBeta: true });

    expect([...trusted].sort()).toEqual(['beta', 'development', 'production', 'staging']);
  });

  it('keeps the order of the staging list, which goes into the digest of the trust snapshot', () => {
    const trusted = trustedCheckpointKeyEnvironments({ allowStaging: true, allowBeta: false });

    expect(trusted).toEqual(['production', 'staging', 'development']);
  });

  it('uses the default trust when neither staging nor beta is allowed', () => {
    expect(trustedCheckpointKeyEnvironments({ allowStaging: false, allowBeta: false })).toBe(
      DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS
    );
  });

  it.each([
    { allowStaging: false, allowBeta: false },
    { allowStaging: true, allowBeta: false },
    { allowStaging: false, allowBeta: true },
  ])('returns a list that a caller cannot extend with another environment (%o)', (options) => {
    expect(Object.isFrozen(trustedCheckpointKeyEnvironments(options))).toBe(true);
  });
});

describe('ALL_CHECKPOINT_KEY_ENVIRONMENTS', () => {
  it('lists every environment including beta, because the editor self-check does not tell environments apart', () => {
    expect([...ALL_CHECKPOINT_KEY_ENVIRONMENTS].sort()).toEqual(['beta', 'development', 'production', 'staging']);
  });
});

describe('isCheckpointKeyEnvironmentTrusted (#321)', () => {
  it('does not trust a key whose registry entry has no environment', () => {
    expect(isCheckpointKeyEnvironmentTrusted(undefined, ['production', 'staging', 'development'])).toBe(false);
  });

  it('does not trust an environment name outside the trusted list', () => {
    expect(isCheckpointKeyEnvironmentTrusted('Production', ['production'])).toBe(false);
  });

  it('trusts an environment in the trusted list', () => {
    expect(isCheckpointKeyEnvironmentTrusted('staging', ['staging'])).toBe(true);
  });
});
