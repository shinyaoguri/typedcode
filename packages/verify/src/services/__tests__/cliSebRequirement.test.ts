/**
 * verify-cli の SEB の要件 `--require-seb` (#1053 / ADR-0064) を、verify-cli の `verifyProof` の戻り値で固定する (同一プロセス)。
 *
 * verify-cli のテストだが、ここに置く: SEB の記録を持つ提出物は shared のテスト用の記録器 (`typingProofV2Fixtures.ts`) で作り、
 * それは verify-cli の `rootDir` の外で import できない (`examLanguageParity.test.ts` と同じ事情)。
 *
 * 実プロセスの終了コードと出力は verify-cli の `cliSebPolicy.test.ts`、照合の規則は shared の `sebEvidence.test.ts`。ここは合流の規則を見る:
 * - 要件を立てなければ `policy` も結果の形も変えない
 * - 一致以外は `policy.violations` に足され、`valid` だけを落とす (`integrityValid` と Integrity は落とさない)
 * - 問題束縛に落ちた proof は受理ポリシーを評価しない。照合できなかった理由は `seb` に残る
 * - 整合性が落ちた proof では照合も評価もしない
 */

import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { createV1TestKeys } from '../../../../shared/src/__tests__/fixtures/typingProofV1Fixtures.js';
import { V2Recorder, examFixtureV2 } from '../../../../shared/src/__tests__/fixtures/typingProofV2Fixtures.js';
import { verifyProof, type ProofFile, type VerifyProofOptions } from '../../../../verify-cli/src/verify.js';

const SEB_URL = 'https://typedcode.dev/seb/w/exam/v2-exam?sebNonce=cli';
const CONFIG_KEY = 'a'.repeat(64);

let keys: Awaited<ReturnType<typeof createV1TestKeys>>;
let sebExam: Awaited<ReturnType<typeof examFixtureV2>>;
let otherExam: Awaited<ReturnType<typeof examFixtureV2>>;

beforeAll(async () => {
  keys = await createV1TestKeys();
  sebExam = await examFixtureV2(keys, { seb: { configKeys: [CONFIG_KEY] } });
  otherExam = await examFixtureV2(keys);
});

async function submission(record: 'match' | 'absent' | 'none'): Promise<ProofFile> {
  const recorder = new V2Recorder({ exam: sebExam.exam });
  recorder.language('c');
  if (record === 'absent') recorder.record({ type: 'sebAbsent', data: {} });
  if (record === 'match') {
    const configKeyHash = createHash('sha256')
      .update(SEB_URL + CONFIG_KEY)
      .digest('hex');
    await recorder.attestSeb(keys.checkpoint, { url: SEB_URL, configKeyHash });
  }
  return recorder.type('int x;\n').exportProof() as unknown as ProofFile;
}

const verify = (proof: ProofFile, options: VerifyProofOptions = {}) =>
  verifyProof(proof, {
    mode: 'fast',
    signedCheckpointKeyRegistry: [keys.checkpointEntry],
    examAuthorityKeyRegistry: [keys.examAuthorityEntry],
    examPackage: sebExam.file,
    ...options,
  });

describe('verifyProof with the SEB requirement (#1053)', () => {
  it('leaves the policy and the result shape unchanged when the requirement is not set', async () => {
    const result = await verify(await submission('absent'));

    expect(result.valid).toBe(true);
    expect(result.policy).not.toHaveProperty('sebApplied');
    expect(result).not.toHaveProperty('seb');
  });

  it('accepts a proof whose record matches a Config Key of the exam package', async () => {
    const result = await verify(await submission('match'), { requireSeb: true });

    expect([result.valid, result.policy.violations, result.seb?.code]).toEqual([true, [], 'seb-match']);
  });

  it('fails a proof opened outside SEB as a policy violation while keeping the integrity', async () => {
    const result = await verify(await submission('absent'), { requireSeb: true });

    expect([result.valid, result.integrityValid]).toEqual([false, true]);
    expect(result.assurance.integrity).not.toBe('failed');
    expect(result.policy.violations.map((v) => v.code)).toEqual(['seb-opened-outside']);
  });

  it('gives the reason of the violation as the error message, not the success message of the chain', async () => {
    const result = await verify(await submission('none'), { requireSeb: true });

    expect(result.errorMessage).toBe(result.policy.violations[0]?.message);
    expect(result.policy.violations[0]?.code).toBe('seb-not-recorded');
  });

  it('does not accept a proof when no exam package was given, since nothing was compared', async () => {
    const result = await verify(await submission('match'), { requireSeb: true, examPackage: undefined });

    expect(result.valid).toBe(false);
    expect(result.policy.violations.map((v) => v.code)).toEqual(['seb-package-not-provided']);
  });

  it('keeps the reason in the evidence when the binding failed, where the policy is not evaluated', async () => {
    const result = await verify(await submission('match'), { requireSeb: true, examPackage: otherExam.file });

    expect([result.valid, result.policy.evaluated, result.policy.violations]).toEqual([false, false, []]);
    expect(result.seb?.code).toBe('seb-binding-not-verified');
  });

  it('adds its violation after the ones of the other requirements', async () => {
    const result = await verify(await submission('none'), {
      requireSeb: true,
      requireScreenShare: true,
      requireSignedCheckpoints: true,
    });

    expect(result.policy.violations.map((v) => v.code)).toEqual([
      'signed-checkpoints-missing',
      'screen-share-not-recorded',
      'seb-not-recorded',
    ]);
  });

  it('does not compare or evaluate anything for a proof whose content was replaced', async () => {
    const proof = await submission('match');
    proof.content += 'tampered';
    const result = await verify(proof, { requireSeb: true });

    expect([result.valid, result.policy.evaluated, result.policy.violations]).toEqual([false, false, []]);
    expect(result).not.toHaveProperty('seb');
  });
});
