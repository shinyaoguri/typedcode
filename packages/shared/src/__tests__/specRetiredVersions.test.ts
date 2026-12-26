/**
 * 読み書きをやめた `typing-proof@1` の組 (#1403、ADR-0069 決定 8) を、どの入口も「対応していない版」として断ること。
 *
 * 素材は `@1` を読んでいた頃に作った固定ベクタと凍結 proof (`fixtures/{frozen-proofs,spec-vectors}/typing-proof-1/`)。
 * 作り直さない。どれも当時の検証器では正しい証拠だったので、断る理由は中身の誤りではなく版だけになる。
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  parseExamPackageV2,
  verifyProofBySpec,
  type CheckpointPublicKey,
  type ExamAuthorityKey,
  type SpecVerificationContext,
} from '../index.js';
import { REGISTERED_SPEC_IDS } from '../specs/types.js';
import { importVerifyKeyV1 } from '../specs/typingProofV1/index.js';
import { verifySessionTokenV2, verifySignedCheckpointV2 } from '../specs/typingProofV2/index.js';
import { loadFrozenFixture } from './fixtures/frozenProofFixtures.js';
import sessionToken from './fixtures/spec-vectors/typing-proof-1/session-token.json' with { type: 'json' };
import signedCheckpoint from './fixtures/spec-vectors/typing-proof-1/signed-checkpoint.json' with { type: 'json' };

type Fixture = 'casual' | 'session' | 'exam';
type Mode = 'full' | 'fast';

const load = <T>(name: string): T => loadFrozenFixture<T>(`typing-proof-1/${name}`);

/** `@1` を読んでいた頃に `proven` / `partial` になった信頼材料をすべて渡す */
function context(mode: Mode): SpecVerificationContext {
  return {
    mode,
    trust: {
      checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
      checkpointKeys: [load<CheckpointPublicKey>('checkpoint-key.json')],
      examAuthorityKeys: [load<ExamAuthorityKey>('exam-authority-key.json')],
    },
    evaluationTime: '2026-12-10T00:00:00.000Z',
    examPackage: load<unknown>('exam.package.json'),
  };
}

const PROOFS: Array<[Fixture, Mode]> = [
  ['casual', 'full'],
  ['casual', 'fast'],
  ['session', 'full'],
  ['session', 'fast'],
  ['exam', 'full'],
  ['exam', 'fast'],
];

describe('the frozen typing-proof@1 proofs', () => {
  it.each(PROOFS)('are unsupported, not failed (%s, %s mode)', async (fixture, mode) => {
    const result = await verifyProofBySpec(load<unknown>(`${fixture}.proof.json`), context(mode));
    expect(result.support).toEqual({
      status: 'unsupported',
      declared: { kind: 'typing-proof', specVersion: 1 },
      code: 'kind-not-registered',
    });
    expect(result.integrity).not.toBe('failed');
  });

  it.each(PROOFS)('are not checked by the rules of another version (%s, %s mode)', async (fixture, mode) => {
    const { checks } = await verifyProofBySpec(load<unknown>(`${fixture}.proof.json`), context(mode));
    expect(new Set(Object.values(checks).map((check) => check.status))).toEqual(new Set(['not-checked']));
  });
});

describe('the companions of typing-proof@1', () => {
  const refused = { valid: false, code: 'spec-version-mismatch' };

  it('refuses the signed session-token@1 of the fixed vectors', async () => {
    const key = await importVerifyKeyV1(sessionToken.publicKeyJwk);
    expect(await verifySessionTokenV2(sessionToken.envelope, key)).toEqual(refused);
  });

  it('refuses every signed-checkpoint@1 of the fixed vectors', async () => {
    const key = await importVerifyKeyV1(signedCheckpoint.publicKeyJwk);
    const results = await Promise.all(
      signedCheckpoint.checkpoints.map(({ envelope }) => verifySignedCheckpointV2(envelope, key))
    );
    expect(results).toEqual(signedCheckpoint.checkpoints.map(() => refused));
  });

  it('names the version of the exam-package@1 file it refuses', () => {
    expect(parseExamPackageV2(load<unknown>('exam.package.json'))).toMatchObject({ ok: false, unsupportedVersion: 1 });
  });

  it('leaves only legacy 1.2.0 and typing-proof@2 in the registry', () => {
    expect(REGISTERED_SPEC_IDS).toEqual(['legacy-typing-proof@1.2.0', 'typing-proof@2']);
  });
});
