/**
 * 公開の結果への写し (#811 段階 E)。仕様ごとの内訳 (`detail`) を除くすべての軸を、shared の結果から値のまま写す
 * (欄を落とす・名前を変えると、公開の結果が shared の判定と食い違う)。
 */

import { describe, expect, it } from 'vitest';
import { verifyProofWithDetail } from '../legacyView.js';
import type { VerifyOptions } from '../types.js';
import {
  frozenOptions,
  frozenTrust,
  loadLegacyProof,
  loadV1ExamPackage,
  loadV1Proof,
  type ProofJson,
} from './fixtures.js';

/** 凍結 proof の鍵をすべて staging の鍵として信頼の入力に載せる (時刻の証拠には数えない) */
function stagingTrust(): VerifyOptions['trust'] {
  const trust = frozenTrust();
  return { ...trust, checkpointKeys: trust.checkpointKeys.map((key) => ({ ...key, environment: 'staging' })) };
}

const CASES: ReadonlyArray<readonly [string, () => ProofJson, VerifyOptions]> = [
  ['an anchored legacy 1.2.0 proof', () => loadLegacyProof('casual-anchored'), frozenOptions({ mode: 'fast' })],
  ['a typing-proof@1 proof in full mode', () => loadV1Proof('session'), frozenOptions({ mode: 'full' })],
  [
    'a typing-proof@1 proof signed by keys of an untrusted environment',
    () => loadV1Proof('session'),
    frozenOptions({ mode: 'fast', trust: stagingTrust() }),
  ],
  [
    'a typing-proof@1 exam proof bound to its package under a policy',
    () => loadV1Proof('exam'),
    frozenOptions({ mode: 'fast', examPackage: loadV1ExamPackage(), policy: { requireRootAnchor: true } }),
  ],
  [
    'a proof violating the policy',
    () => loadV1Proof('casual'),
    frozenOptions({ mode: 'fast', policy: { requireTerminalAnchor: true } }),
  ],
  [
    'a proof of an unregistered version',
    () => ({ ...loadLegacyProof('exam-v1'), version: '9.9.9' }),
    frozenOptions({ mode: 'fast' }),
  ],
  ['a proof over the limits', () => loadV1Proof('casual'), frozenOptions({ mode: 'fast', limits: { maxEvents: 0 } })],
  [
    'a proof checked against an unlabeled trust snapshot',
    () => loadV1Proof('casual'),
    frozenOptions({ mode: 'fast', trust: { ...frozenTrust(), label: undefined } }),
  ],
];

describe('the public result', () => {
  it.each(CASES)(
    'carries every axis of the shared result except the detail, value for value, for %s',
    async (_label, load, options) => {
      const { result, spec } = await verifyProofWithDetail(load(), options);
      const { detail: _detail, resultSchema: _sharedSchema, ...axes } = spec;

      expect(result).toEqual({ ...axes, resultSchema: 1, decision: result.decision, reasons: result.reasons });
    },
    120_000
  );

  it('keeps a key of an untrusted environment in the trust record without counting its checkpoints', async () => {
    const { result } = await verifyProofWithDetail(
      loadV1Proof('session'),
      frozenOptions({ mode: 'fast', trust: stagingTrust() })
    );

    expect(result.trust.keys.map((key) => key.untrustedEnvironment)).toContain('staging');
    expect([result.decision, result.checks.signedCheckpoints.status]).toEqual(['accepted', 'not-applicable']);
  });

  it('does not share arrays with the shared result, so changing one leaves the other intact', async () => {
    const { result, spec } = await verifyProofWithDetail(loadV1Proof('session'), frozenOptions({ mode: 'fast' }));
    result.limitations.length = 0;
    result.trust.keys.length = 0;

    expect([spec.limitations.length, spec.trust.keys.length].every((length) => length > 0)).toBe(true);
  });
});
