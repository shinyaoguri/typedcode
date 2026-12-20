/**
 * 受理方針で受理する仕様を選ぶ (`policy.acceptedSpecs`。#914 受け入れ条件 11、ADR-0053 §3)。
 *
 * 含まれない仕様の proof は整合性を変えず、acceptance に違反 `spec-not-accepted` が付く。整合性が落ちた・
 * 評価していない proof では acceptance を評価しない (違反も付けない)。省略は登録済みの仕様をすべて受理する。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { SPEC_NOT_ACCEPTED_MESSAGE, verifyProofBySpec } from '../index.js';
import type { ExportedProofV1 } from '../types.js';
import { frozenContext, loadFrozenProof } from './fixtures/frozenProofFixtures.js';
import { createV1TestKeys, recordV1Proof, v1Context, type V1TestKeys } from './fixtures/typingProofV1Fixtures.js';

const V1_ONLY = { acceptedSpecs: ['typing-proof@1'] as const };
const LEGACY_ONLY = { acceptedSpecs: ['legacy-typing-proof@1.2.0'] as const };

let keys: V1TestKeys;
let v1Proof: ExportedProofV1;

beforeAll(async () => {
  keys = await createV1TestKeys();
  v1Proof = await recordV1Proof('casual', { type: 'none' });
});

describe('acceptedSpecs that exclude legacy 1.2.0', () => {
  it('does not accept a legacy proof whose integrity holds', async () => {
    const result = await verifyProofBySpec(
      loadFrozenProof('casual-anchored'),
      frozenContext({ mode: 'fast', policy: V1_ONLY })
    );
    expect(result.acceptance.violations).toEqual([{ code: 'spec-not-accepted', message: SPEC_NOT_ACCEPTED_MESSAGE }]);
  });

  it('leaves the integrity of the legacy proof unchanged', async () => {
    const result = await verifyProofBySpec(
      loadFrozenProof('casual-anchored'),
      frozenContext({ mode: 'fast', policy: V1_ONLY })
    );
    expect(result.integrity).toBe('partial');
  });

  it('records the accepted specs in the applied policy', async () => {
    const result = await verifyProofBySpec(
      loadFrozenProof('casual-anchored'),
      frozenContext({ mode: 'fast', policy: V1_ONLY })
    );
    expect(result.acceptance.applied.acceptedSpecs).toEqual(['typing-proof@1']);
  });

  it('accepts a typing-proof@1 proof', async () => {
    const result = await verifyProofBySpec(v1Proof, v1Context(keys, { mode: 'fast', policy: V1_ONLY }));
    expect(result.acceptance).toMatchObject({ evaluated: true, violations: [] });
  });

  it('puts spec-not-accepted before the other violations', async () => {
    const result = await verifyProofBySpec(
      loadFrozenProof('casual-anchored'),
      frozenContext({
        mode: 'fast',
        policy: { ...V1_ONLY, requireAnchorDensity: true, requireSignedCheckpoints: true },
      })
    );
    expect(result.acceptance.violations[0]?.code).toBe('spec-not-accepted');
  });
});

describe('acceptedSpecs that exclude typing-proof@1', () => {
  it('does not accept a typing-proof@1 proof whose integrity holds', async () => {
    const result = await verifyProofBySpec(v1Proof, v1Context(keys, { mode: 'fast', policy: LEGACY_ONLY }));
    expect(result.acceptance.violations.map((v) => v.code)).toEqual(['spec-not-accepted']);
  });

  it('accepts a legacy proof', async () => {
    const result = await verifyProofBySpec(
      loadFrozenProof('casual-anchored'),
      frozenContext({ mode: 'fast', policy: LEGACY_ONLY })
    );
    expect(result.acceptance.violations).toEqual([]);
  });
});

describe('acceptedSpecs defaults and the integrity gate', () => {
  it('accepts every registered spec when acceptedSpecs is omitted', async () => {
    const result = await verifyProofBySpec(v1Proof, v1Context(keys, { mode: 'fast' }));
    expect(result.acceptance.applied.acceptedSpecs).toEqual([
      'legacy-typing-proof@1.2.0',
      'typing-proof@1',
      'typing-proof@2',
    ]);
  });

  it('adds no violation to a proof whose integrity failed', async () => {
    const proof = loadFrozenProof('casual-anchored');
    proof.content = `${proof.content} `;
    const result = await verifyProofBySpec(proof, frozenContext({ mode: 'fast', policy: V1_ONLY }));
    expect({
      integrity: result.integrity,
      evaluated: result.acceptance.evaluated,
      violations: result.acceptance.violations,
    }).toEqual({
      integrity: 'failed',
      evaluated: false,
      violations: [],
    });
  });

  it('adds no violation to an unsupported proof', async () => {
    const result = await verifyProofBySpec(
      { ...loadFrozenProof('casual-anchored'), version: '1.1.0' },
      frozenContext({ mode: 'fast', policy: V1_ONLY })
    );
    expect({ evaluated: result.acceptance.evaluated, violations: result.acceptance.violations }).toEqual({
      evaluated: false,
      violations: [],
    });
  });

  it('rejects acceptedSpecs that mix a registered id with an unregistered one', async () => {
    const policy = { acceptedSpecs: ['typing-proof@1', 'typing-proof@3'] } as never;
    await expect(verifyProofBySpec(v1Proof, v1Context(keys, { policy }))).rejects.toThrow(TypeError);
  });

  it('rejects an acceptedSpecs entry that is not a registered spec id', async () => {
    const policy = { acceptedSpecs: ['typing-proof@3'] } as never;
    await expect(verifyProofBySpec(v1Proof, v1Context(keys, { policy }))).rejects.toThrow(TypeError);
  });
});
