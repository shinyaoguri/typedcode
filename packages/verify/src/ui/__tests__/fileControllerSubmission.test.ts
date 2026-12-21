// @vitest-environment happy-dom
/**
 * FileController が、検証 Worker に読ませた提出物 (ZIP・JSON 単体) の proof をキューに渡す形 (#1264)。
 *
 * Worker が読んだ提出物は Worker が持つので、proof は提出物の中の位置 (`SubmissionRef`: verifier の container の proof の順) で
 * 指す。一覧の行は ZIP の順に並べるので、行の順と位置は一致しない。proof をすべて渡し終えたら `endSubmission` で知らせる
 * (Worker が提出物を手放せるように)。読み込みは本物の `readSubmissionInput` を同じスレッドで呼び、ID だけを付ける。
 */

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import JSZip from 'jszip';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FileProcessor } from '../../services/FileProcessor.js';
import { readSubmissionInput } from '../../services/submissionReading.js';
import { UIStateManager } from '../../state/UIStateManager.js';
import { VerifyTabManager } from '../../state/VerifyTabManager.js';
import type { QueueItem } from '../../types.js';
import { FileController, type SubmissionReader } from '../controllers/FileController.js';
import { Sidebar } from '../Sidebar.js';
import { TabBar } from '../TabBar.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

// happy-dom 環境では import.meta.url が file: にならないので、パッケージルート (= cwd) から引く
const VALID = readFileSync(
  join(resolve(process.cwd(), '../verify-cli'), 'src/__tests__/fixtures/proofs/valid.json'),
  'utf-8'
);

async function zipOf(entries: Record<string, string>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  return zip.generateAsync({ type: 'uint8array' });
}

/** 本物の読み込みに、Worker が付ける読み込みの ID (`s1`) だけを足す */
const readAsWorker: SubmissionReader = async (bytes, format) => ({
  id: 's1',
  reading: (await readSubmissionInput(bytes, { format })).reading,
});

function stack(options: { generateId?: () => string } = {}) {
  mountVerifyIndexHtml();
  const calls: Array<{ enqueue: QueueItem } | { endSubmission: string }> = [];
  const setError = vi.fn();
  let n = 0;
  const tabManager = new VerifyTabManager();
  const files = new FileController({
    fileProcessor: new FileProcessor(),
    tabManager,
    uiState: new UIStateManager(),
    verificationQueue: {
      enqueue: (item: QueueItem) => calls.push({ enqueue: item }),
      endSubmission: (id: string) => calls.push({ endSubmission: id }),
    },
    readSubmission: readAsWorker,
    sidebar: new Sidebar({ onFileSelect: () => {}, onAddFile: () => {} }),
    statusBar: { setError },
    generateId: options.generateId ?? (() => `t${++n}`),
    tabBar: new TabBar({ onTabSelect: () => {}, onTabClose: () => {} }),
  } as unknown as ConstructorParameters<typeof FileController>[0]);
  /** キューへの呼び出しを、渡した proof の名前と位置・終えた提出物に縮めたもの */
  const handed = () =>
    calls.map((call) =>
      'enqueue' in call ? { filename: call.enqueue.filename, submission: call.enqueue.submission } : call
    );
  const tabs = () =>
    tabManager.getAllTabs().map(({ filename, status, isPlaintext }) => ({ filename, status, isPlaintext }));
  return { files, handed, setError, tabs };
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('handing the proofs of a submission read by the worker to the queue (#1264)', () => {
  it('points each proof of a ZIP at its place in the submission, then ends the submission', async () => {
    const { files, handed } = stack();
    // ZIP の順は b が先。verifier の container の proof はパスの順 (a が 0、b が 1)
    const zip = await zipOf({ 'b/b_proof.json': VALID, 'a_proof.json': VALID, 'broken_proof.json': '{' });

    await files.processFile(new File([zip as BlobPart], 'export.zip'));

    expect(handed()).toEqual([
      { filename: 'b_proof.json', submission: { id: 's1', index: 1 } },
      { filename: 'a_proof.json', submission: { id: 's1', index: 0 } },
      { endSubmission: 's1' },
    ]);
  });

  it('points a single proof file at the first place of its submission, then ends the submission', async () => {
    const { files, handed } = stack();

    await files.processFile(new File([VALID], 'main_proof.json'));

    expect(handed()).toEqual([
      { filename: 'main_proof.json', submission: { id: 's1', index: 0 } },
      { endSubmission: 's1' },
    ]);
  });

  it.each([
    ['a proof without its typingProofHash', { proof: { events: [] } }],
    ['a proof field that is not an object', { proof: true }],
  ])('lists a JSON file with %s as a proof that cannot be read', async (_label, json) => {
    const { files, handed, tabs } = stack();

    await files.processFile(new File([JSON.stringify(json)], 'answer.json'));

    expect({ handed: handed(), tabs: tabs() }).toEqual({
      handed: [{ endSubmission: 's1' }],
      tabs: [{ filename: 'answer.json', status: 'error', isPlaintext: undefined }],
    });
  });

  it('ends the submission even when importing it fails midway', async () => {
    let n = 0;
    const { files, handed, setError } = stack({
      generateId: () => {
        if (++n === 3) throw new Error('boom');
        return `t${n}`;
      },
    });
    const zip = await zipOf({ 'a_proof.json': VALID, 'b_proof.json': VALID });

    await files.processFile(new File([zip as BlobPart], 'export.zip'));

    expect({ handed: handed(), failed: setError.mock.calls.length }).toEqual({
      handed: [{ filename: 'a_proof.json', submission: { id: 's1', index: 0 } }, { endSubmission: 's1' }],
      failed: 1,
    });
  });
});
