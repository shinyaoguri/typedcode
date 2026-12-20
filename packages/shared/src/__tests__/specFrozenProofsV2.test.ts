/**
 * typing-proof@2 の凍結 proof を仕様別の入口で検証し、結果を `expected.json` と照合する (#1141 受け入れ条件 1〜3)。
 *
 * fixture は `fixtures/frozen-proofs/typing-proof-2/` (読むだけで作り直さない。README.md)。full と fast の両方で、support・
 * 整合性・各検査・limitations・trust.keys と、記録の突き合わせの件数が期待値と一致することを固定する。続けて、凍結 proof を
 * 1 か所だけ書き換えた写しが、決まった検査で落ちることを見る。
 * 落ちたら fixture ではなく検証器 (か記録側と共有する式) が既存の typing-proof@2 の proof を壊している。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  verifyProofBySpec,
  type CheckpointPublicKey,
  type SpecVerificationContext,
  type SpecVerificationResult,
  type TypingProofV2Detail,
} from '../index.js';
import type { ExportedProofV2 } from '../types.js';

// happy-dom の URL は file: を扱えないので、パスは node:path で組み立てる
const DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'frozen-proofs', 'typing-proof-2');

function load<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), 'utf-8')) as T;
}

type Fixture = 'casual' | 'session';
type Mode = 'full' | 'fast';
type Expected = { evaluationTime: string } & Record<Fixture, Record<Mode, unknown>>;

const expected = load<Expected>('expected.json');
const loadProof = (fixture: Fixture): ExportedProofV2 => load<ExportedProofV2>(`${fixture}.proof.json`);

function context(mode: Mode): SpecVerificationContext {
  return {
    mode,
    trust: {
      checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
      checkpointKeys: [load<CheckpointPublicKey>('checkpoint-key.json')],
      examAuthorityKeys: [],
    },
    evaluationTime: expected.evaluationTime,
  };
}

/** 記録の突き合わせの件数 (`detail` の形が増えても期待値を変えずに済むよう、件数だけを比べる) */
function recordCounts(result: SpecVerificationResult) {
  const { replacements, checkpointReceipts, sebAttestations } = result.detail as TypingProofV2Detail;
  return {
    replacements: {
      edits: replacements?.editCount,
      records: replacements?.recordCount,
      unrecorded: replacements?.unrecorded.length,
    },
    receipts: { count: checkpointReceipts?.count, lowerBounds: checkpointReceipts?.lowerBounds.length },
    sebAttestations: { count: sebAttestations?.count, verified: sebAttestations?.verifiedEventIndexes.length },
  };
}

describe.each<[Fixture, Mode]>([
  ['casual', 'full'],
  ['casual', 'fast'],
  ['session', 'full'],
  ['session', 'fast'],
])('verifyProofBySpec on the frozen typing-proof@2 %s proof in %s mode', (fixture, mode) => {
  it('matches the expected support, integrity, checks, limitations, trusted keys and record counts', async () => {
    const result = await verifyProofBySpec(loadProof(fixture), context(mode));
    expect({
      support: result.support,
      integrity: result.integrity,
      checks: result.checks,
      limitations: result.limitations,
      keys: result.trust.keys,
      records: recordCounts(result),
    }).toEqual(expected[fixture][mode]);
  });
});

describe('a frozen typing-proof@2 proof altered in one place', () => {
  /** 最初の `type` のイベントを書き換えて検証し、落ちた検査を返す */
  async function failuresAfter(
    fixture: Fixture,
    type: string,
    mutate: (event: { edit: { kind: string }; data: { query: { text: string } } }) => void
  ) {
    const proof = loadProof(fixture);
    mutate(proof.proof.events.find((event) => event.type === type) as never);
    const { integrity, checks } = await verifyProofBySpec(proof, context('full'));
    const failed = Object.entries(checks).filter(([, check]) => check.status === 'fail');
    return { integrity, failed: failed.map(([name, check]) => [name, check.code]) };
  }

  it.each(['casual', 'session'] as const)(
    'fails the chain of the %s proof when the kind of one edit is rewritten',
    async (fixture) => {
      const result = await failuresAfter(fixture, 'contentChange', (event) => {
        event.edit.kind = 'suggest';
      });
      expect(result).toEqual({ integrity: 'failed', failed: [['chain', 'hash-mismatch']] });
    }
  );

  it.each(['searchPerformed', 'replacePerformed'])(
    'fails the chain when one character of the search term in a %s event is rewritten',
    async (type) => {
      const result = await failuresAfter('casual', type, (event) => {
        event.data.query.text = '7';
      });
      expect(result).toEqual({ integrity: 'failed', failed: [['chain', 'hash-mismatch']] });
    }
  );
});
