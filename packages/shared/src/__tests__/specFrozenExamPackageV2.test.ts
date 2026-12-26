/**
 * exam-package@2 で受けた試験の凍結 proof と、その問題パッケージを検証する (#1402)。
 *
 * fixture は `fixtures/frozen-proofs/exam-package-2/` (読むだけで作り直さない。README.md)。落ちたら fixture ではなく、
 * 検証器か問題パッケージの読み手が、出回った exam-package@2 を読めなくしている。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  decryptExamPackageV2,
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  examPackageCoreOfV2,
  parseExamPackageV2,
  verifyExamPackageFileV2WithRegistry,
  verifyProofBySpec,
  type CheckpointPublicKey,
  type ExamAuthorityKey,
  type ExamPackageFileV2,
  type SpecVerificationContext,
  type TypingProofV2Detail,
} from '../index.js';
import { computeExamPackageHashV2 } from '../specs/typingProofV2/examPackage.js';
import type { ExportedProofV2 } from '../types.js';

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'frozen-proofs', 'exam-package-2');
const START_TOKEN = 'H4D8W2NP';

function load<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), 'utf-8')) as T;
}

const file = load<ExamPackageFileV2>('exam.package.json');
const proof = load<ExportedProofV2>('exam.proof.json');
const authorityKeys = [load<ExamAuthorityKey>('exam-authority-key.json')];
const expected = load<{
  evaluationTime: string;
  packageHash: string;
  support: unknown;
  integrity: string;
  notApplicable: string[];
  limitations: string[];
  keys: unknown[];
  verifiedIds: unknown;
  bundle: unknown;
}>('expected.json');

const context = (examPackage: unknown): SpecVerificationContext => ({
  mode: 'full',
  trust: {
    checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
    checkpointKeys: [load<CheckpointPublicKey>('checkpoint-key.json')],
    examAuthorityKeys: authorityKeys,
  },
  evaluationTime: expected.evaluationTime,
  examPackage,
});

describe('the frozen exam-package@2', () => {
  it('is read, its signature verifies, and its packageHash is unchanged', async () => {
    expect(parseExamPackageV2(file)).toEqual({ ok: true, file });
    expect(await verifyExamPackageFileV2WithRegistry(file, authorityKeys)).toMatchObject({ valid: true });
    expect(computeExamPackageHashV2(examPackageCoreOfV2(file))).toBe(expected.packageHash);
  });

  it('opens with the supervisor code to the same problems', async () => {
    expect(await decryptExamPackageV2(file, START_TOKEN)).toMatchObject({ ok: true, bundle: expected.bundle });
  });
});

describe('the frozen exam proof bound to exam-package@2', () => {
  it('matches the expected support, integrity, checks, limitations, trusted keys and binding', async () => {
    const result = await verifyProofBySpec(proof, context(file));
    expect({
      support: result.support,
      integrity: result.integrity,
      limitations: result.limitations,
      keys: result.trust.keys,
    }).toEqual({
      support: expected.support,
      integrity: expected.integrity,
      limitations: expected.limitations,
      keys: expected.keys,
    });
    const statuses = Object.entries(result.checks).map(([name, check]) => [name, check.status]);
    expect(statuses.filter(([, status]) => status !== 'pass')).toEqual(
      expected.notApplicable.map((name) => [name, 'not-applicable'])
    );
    expect((result.detail as TypingProofV2Detail).examBinding).toMatchObject({ verifiedIds: expected.verifiedIds });
  });

  it('does not bind once the input conditions of the package are rewritten', async () => {
    const result = await verifyProofBySpec(proof, context({ ...file, input: null }));
    expect([result.integrity, result.checks.problemBinding.status]).toEqual(['failed', 'fail']);
  });
});
