/**
 * 試験のタブが束縛されている問題の読み出し (#935 / #1175)。束縛の置き場は記録の仕様で違うが、読み手は同じ値を得る。
 */

import { describe, expect, it } from 'vitest';
import { examPackageHashOf, examProblemIdOf, type ExamBoundProof } from '../examBinding.js';

const binding = { problemId: 'p1', packageHash: 'a'.repeat(64) };
const anchor = { type: 'exam', ...binding };

const proofs: Array<[string, ExamBoundProof]> = [
  ['legacy', { examContext: binding, getTypingProofV1Context: () => null, getTypingProofV2Context: () => null }],
  ['typing-proof@1', { getTypingProofV1Context: () => ({ anchor }), getTypingProofV2Context: () => null }],
  ['typing-proof@2', { getTypingProofV1Context: () => null, getTypingProofV2Context: () => ({ anchor }) }],
];

describe('exam binding of a tab', () => {
  it.each(proofs)('reads the problem id and the package hash of a %s exam tab', (_spec, proof) => {
    expect([examProblemIdOf(proof), examPackageHashOf(proof)]).toEqual([binding.problemId, binding.packageHash]);
  });

  it('is absent for a tab whose root is not bound to an exam', () => {
    const proof: ExamBoundProof = { getTypingProofV2Context: () => ({ anchor: { type: 'session' } }) };

    expect([examProblemIdOf(proof), examPackageHashOf(proof)]).toEqual([undefined, undefined]);
  });
});
