/**
 * typing-proof@2 の proof と exam-package@2 を verify-cli が検証できる (#933 / #1141)。
 *
 * 仕様ごとの振り分け (`verifyProof`) と、新仕様の結果を既存の出力 (三層保証・`--result-json`・exit code の元の `valid`) へ
 * 写す部分を、shared の凍結 proof (読むだけ。作り直さない) で固定する。鍵は registry に無いので、`verifyProof` の
 * 注入口 (`signedCheckpointKeyRegistry` / `examAuthorityKeyRegistry`。CLI のフラグには無い) にこのテストの中だけで渡す。
 * 実プロセスの exit code と `--result-json` は `cliSpecV2.test.ts`。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import type { CheckpointPublicKey, ProofFile } from '@typedcode/shared';
import { formatResult } from '../output.js';
import { buildResultEntry } from '../resultJson.js';
import { verifyProof, type CLIVerificationResult, type VerifyProofOptions } from '../verify.js';
import { frozenKeyOptions, loadFrozen, loadFrozenProof, type FrozenProofName } from './helpers/frozenV2.js';
import { buildPostHocV2Fixture, type PostHocV2Fixture } from './helpers/postHocV2.js';
import { fixture } from './helpers/runCli.js';
import { readFileSync } from 'node:fs';

const EXPECTED_HISTORY = {
  casual: [{ sequence: 2, language: 'python' }],
  session: [{ sequence: 3, language: 'c' }],
  exam: [{ sequence: 2, language: 'c' }],
} as const;

/** 凍結 proof を検証する。exam は正しい問題パッケージを渡す */
function verifyFrozen(
  name: FrozenProofName,
  options: VerifyProofOptions = {},
  proof: ProofFile = loadFrozenProof(name)
): Promise<CLIVerificationResult> {
  return verifyProof(proof, {
    ...frozenKeyOptions(),
    ...(name === 'exam' ? { examPackage: loadFrozen('exam.package.json') } : {}),
    ...options,
  });
}

describe.each<[FrozenProofName, 'full' | 'fast']>([
  ['casual', 'full'],
  ['casual', 'fast'],
  ['session', 'full'],
  ['session', 'fast'],
  ['exam', 'full'],
  ['exam', 'fast'],
])('the frozen typing-proof@2 %s proof in %s mode', (name, mode) => {
  it('passes, and the result names the spec and the language history recorded in the chain', async () => {
    const result = await verifyFrozen(name, { mode });
    const entry = buildResultEntry(name, result.valid, result);

    expect(result.valid).toBe(true);
    expect(entry).toMatchObject({
      valid: true,
      integrityValid: true,
      failedCheck: null,
      errorMessage: null,
      spec: 'typing-proof@2',
      languageHistory: EXPECTED_HISTORY[name],
    });
  });

  it('reaches the same integrity in both modes, since the spec has no PoSW to skip', async () => {
    const result = await verifyFrozen(name, { mode });

    expect({ poswSkipped: result.poswSkipped, integrity: result.assurance.integrity }).toEqual({
      poswSkipped: false,
      integrity: 'proven',
    });
  });
});

describe('tampered typing-proof@2 proofs', () => {
  it('fails when only the declared language is rewritten (the chain still records the old language)', async () => {
    const proof = loadFrozenProof('casual');
    proof.language = 'javascript';

    const result = await verifyFrozen('casual', {}, proof);
    const entry = buildResultEntry('x', result.valid, result);

    expect(result.valid).toBe(false);
    expect(entry.failedCheck).toBe('metadata');
    expect(entry.errorMessage).toMatch(/language/i);
    expect(result.assurance.integrity).toBe('failed');
  });

  it('fails when an event carries a posw, which the spec does not have', async () => {
    const proof = loadFrozenProof('casual');
    Object.assign(proof.proof.events[3]!, { posw: { iterations: 1, nonce: '0', intermediateHash: '0'.repeat(64) } });

    const result = await verifyFrozen('casual', { mode: 'fast' }, proof);

    expect(result.valid).toBe(false);
    expect(result.chainValid).toBe(false);
    expect(buildResultEntry('x', false, result).failedCheck).toBe('chain');
  });

  it('fails when the final content is edited without re-chaining', async () => {
    const proof = loadFrozenProof('casual');
    proof.content = `${proof.content}x`;

    const result = await verifyFrozen('casual', {}, proof);

    expect(result.valid).toBe(false);
  });

  it('fails when a proof names a spec version this verifier does not register', async () => {
    const proof = loadFrozenProof('casual') as unknown as Record<string, unknown>;
    proof.specVersion = 3;

    const result = await verifyProof(proof as unknown as ProofFile, frozenKeyOptions());
    const entry = buildResultEntry('x', result.valid, result);

    expect(result.valid).toBe(false);
    expect(entry.failedCheck).toBe('version');
    expect(entry.spec).toBeNull();
    expect(result.errorMessage).toMatch(/Unsupported proof spec/);
  });
});

describe('exam-package@2 binding', () => {
  it('verifies the binding and reports the verified identifiers', async () => {
    const result = await verifyFrozen('exam');

    expect(result.exam).toMatchObject({
      present: true,
      packageProvided: true,
      identifiersVerified: true,
      examId: 'frozen-exam-package-2',
      problemId: 'p1',
      binding: { valid: true },
      bindingSummary: { valid: true },
    });
    expect(result.assurance.temporal).toBe('exam-t0');
  });

  it('fails with another package: a package whose signed fields were changed no longer binds the proof', async () => {
    const other = loadFrozen<Record<string, unknown>>('exam.package.json');
    other.deadline = '2999-12-30T00:00:00.000Z';

    const result = await verifyFrozen('exam', { examPackage: other });
    const entry = buildResultEntry('x', result.valid, result);

    expect(result.valid).toBe(false);
    expect(result.exam).toMatchObject({ identifiersVerified: false, binding: { valid: false } });
    expect(entry.failedCheck).toBe('other');
    expect(entry.errorMessage).toBe('the proof is not bound to the exam package');
    // 束縛の失敗は改ざんの検出でもあるので、三層保証の integrity も落ちる (legacy と同じ)
    expect(result.assurance.integrity).toBe('failed');
  });

  it('fails when the package is signed by an exam authority key this verifier does not trust', async () => {
    const result = await verifyFrozen('exam', { examAuthorityKeyRegistry: [] });

    expect(result.valid).toBe(false);
    expect(result.errorMessage).toBe('the exam package is signed by a key this verifier does not trust');
  });

  it('fails when the package is a legacy .tcexam, which cannot bind a typing-proof@2 proof', async () => {
    const legacyPackage = loadFrozen('./exam-v2.tcexam.json');

    const result = await verifyFrozen('exam', { examPackage: legacyPackage });

    expect(result.valid).toBe(false);
    expect(result.errorMessage).toBe('the exam package is not a valid exam-package@2 file');
  });

  it('keeps the exam binding unchecked, not failed, when no package is given', async () => {
    const result = await verifyProof(loadFrozenProof('exam'), frozenKeyOptions());

    expect(result.valid).toBe(true);
    expect(result.exam).toMatchObject({ present: true, packageProvided: false, identifiersVerified: false });
    expect(result.exam?.present && result.exam.binding).toBeUndefined();
    expect(result.assurance.temporal).not.toBe('exam-t0');
  });

  it('fails a proof with no exam block when a package is given (the gate is not silently disabled)', async () => {
    const result = await verifyFrozen('casual', { examPackage: loadFrozen('exam.package.json') });

    expect(result.valid).toBe(false);
    expect(result.exam).toMatchObject({
      present: false,
      packageProvided: true,
      binding: { valid: false, reason: 'Proof has no exam block' },
    });
    // ゲートの誤用であって改ざんではないので integrity は落とさない
    expect(result.assurance.integrity).toBe('proven');
  });

  it('fails a legacy proof when an exam-package@2 file is given, instead of ignoring the package', async () => {
    const legacyProof = JSON.parse(readFileSync(fixture('proofs', 'valid.json'), 'utf-8')) as ProofFile;

    const result = await verifyProof(legacyProof, { examPackage: loadFrozen('exam.package.json') });

    expect(result.valid).toBe(false);
    expect(result.exam).toMatchObject({ packageProvided: true, binding: { valid: false } });
  });
});

describe('keys and policy for typing-proof@2', () => {
  it('trusts only registry keys: the frozen test keys are unknown to the real registry', async () => {
    const result = await verifyProof(loadFrozenProof('session'), { evaluationTime: frozenKeyOptions().evaluationTime });

    expect(result.valid).toBe(false);
    expect(result.rootAnchorFailure?.code).toBe('token-unknown-key');
  });

  describe('a proof signed by a staging key (#987)', () => {
    // 凍結した session は SEB の証拠を持ち、その鍵の環境が違えば検査の失敗になる。ここは SEB の無い proof で見る
    let signed: PostHocV2Fixture;
    beforeAll(async () => {
      signed = await buildPostHocV2Fixture();
    });

    const stagingKey = (): CheckpointPublicKey => ({ ...signed.key, environment: 'staging' });
    const verifyStaging = (options: VerifyProofOptions = {}) =>
      verifyProof(signed.whileRecording, { mode: 'fast', signedCheckpointKeyRegistry: [stagingKey()], ...options });
    // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI エスケープの除去そのものが目的
    const plain = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '');

    it('stays valid without a time anchor by default, because staging evidence is absent evidence', async () => {
      const result = await verifyStaging();

      expect({
        valid: result.valid,
        integrity: result.assurance.integrity,
        temporal: result.assurance.temporal,
      }).toEqual({ valid: true, integrity: 'proven', temporal: 'unanchored' });
    });

    it('anchors the timeline with --allow-staging-keys', async () => {
      const result = await verifyStaging({ allowStagingKeys: true });

      expect({ valid: result.valid, temporal: result.assurance.temporal }).toEqual({
        valid: true,
        temporal: 'anchored',
      });
    });

    it('prints the staging key as the reason on the root anchor and anchoring lines, with the legacy wording', async () => {
      const lines = plain(formatResult(await verifyStaging())).split('\n');
      const { keyId } = stagingKey();

      expect(lines).toContain(
        `Root anchor: unanchored (session start token is signed by a staging key (${keyId}) — not counted as a time anchor; pass --allow-staging-keys to count staging keys)`
      );
      expect(lines).toContain(
        `Anchoring:   unavailable (signed checkpoints are signed by a staging key (${keyId}) — not counted as time anchors; pass --allow-staging-keys to count staging keys)`
      );
    });

    it('fails --require-signed-checkpoints on policy only', async () => {
      const result = await verifyStaging({ requireSignedCheckpoints: true });

      expect(result.valid).toBe(false);
      expect(result.integrityValid).toBe(true);
      expect(result.policy.violations.map((v) => v.code)).toEqual(['signed-checkpoints-missing']);
    });
  });

  it('anchors the timeline of the honest session proof, since the post-hoc check finds no batch signing (#939)', async () => {
    const result = await verifyFrozen('session');

    expect({
      postHoc: result.signedCheckpoints?.temporal?.postHocSuspected,
      temporal: result.assurance.temporal,
      capped: result.temporalCapped,
    }).toEqual({ postHoc: false, temporal: 'anchored', capped: undefined });
  });

  it('applies --require-signed-checkpoints: a proof without signed checkpoints fails on policy only', async () => {
    const result = await verifyFrozen('casual', { requireSignedCheckpoints: true });
    const entry = buildResultEntry('x', result.valid, result);

    expect(result.valid).toBe(false);
    expect(result.integrityValid).toBe(true);
    expect(entry).toMatchObject({
      failedCheck: 'policy',
      policyViolations: ['signed-checkpoints-missing'],
    });
  });

  it('applies --require-root-anchor: the session proof passes and the unanchored casual proof fails', async () => {
    const anchored = await verifyFrozen('session', { requireRootAnchor: true });
    const unanchored = await verifyFrozen('casual', { requireRootAnchor: true });

    expect(anchored.valid).toBe(true);
    expect(unanchored.valid).toBe(false);
    expect(unanchored.policy.violations.map((v) => v.code)).toEqual(['root-anchor-missing']);
  });
});

describe('legacy proofs go through the same spec entry', () => {
  it('names the legacy spec and has no language history, and prints no new lines', async () => {
    const legacyProof = JSON.parse(readFileSync(fixture('proofs', 'valid.json'), 'utf-8')) as ProofFile;

    const result = await verifyProof(legacyProof);
    const entry = buildResultEntry('x', result.valid, result);

    expect(result.valid).toBe(true);
    expect(entry).toMatchObject({ spec: 'legacy-typing-proof@1.2.0', languageHistory: null });
    const text = formatResult({ ...result });
    expect(text).not.toContain('Spec:');
    expect(text).not.toContain('Language history');
  });

  it('reports a legacy version without rules as unsupported, with no spec', async () => {
    const legacyProof = JSON.parse(readFileSync(fixture('proofs', 'valid.json'), 'utf-8')) as ProofFile;
    (legacyProof as { version: string }).version = '1.0.0';

    const result = await verifyProof(legacyProof);

    expect(result.spec).toBeNull();
    expect(result.support).toEqual({
      status: 'unsupported',
      declared: { version: '1.0.0' },
      code: 'version-not-registered',
    });
  });
});

describe('human output for typing-proof@2', () => {
  it('shows the spec and the language history, one line per entry', async () => {
    const result = await verifyFrozen('session', { mode: 'fast' });

    const text = formatResult({ ...result });

    expect(text).toContain('Spec:            typing-proof@2');
    expect(text).toContain('Language history: 1 entry');
    expect(text).toContain('  event #3: c');
  });

  it('says so when the language history cannot be derived', async () => {
    const result = await verifyFrozen('casual', { mode: 'fast' });

    const text = formatResult({ ...result, languageHistory: null });

    expect(text).toContain('Language history: unavailable');
  });
});

describe('the post-hoc check of a typing-proof@2 proof (#939)', () => {
  let fixture: PostHocV2Fixture;

  beforeAll(async () => {
    fixture = await buildPostHocV2Fixture();
  });

  const verifyPostHoc = (proof: ProofFile): Promise<CLIVerificationResult> =>
    verifyProof(proof, { signedCheckpointKeyRegistry: [fixture.key], evaluationTime: '2026-12-31T00:00:00.000Z' });

  it('anchors the timeline of a long session whose checkpoints were signed while it was recorded', async () => {
    const result = await verifyPostHoc(fixture.whileRecording);

    expect({ valid: result.valid, temporal: result.assurance.temporal }).toEqual({ valid: true, temporal: 'anchored' });
  });

  it('does not anchor the timeline when the same checkpoints were signed seconds apart after the session', async () => {
    const result = await verifyPostHoc(fixture.afterTheFact);

    // 署名そのものは正しいので valid は落ちない (legacy と同じく、post-hoc は時刻アンカー層だけを下げる)
    expect({ valid: result.valid, temporal: result.assurance.temporal }).toEqual({ valid: true, temporal: 'partial' });
  });

  it('names the suspected batch signing in the output, like legacy', async () => {
    const result = await verifyPostHoc(fixture.afterTheFact);

    expect(formatResult({ ...result })).toContain('Post-hoc batch signing suspected');
  });
});
