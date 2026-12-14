/**
 * legacy 1.2.0 の試験の proof を仕様別の入口に通したときの、問題パッケージのゲート (#995)。
 *
 * CLI は問題パッケージを検証せずに `verifyProofBySpec` へ渡すだけで、束縛の結果を自分で申告しない
 * (`examBindingVerified` を渡す口が無い。shared の公開入口にも無い = #1034)。したがって root アンカーの要件 (`--require-root-anchor`) が免除されるのは、
 * 入口が束縛を検証して通したときに限る。入力は shared の凍結 proof で、鍵は `verifyProof` の引数で注入する。
 */

import { describe, expect, it } from 'vitest';
import type { CheckpointPublicKey, ExamAuthorityKey, ProofFile } from '@typedcode/shared';
import { buildResultEntry } from '../resultJson.js';
import { verifyProof, type CLIVerificationResult, type VerifyProofOptions } from '../verify.js';
import { loadFrozen } from './helpers/frozenV1.js';

const proof = (): ProofFile => loadFrozen<ProofFile>('../exam-v2.proof.json');
const tcexam = (name: 'exam-v1' | 'exam-v2'): unknown => loadFrozen(`../${name}.tcexam.json`);

function verify(options: VerifyProofOptions): Promise<CLIVerificationResult> {
  return verifyProof(proof(), {
    mode: 'fast',
    signedCheckpointKeyRegistry: [
      { ...loadFrozen<Omit<CheckpointPublicKey, 'environment'>>('../checkpoint-key.json'), environment: 'production' },
    ],
    examAuthorityKeyRegistry: [loadFrozen<ExamAuthorityKey>('../exam-authority-key.json')],
    ...options,
  });
}

const codes = (result: CLIVerificationResult): string[] => result.policy.violations.map((v) => v.code);

describe('the exam package gate for a legacy exam proof', () => {
  it('does not exempt an exam proof from --require-root-anchor when no package is given', async () => {
    const result = await verify({ requireRootAnchor: true });
    expect(codes(result)).toEqual(['root-anchor-missing']);
    expect(buildResultEntry('x', result.valid, result).failedCheck).toBe('policy');
  });

  it('accepts the verified binding to the right package as the root anchor', async () => {
    const result = await verify({ requireRootAnchor: true, examPackage: tcexam('exam-v2') });
    expect({ valid: result.valid, codes: codes(result) }).toEqual({ valid: true, codes: [] });
  });

  it.each([
    ['the package of another exam', () => tcexam('exam-v1')],
    ['an exam-package@1, which cannot bind a legacy proof', () => loadFrozen('exam.package.json')],
  ])('fails the binding and keeps the root anchor requirement when given %s', async (_label, examPackage) => {
    const result = await verify({ requireRootAnchor: true, examPackage: examPackage() });
    expect(result.valid).toBe(false);
    expect(result.exam).toMatchObject({ present: true, packageProvided: true, binding: { valid: false } });
    expect(result.exam).toMatchObject({ identifiersVerified: false });
    expect(codes(result)).toContain('root-anchor-missing');
    expect(result.assurance.integrity).toBe('failed');
  });
});
