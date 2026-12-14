/**
 * legacy 1.2.0 を仕様別の入口に通しても、legacy の検証器を直接呼んだときと結果が変わらないこと (#995)。
 *
 * 公式の検証器 (verify-cli・verify Web) は、切り替える前は `verifyExamBinding` → `verifyProofFile` を自分で呼んでいた。
 * いまは問題パッケージを検証せずに `verifyProofBySpec` へ渡し、結果を `projectSpecResult` / `projectExamBinding` で受け取る。
 * ここはその 2 つの経路を同じ入力で走らせ、`FullVerificationResult` 全体と問題束縛の内訳が一致することを固定する。
 * 切り替える前の呼び方は `directly` に写してある。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  parseExamPackageManifest,
  projectExamBinding,
  projectSpecResult,
  verifyExamBinding,
  verifyProofBySpec,
  type ExamBindingVerificationResult,
  type FullVerificationResult,
  type ProofFile,
  type SpecVerificationContext,
} from '../index.js';
import { verifyProofFile } from '../verification.js';
import {
  FULL_VERIFY_TIMEOUT_MS,
  frozenCheckpointKey,
  frozenContext,
  loadFrozenExamPackage,
  loadFrozenFixture,
  loadFrozenProof,
} from './fixtures/frozenProofFixtures.js';
import { LEGACY_VARIANTS, buildLegacyVariant, withKeys } from './fixtures/legacyProofVariants.js';

interface Outcome {
  result: FullVerificationResult;
  binding: ExamBindingVerificationResult | undefined;
}

/** 切り替える前の公式検証器の呼び方 (読める `.tcexam` を渡したとき) */
async function directly(proof: ProofFile, context: SpecVerificationContext): Promise<Outcome> {
  const manifest = context.examPackage === undefined ? null : parseExamPackageManifest(context.examPackage);
  const binding = manifest
    ? await verifyExamBinding(proof, manifest, {
        examAuthorityRegistry: context.trust.examAuthorityKeys,
        submissionTimeMs: context.submissionTimeMs,
      })
    : undefined;
  const result = await verifyProofFile(proof, context.onProgress, {
    mode: context.mode,
    ...context.policy,
    examBindingVerified: binding?.valid === true,
    signedCheckpointKeyRegistry: context.trust.checkpointKeys,
    trustedKeyEnvironments: context.trust.checkpointKeyEnvironments,
  });
  return { result, binding };
}

async function throughEntry(proof: ProofFile, context: SpecVerificationContext): Promise<Outcome> {
  const spec = await verifyProofBySpec(proof, context);
  const { examPackage } = context;
  return {
    result: projectSpecResult({ proof, events: proof.proof.events, spec }).result,
    binding: projectExamBinding({ proof, spec, examPackage })?.binding,
  };
}

const STRICT_POLICY: SpecVerificationContext['policy'] = {
  requireAnchorDensity: true,
  requireRootAnchor: true,
  requireSignedCheckpoints: true,
  requireTerminalAnchor: true,
};

/** `.tcexam` として読めないパッケージは、切り替える前は検証まで進まなかった (入力の段で弾く) ので比べない */
const COMPARABLE = LEGACY_VARIANTS.filter((v) => v.name !== 'exam-v1 with an unreadable package');

describe('a legacy proof verified through the spec entry keeps the result of the legacy verifier', () => {
  it.each(COMPARABLE)(
    'returns the same full result and the same binding: $name (fast)',
    async (variant) => {
      const { proof, context } = await buildLegacyVariant(variant, 'fast');
      const submitted = { ...context, submissionTimeMs: Date.parse('2026-11-04T17:00:00.000Z') };
      expect(await throughEntry(proof, submitted)).toEqual(await directly(proof, submitted));
    },
    FULL_VERIFY_TIMEOUT_MS
  );

  it.each(COMPARABLE)(
    'returns the same policy violations with every requirement on: $name',
    async (variant) => {
      const { proof, context } = await buildLegacyVariant(variant, 'fast');
      const strict = { ...context, policy: STRICT_POLICY };
      expect(await throughEntry(proof, strict)).toEqual(await directly(proof, strict));
    },
    FULL_VERIFY_TIMEOUT_MS
  );

  it(
    'returns the same full result when PoSW is recomputed',
    async () => {
      const proof = loadFrozenProof('exam-v2');
      const context = frozenContext({ mode: 'full', examPackage: loadFrozenExamPackage('exam-v2') });
      const outcome = await throughEntry(proof, context);
      expect(outcome).toEqual(await directly(proof, context));
      expect([outcome.result.valid, outcome.result.poswSkipped, outcome.binding?.valid]).toEqual([true, false, true]);
    },
    FULL_VERIFY_TIMEOUT_MS
  );

  it.each([[['production', 'development']], [['production', 'staging', 'development']]] as const)(
    'returns the same result for staging keys when the trusted environments are %j',
    async (environments) => {
      const proof = loadFrozenProof('casual-anchored');
      const base = withKeys(frozenContext({ mode: 'fast' }), {
        checkpointKeys: [{ ...frozenCheckpointKey(), environment: 'staging' }],
      });
      const context = { ...base, trust: { ...base.trust, checkpointKeyEnvironments: environments } };
      expect(await throughEntry(proof, context)).toEqual(await directly(proof, context));
    }
  );

  it('reports the same progress, so progress bars behave as before', async () => {
    const proof = loadFrozenProof('casual-anchored');
    const record = async (run: typeof directly): Promise<Array<[number, number]>> => {
      const calls: Array<[number, number]> = [];
      await run(proof, frozenContext({ mode: 'fast', onProgress: (current, total) => calls.push([current, total]) }));
      return calls;
    };
    const viaEntry = await record(throughEntry);
    expect(viaEntry.length).toBeGreaterThan(0);
    expect(viaEntry).toEqual(await record(directly));
  });

  it('drops valid for a legacy proof whose spec the acceptance policy does not accept', async () => {
    const proof = loadFrozenProof('casual-anchored');
    const spec = await verifyProofBySpec(
      proof,
      frozenContext({ mode: 'fast', policy: { acceptedSpecs: ['typing-proof@1'] } })
    );
    const { result } = projectSpecResult({ proof, events: proof.proof.events, spec });
    expect([result.valid, result.integrityValid, result.errorMessage]).toEqual([
      false,
      true,
      spec.acceptance.violations[0]!.message,
    ]);
  });
});

describe('projectExamBinding', () => {
  const v1ExamPackage = loadFrozenFixture<unknown>('typing-proof-1/exam.package.json');
  const v1Exam = loadFrozenFixture<ProofFile>('typing-proof-1/exam.proof.json');
  const v1Casual = loadFrozenFixture<ProofFile>('typing-proof-1/casual.proof.json');
  const tcexam = loadFrozenExamPackage('exam-v2');

  async function bindingOf(proof: ProofFile, examPackage: unknown) {
    const spec = await verifyProofBySpec(proof, frozenContext({ mode: 'fast', examPackage }));
    return projectExamBinding({ proof, spec, examPackage });
  }

  it('says nothing about the binding when no problem package was given', async () => {
    expect(await bindingOf(loadFrozenProof('exam-v2'), undefined)).toBeUndefined();
  });

  it('says nothing about the binding of a proof that was not evaluated', async () => {
    const proof = { ...loadFrozenProof('exam-v2'), version: '1.0.0' };
    expect(await bindingOf(proof, tcexam)).toBeUndefined();
  });

  it.each([
    [
      'a legacy exam proof with an exam-package@1',
      () => loadFrozenProof('exam-v2'),
      v1ExamPackage,
      'legacy typing proof',
    ],
    ['a typing-proof@1 exam with a .tcexam', () => v1Exam, tcexam, 'not a valid exam-package@1'],
    ['a legacy casual proof with a .tcexam', () => loadFrozenProof('casual-anchored'), tcexam, 'no exam block'],
    ['a typing-proof@1 casual proof with an exam-package@1', () => v1Casual, v1ExamPackage, 'no exam block'],
  ])('fails the binding instead of ignoring the package: %s', async (_label, load, examPackage, reason) => {
    const projected = await bindingOf(load(), examPackage);
    expect(projected?.binding.valid).toBe(false);
    expect(projected?.binding.reason).toContain(reason);
  });

  describe('step-wise results', () => {
    let stepwise: Array<boolean | undefined>;
    beforeAll(async () => {
      stepwise = [
        (await bindingOf(loadFrozenProof('exam-v2'), tcexam))?.stepwise,
        (await bindingOf(v1Exam, v1ExamPackage))?.stepwise,
        (await bindingOf(loadFrozenProof('exam-v2'), v1ExamPackage))?.stepwise,
      ];
    });

    it('offers per-step results only when the legacy binding check actually ran', () => {
      expect(stepwise).toEqual([true, false, false]);
    });
  });
});
