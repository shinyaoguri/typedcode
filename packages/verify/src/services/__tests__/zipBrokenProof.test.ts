/**
 * ZIP 内の壊れた `*_proof.json` を通常の JSON として並べない (#292)。
 *
 * かつて Web の ZIP の読み込みは、JSON.parse に失敗した `*_proof.json` を黙って plaintext (= success) として
 * 取り込んだ。壊れた proof が赤にならず、ただの JSON として一覧に紛れた。契約: proof の命名に当たるのに
 * proof として読めないファイルは、読み込みの結果の `unreadable` に残し、取り込み側が error にする。
 * 命名に当たらない JSON (設定など) は `proofs` にも `unreadable` にも入れない (表示だけのファイル)。
 */

import { describe, expect, it } from 'vitest';
import { zipOf } from '../../../../verifier/src/__tests__/submissions.js';
import { readSubmissionInput } from '../submissionReading.js';

const VALID = JSON.stringify({ language: 'typescript', proof: { events: [] } });

async function readZip(entries: Record<string, string>) {
  const { reading } = await readSubmissionInput(await zipOf(entries), { format: 'zip' });
  if (reading.status !== 'readable') throw new Error(reading.message);
  return {
    proofs: reading.proofs.map((proof) => proof.path),
    unreadable: Object.fromEntries(reading.unreadable.map(({ path, code }) => [path, code])),
    shown: reading.files.map((file) => file.path),
  };
}

describe('a ZIP with broken proofs (#292)', () => {
  it('reports a malformed *_proof.json as an unreadable proof, still showing its file', async () => {
    const zip = await readZip({ 'a_proof.json': VALID, 'b_proof.json': '{"proof":' });

    expect(zip).toEqual({
      proofs: ['a_proof.json'],
      unreadable: { 'b_proof.json': 'invalid-json' },
      shown: ['a_proof.json', 'b_proof.json'],
    });
  });

  it('reports well-formed JSON without proof structure under a proof name as an unreadable proof', async () => {
    const zip = await readZip({ 'a_proof.json': VALID, 'b_proof.json': '{"hello":1}' });

    expect(zip).toMatchObject({ proofs: ['a_proof.json'], unreadable: { 'b_proof.json': 'not-a-proof' } });
  });

  it('applies to the duplicate-name form (main_proof_1.json) and to subfolders', async () => {
    const zip = await readZip({ 'a_proof.json': VALID, 'main_proof_1.json': '{', 'sub/x_proof.json': '[]' });

    expect(zip.unreadable).toEqual({ 'main_proof_1.json': 'invalid-json', 'sub/x_proof.json': 'not-a-proof' });
  });

  it('does not count unrelated JSON as a proof, valid or not', async () => {
    const zip = await readZip({ 'a_proof.json': VALID, 'tab-switches.json': '[]', 'settings.json': '{broken' });

    expect(zip).toEqual({
      proofs: ['a_proof.json'],
      unreadable: {},
      shown: ['a_proof.json', 'tab-switches.json', 'settings.json'],
    });
  });
});
