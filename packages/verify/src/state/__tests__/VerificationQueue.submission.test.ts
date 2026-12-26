/**
 * VerificationQueue が Worker に読ませた提出物 (ZIP・JSON 単体) の扱い (#1264)。
 *
 * 読めた提出物は Worker が持ち、その proof の項目は proof を送らずに提出物の位置で指す。Worker を作り直したら新しい Worker は
 * 提出物を持たないので proof を送る。読み込みの途中で作り直したら読ませ直す。提出物の項目がすべて済み、すべて渡し終えたら
 * (`endSubmission`) Worker に手放させる。
 *
 * `globalThis.Worker` を postMessage / terminate を記録するモックに差し替えて見る (本物の読み込み・検証は走らせない)。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExamPackageManifest } from '@typedcode/shared';
import type { SubmissionReading } from '../../services/submissionReading.js';
import type { ProofFile, VerificationResultData } from '../../types.js';
import type { WorkerRequest, WorkerResponse } from '../../workers/verificationWorkerCore.js';
import { MAX_CONSECUTIVE_WORKER_FAILURES, VerificationQueue } from '../VerificationQueue.js';

class MockWorker {
  static instances: MockWorker[] = [];
  onmessage: ((event: { data: WorkerResponse }) => void) | null = null;
  onerror: ((error: { message: string }) => void) | null = null;
  posted: WorkerRequest[] = [];
  terminated = false;

  constructor() {
    MockWorker.instances.push(this);
  }

  postMessage(message: WorkerRequest): void {
    this.posted.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  fail(message = 'Failed to fetch dynamically imported module'): void {
    this.onerror?.({ message });
  }

  respond(message: WorkerResponse): void {
    this.onmessage?.({ data: message });
  }
}

const READABLE: SubmissionReading = {
  status: 'readable',
  kind: 'zip',
  proofs: [{ path: 'a_proof.json' }, { path: 'b_proof.json' }],
  unreadable: [],
  paths: ['a_proof.json', 'b_proof.json'],
  files: [],
  classAttachments: [],
};
const NO_PROOF: SubmissionReading = {
  status: 'unreadable',
  code: 'no-proof',
  message: 'No proof file found in ZIP',
  paths: [],
  files: [],
};
const RESULT = { valid: true } as VerificationResultData;
const BYTES = new Uint8Array([0x50, 0x4b, 3, 4]);

function proofOf(events: number): ProofFile {
  return { proof: { events: Array.from({ length: events }, (_, i) => ({ sequence: i })) } } as unknown as ProofFile;
}

function currentWorker(): MockWorker {
  const worker = MockWorker.instances.at(-1);
  if (!worker) throw new Error('no worker was created');
  return worker;
}

function setup() {
  const queue = new VerificationQueue();
  const onComplete = vi.fn();
  const onError = vi.fn();
  queue.setOnComplete(onComplete);
  queue.setOnError(onError);
  queue.setOnCancelled(vi.fn());
  queue.setOnProgress(vi.fn());
  queue.initialize();
  return { queue, onComplete, onError };
}

/** いまの Worker に送られた読み込みの要求 (最後のもの) */
function lastRead(worker = currentWorker()): Extract<WorkerRequest, { type: 'read' }> {
  const read = worker.posted.filter((m) => m.type === 'read').at(-1);
  if (read?.type !== 'read') throw new Error('no read was posted');
  return read;
}

/** 提出物を読ませ、いまの Worker から `reading` を返す。読み込みの ID を返す */
async function read(queue: VerificationQueue, reading: SubmissionReading = READABLE): Promise<string> {
  const pending = queue.readSubmission(BYTES, 'zip');
  currentWorker().respond({ type: 'read-result', id: lastRead().id, reading });
  return (await pending).id;
}

/** 提出物の `index` 件目の proof (イベント数 `events`) を並べる */
function enqueueOf(queue: VerificationQueue, id: string, submission: string, index: number, events = 1): void {
  queue.enqueue({ id, filename: id, rawData: JSON.stringify(proofOf(events)), submission: { id: submission, index } });
}

function verifyRequests(worker = currentWorker()) {
  return worker.posted.filter((m) => m.type === 'verify');
}

function forgets(): string[] {
  return MockWorker.instances.flatMap((w) => w.posted.flatMap((m) => (m.type === 'forget' ? [m.id] : [])));
}

describe('VerificationQueue with submissions read by the worker (#1264)', () => {
  const originalWorker = globalThis.Worker;

  beforeEach(() => {
    MockWorker.instances = [];
    globalThis.Worker = MockWorker as unknown as typeof Worker;
  });

  afterEach(() => {
    globalThis.Worker = originalWorker;
  });

  it('resolves a read with the reading the worker returns for the bytes it was sent', async () => {
    const { queue } = setup();

    const pending = queue.readSubmission(BYTES, 'json');
    const request = lastRead();
    currentWorker().respond({ type: 'read-result', id: request.id, reading: READABLE });

    expect(request).toEqual({ type: 'read', id: request.id, input: BYTES, format: 'json' });
    await expect(pending).resolves.toEqual({ id: request.id, reading: READABLE });
  });

  it('points a proof of a submission the worker holds at its place instead of sending the proof', async () => {
    const { queue } = setup();
    const submission = await read(queue);

    enqueueOf(queue, 'b', submission, 1);

    const [request] = verifyRequests();
    expect(request).toMatchObject({ id: 'b', submission: { id: submission, index: 1 } });
    expect(request).not.toHaveProperty('proofData');
  });

  it('sends the proof of a submission whose worker was replaced, since the new worker does not hold it', async () => {
    const { queue } = setup();
    const submission = await read(queue);
    enqueueOf(queue, 'a', submission, 0);
    enqueueOf(queue, 'b', submission, 1, 5);

    queue.cancel('a');

    const [request] = verifyRequests();
    expect(request).toMatchObject({ id: 'b', proofData: proofOf(5) });
    expect(request).not.toHaveProperty('submission');
  });

  it('sends the proof of a submission the worker could not read', async () => {
    const { queue } = setup();
    const submission = await read(queue, NO_PROOF);

    enqueueOf(queue, 'a', submission, 0, 3);

    expect(verifyRequests()[0]).toMatchObject({ id: 'a', proofData: proofOf(3) });
  });

  it('lets the worker forget a submission once every proof of it is verified', async () => {
    const { queue } = setup();
    const submission = await read(queue);
    enqueueOf(queue, 'a', submission, 0);
    enqueueOf(queue, 'b', submission, 1);
    queue.endSubmission(submission);

    currentWorker().respond({ type: 'result', id: 'a', result: RESULT });
    const afterFirst = forgets();
    currentWorker().respond({ type: 'result', id: 'b', result: RESULT });

    expect({ afterFirst, afterLast: forgets() }).toEqual({ afterFirst: [], afterLast: [submission] });
  });

  it('keeps a submission in the worker until all of its proofs were handed over', async () => {
    const { queue } = setup();
    const submission = await read(queue);
    enqueueOf(queue, 'a', submission, 0);
    currentWorker().respond({ type: 'result', id: 'a', result: RESULT });
    const beforeEnd = forgets();

    queue.endSubmission(submission);

    expect({ beforeEnd, afterEnd: forgets() }).toEqual({ beforeEnd: [], afterEnd: [submission] });
  });

  it.each<[string, (queue: VerificationQueue) => void]>([
    ['removed', (queue) => queue.remove('b')],
    ['cancelled', (queue) => queue.cancel('b')],
    ['cleared', (queue) => queue.clear()],
  ])('lets the worker forget a submission whose waiting proof was %s', async (_label, drop) => {
    const { queue } = setup();
    const submission = await read(queue);
    enqueueOf(queue, 'a', submission, 0);
    enqueueOf(queue, 'b', submission, 1, 5);
    queue.endSubmission(submission);

    drop(queue);
    currentWorker().respond({ type: 'result', id: 'a', result: RESULT });

    expect(forgets()).toEqual([submission]);
  });

  it('sends the proof when re-verifying with an exam package a proof of a submission the worker already forgot', async () => {
    const { queue } = setup();
    const submission = await read(queue);
    enqueueOf(queue, 'a', submission, 0);
    queue.endSubmission(submission);
    currentWorker().respond({ type: 'result', id: 'a', result: RESULT });
    const manifest = { examId: 'x' } as unknown as ExamPackageManifest;

    queue.reverifyWithManifest('a', manifest, proofOf(2));

    expect(verifyRequests().at(-1)).toMatchObject({ id: 'a', proofData: proofOf(2), manifest });
  });

  it('reads again with a new worker when the worker is replaced during a read', async () => {
    const { queue } = setup();
    queue.enqueue({ id: 'x', filename: 'x', rawData: JSON.stringify(proofOf(1)) });
    const first = currentWorker();
    const pending = queue.readSubmission(BYTES, 'zip');
    const { id } = lastRead(first);

    queue.cancel('x');
    first.respond({ type: 'read-result', id, reading: NO_PROOF });
    currentWorker().respond({ type: 'read-result', id: lastRead().id, reading: READABLE });

    expect(currentWorker()).not.toBe(first);
    await expect(pending).resolves.toEqual({ id, reading: READABLE });
  });

  it('reads again with a new worker when the worker fails during a read', async () => {
    const { queue } = setup();
    const pending = queue.readSubmission(BYTES, 'zip');
    const first = currentWorker();

    first.fail();
    currentWorker().respond({ type: 'read-result', id: lastRead().id, reading: READABLE });

    expect(currentWorker()).not.toBe(first);
    await expect(pending).resolves.toMatchObject({ reading: READABLE });
  });

  it('rejects a read when the worker keeps failing', async () => {
    const { queue } = setup();
    const pending = queue.readSubmission(BYTES, 'zip');

    for (let i = 0; i < MAX_CONSECUTIVE_WORKER_FAILURES; i++) currentWorker().fail('boom');

    await expect(pending).rejects.toThrow('Worker error: boom');
  });

  it('rejects a read when no worker can be created', async () => {
    globalThis.Worker = class {
      constructor() {
        throw new Error('blocked');
      }
    } as unknown as typeof Worker;
    const queue = new VerificationQueue();

    await expect(queue.readSubmission(BYTES, 'zip')).rejects.toThrow('Worker error: blocked');
  });

  it('rejects a read the worker could not do', async () => {
    const { queue } = setup();
    const pending = queue.readSubmission(BYTES, 'zip');

    currentWorker().respond({ type: 'read-error', id: lastRead().id, error: 'out of memory' });

    await expect(pending).rejects.toThrow('out of memory');
  });

  it('rejects the reads in progress when the queue is terminated', async () => {
    const { queue } = setup();
    const pending = queue.readSubmission(BYTES, 'zip');

    queue.terminate();

    await expect(pending).rejects.toThrow('Verification queue terminated');
  });
});
