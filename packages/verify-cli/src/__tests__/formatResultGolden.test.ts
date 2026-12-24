/**
 * 固定の proof を検証したときの表示の全文 (#1347)。
 *
 * `formatResult` を節ごとの関数に分けた前後で、出力が 1 文字も変わらないことを、分ける前の出力を `fixtures/output/*.txt` に
 * 置いて固定する。節の並び・空行・字下げまで見る。個々の行の意味と、proof の凍結では作れない組み合わせは `output.test.ts`。
 * 文言や節を意図して変えたときは `npx vitest run formatResultGolden -u` で書き直し、差分を確かめる。
 *
 * 所要時間は実行のたびに変わるので、検証の後で固定の値に置き換える。
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { CheckpointPublicKey, ProofFile } from '@typedcode/shared';
import { formatResult } from '../output.js';
import { verifyProof, type VerifyProofOptions } from '../verify.js';
import { templatedClassProof } from './helpers/classProof.js';
import { frozenKeyOptions, loadFrozen, loadFrozenProof } from './helpers/frozenV1.js';
import { fixture } from './helpers/runCli.js';

const legacy = (name: string): ProofFile => JSON.parse(readFileSync(fixture('proofs', name), 'utf-8')) as ProofFile;

/** イベントの中身だけを書き換えた proof (hash が合わない) */
function editedEvent(): ProofFile {
  const proof = legacy('valid.json');
  proof.proof.events[1]!.data = 'z';
  return proof;
}

interface Case {
  name: string;
  proof: () => ProofFile | Promise<ProofFile>;
  options?: () => VerifyProofOptions;
}

const CASES: Case[] = [
  { name: 'passed', proof: () => legacy('valid.json') },
  { name: 'passed-fast', proof: () => legacy('valid.json'), options: () => ({ mode: 'fast' }) },
  { name: 'failed', proof: editedEvent },
  { name: 'unsupported-spec', proof: () => ({ ...legacy('valid.json'), version: '9.9.9' }) as ProofFile },
  {
    name: 'exam',
    proof: () => loadFrozenProof('exam'),
    options: () => ({ ...frozenKeyOptions(), examPackage: loadFrozen('exam.package.json') }),
  },
  {
    name: 'exam-without-package',
    proof: () => loadFrozenProof('exam'),
    options: () => ({ ...frozenKeyOptions(), mode: 'fast' }),
  },
  {
    name: 'class',
    proof: async () => JSON.parse(await templatedClassProof('class-1', 'p1')) as ProofFile,
    options: () => ({ mode: 'fast' }),
  },
  {
    name: 'signed-session',
    proof: () => loadFrozen<ProofFile>('../typing-proof-2/session.proof.json'),
    options: () => ({
      signedCheckpointKeyRegistry: [loadFrozen<CheckpointPublicKey>('../typing-proof-2/checkpoint-key.json')],
    }),
  },
];

describe('the whole text formatResult prints for a fixed proof', () => {
  it.each(CASES)('is unchanged for the $name proof', async ({ name, proof, options }) => {
    const result = await verifyProof(await proof(), options?.());
    await expect(formatResult({ ...result, duration: 1.5 })).toMatchFileSnapshot(`fixtures/output/${name}.txt`);
  });
});
