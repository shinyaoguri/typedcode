/**
 * 検証 Worker の中身 (`createVerificationWorkerCore`) の振る舞い (#1264)。Worker を立てずに、メッセージを直接渡して見る。
 *
 * - `read` で読んだ提出物の proof を、その container のまま verifier の提出物の手順で検証する。結果は、同じ proof を送って
 *   proof 1 件の入口で検証したときと同じ (Worker を作り直した後の経路と同じ結論)
 * - `forget` で container を手放す
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import type { ProofFile } from '../../types.js';
import { createVerificationWorkerCore, type WorkerDefaults, type WorkerResponse } from '../verificationWorkerCore.js';

/** 実 PoSW 付きの有効 proof (`content: ok`・`language: javascript`。期待ソース名は `valid.js`) */
const VALID = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../../../../verify-cli/src/__tests__/fixtures/proofs/valid.json'),
  'utf-8'
);
const DEFAULTS: WorkerDefaults = { evaluationTime: '2026-01-01T00:00:00.000Z' };

async function zipOf(entries: Record<string, string>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  return zip.generateAsync({ type: 'uint8array' });
}

function core(defaults: WorkerDefaults = DEFAULTS) {
  const posted: WorkerResponse[] = [];
  const handle = createVerificationWorkerCore((message) => posted.push(message), defaults);
  return { posted, handle };
}

/** 提出物を読ませ、読み込みの ID を返す */
async function readZip(handle: ReturnType<typeof core>['handle'], id = 's1'): Promise<string> {
  await handle({
    type: 'read',
    id,
    input: await zipOf({ 'valid_proof.json': VALID, 'valid.js': 'ok' }),
    format: 'zip',
  });
  return id;
}

function resultOf(posted: WorkerResponse[], id: string): unknown {
  const message = posted.find((m) => m.id === id && (m.type === 'result' || m.type === 'error'));
  return message?.type === 'result' ? message.result : message;
}

describe('verification worker core (#1264)', () => {
  it('answers a read with the reading of the submission', async () => {
    const { posted, handle } = core();

    await readZip(handle);

    expect(posted).toEqual([
      expect.objectContaining({
        type: 'read-result',
        id: 's1',
        reading: expect.objectContaining({ status: 'readable', proofs: [{ path: 'valid_proof.json' }] }),
      }),
    ]);
  });

  it('verifies a proof of a submission it read to the same result as the proof sent on its own', async () => {
    const { posted, handle } = core();
    const submission = await readZip(handle);

    await handle({ type: 'verify', id: 'held', submission: { id: submission, index: 0 }, mode: 'full' });
    await handle({ type: 'verify', id: 'sent', proofData: JSON.parse(VALID) as ProofFile, mode: 'full' });

    expect(resultOf(posted, 'held')).toEqual(resultOf(posted, 'sent'));
  });

  it('locates the broken event the same way for a proof of a submission it read and for a proof sent on its own', async () => {
    const proof = JSON.parse(VALID) as ProofFile;
    proof.proof!.events[1]!.timestamp += 0.5;
    const { posted, handle } = core();
    const input = await zipOf({ 'valid_proof.json': JSON.stringify(proof), 'valid.js': 'ok' });
    await handle({ type: 'read', id: 's1', input, format: 'zip' });

    await handle({ type: 'verify', id: 'held', submission: { id: 's1', index: 0 }, mode: 'full' });
    await handle({ type: 'verify', id: 'sent', proofData: proof, mode: 'full' });

    expect(resultOf(posted, 'held')).toMatchObject({ chainBrokenAt: 1 });
    expect(resultOf(posted, 'held')).toEqual(resultOf(posted, 'sent'));
  });

  it('reports chain progress while verifying a proof of a submission it read', async () => {
    const { posted, handle } = core();
    const submission = await readZip(handle);

    await handle({ type: 'verify', id: 'held', submission: { id: submission, index: 0 }, mode: 'full' });

    expect(posted.flatMap((m) => (m.type === 'progress' ? [m.phase] : []))).toContain('chain');
  });

  it('cannot verify a proof of a submission it was told to forget', async () => {
    const { posted, handle } = core();
    const submission = await readZip(handle);

    await handle({ type: 'forget', id: submission });
    await handle({ type: 'verify', id: 'held', submission: { id: submission, index: 0 }, mode: 'full' });

    expect(resultOf(posted, 'held')).toEqual({ type: 'error', id: 'held', error: 'Proof data not found' });
  });

  it('answers a read that throws with a read error', async () => {
    const { posted, handle } = core({ ...DEFAULTS, limits: { maxTotalBytes: -1 } });

    await readZip(handle);

    expect(posted).toEqual([{ type: 'read-error', id: 's1', error: expect.stringContaining('maxTotalBytes') }]);
  });
});
