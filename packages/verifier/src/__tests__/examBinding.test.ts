/**
 * 申告で検証済みにできない (#1123 受け入れ条件 2。ADR-0054 §1 の負の対照)。
 *
 * 問題束縛は verifier が問題パッケージを自分で検証した結果だけで決まる: options に「束縛は検証済み」の申告を混ぜても結果は
 * 変わらず、パッケージの無い exam の proof は受理方針の root アンカーの免除を受けない。渡したパッケージを黙って無視しない。
 */

import { describe, expect, it } from 'vitest';
import { verifyProof, type VerifyOptions } from '../index.js';
import {
  frozenOptions,
  loadLegacyExamPackage,
  loadLegacyProof,
  loadV2ExamPackage,
  loadV2Proof,
  type ProofJson,
} from './fixtures.js';

interface ExamCase {
  label: string;
  examProof: () => ProofJson;
  examPackage: () => unknown;
  /** exam ブロックの無い proof */
  casualProof: () => ProofJson;
}

const CASES: ExamCase[] = [
  {
    label: 'legacy 1.2.0 (exam v1, .tcexam)',
    examProof: () => loadLegacyProof('exam-v1'),
    examPackage: () => loadLegacyExamPackage('exam-v1'),
    casualProof: () => loadLegacyProof('casual-anchored'),
  },
  {
    label: 'legacy 1.2.0 (exam v2 bundle, .tcexam)',
    examProof: () => loadLegacyProof('exam-v2'),
    examPackage: () => loadLegacyExamPackage('exam-v2'),
    casualProof: () => loadLegacyProof('casual-anchored'),
  },
  {
    label: 'typing-proof@2 (exam-package@2)',
    examProof: () => loadV2Proof('exam'),
    examPackage: () => loadV2ExamPackage(),
    casualProof: () => loadV2Proof('casual'),
  },
];

const requireRootAnchor = { mode: 'fast', policy: { requireRootAnchor: true } } as const;

describe.each(CASES)('the problem binding of a $label proof', ({ examProof, examPackage, casualProof }) => {
  it('ignores a self-declared examBindingVerified mixed into the options', async () => {
    const declared = { ...frozenOptions(requireRootAnchor), examBindingVerified: true } as unknown as VerifyOptions;

    const withDeclaration = await verifyProof(examProof(), declared);
    const without = await verifyProof(examProof(), frozenOptions(requireRootAnchor));

    expect(withDeclaration).toEqual(without);
    expect(withDeclaration.decision).toBe('rejected');
  });

  it('leaves the binding not checked and says so when no exam package is given', async () => {
    const result = await verifyProof(examProof(), frozenOptions({ mode: 'fast' }));

    expect(result.checks.problemBinding.status).toBe('not-checked');
    expect(result.limitations).toContain('problem-package-not-provided');
  });

  it('does not exempt the proof from requireRootAnchor without an exam package', async () => {
    const result = await verifyProof(examProof(), frozenOptions(requireRootAnchor));

    expect([result.decision, result.reasons]).toEqual([
      'rejected',
      [{ source: 'acceptance', code: 'root-anchor-missing' }],
    ]);
  });

  it('accepts the proof under requireRootAnchor once its own exam package binds it', async () => {
    const result = await verifyProof(examProof(), frozenOptions({ ...requireRootAnchor, examPackage: examPackage() }));

    expect([result.decision, result.reasons, result.checks.problemBinding.status]).toEqual(['accepted', [], 'pass']);
  });

  it('rejects an exam package given for a proof without an exam block, without failing its integrity', async () => {
    const result = await verifyProof(casualProof(), frozenOptions({ mode: 'fast', examPackage: examPackage() }));
    const without = await verifyProof(casualProof(), frozenOptions({ mode: 'fast' }));

    expect(result.decision).toBe('rejected');
    expect(result.reasons).toEqual([{ source: 'exam-package', code: 'proof-has-no-exam' }]);
    expect(result.integrity).toBe(without.integrity);
  });
});
