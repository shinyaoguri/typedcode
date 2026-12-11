/**
 * typing-proof@1 の凍結 proof を仕様別の入口で検証し、結果を `expected.json` と照合する (#914 受け入れ条件 4)。
 *
 * fixture は `fixtures/frozen-proofs/typing-proof-1/` (読むだけで作り直さない。README.md)。full と fast の
 * 両方で、support・整合性・各検査・limitations・trust.keys が期待値と一致することを固定する。
 * 落ちたら fixture ではなく検証器 (か記録側と共有する式) が既存の typing-proof@1 の proof を壊している。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  verifyProofBySpec,
  type CheckpointPublicKey,
  type ExamAuthorityKey,
  type SpecVerificationContext,
} from '../index.js';

// happy-dom の URL は file: を扱えないので、パスは node:path で組み立てる
const DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'frozen-proofs', 'typing-proof-1');

function load<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), 'utf-8')) as T;
}

type Fixture = 'casual' | 'session' | 'exam';
type Mode = 'full' | 'fast';
interface ExpectedResult {
  support: unknown;
  integrity: string;
  checks: unknown;
  limitations: string[];
  keys: unknown[];
}
type Expected = { evaluationTime: string } & Record<Fixture, Record<Mode, ExpectedResult>>;

const expected = load<Expected>('expected.json');

function context(fixture: Fixture, mode: Mode): SpecVerificationContext {
  return {
    mode,
    trust: {
      checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
      checkpointKeys: [load<CheckpointPublicKey>('checkpoint-key.json')],
      examAuthorityKeys: [load<ExamAuthorityKey>('exam-authority-key.json')],
    },
    evaluationTime: expected.evaluationTime,
    ...(fixture === 'exam' ? { examPackage: load<unknown>('exam.package.json') } : {}),
  };
}

describe.each<[Fixture, Mode]>([
  ['casual', 'full'],
  ['casual', 'fast'],
  ['session', 'full'],
  ['session', 'fast'],
  ['exam', 'full'],
  ['exam', 'fast'],
])('verifyProofBySpec on the frozen typing-proof@1 %s proof in %s mode', (fixture, mode) => {
  it('matches the expected support, integrity, checks, limitations and trusted keys', async () => {
    const result = await verifyProofBySpec(load<unknown>(`${fixture}.proof.json`), context(fixture, mode));
    expect({
      support: result.support,
      integrity: result.integrity,
      checks: result.checks,
      limitations: result.limitations,
      keys: result.trust.keys,
    }).toEqual(expected[fixture][mode]);
  });
});
