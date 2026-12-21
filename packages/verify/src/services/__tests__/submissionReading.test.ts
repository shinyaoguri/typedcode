/**
 * 検証 Web が提出物 (ZIP・JSON 単体) を verifier で読む入口 (`readSubmissionInput`) の振る舞い (#1264)。
 *
 * - ZIP は 1 回だけ読み込み、proof・同梱ソース・画像・表示だけのファイルを 1 つの展開予算で読む (verifier の不変条件 7)
 * - 読めない提出物の文言は verify-cli と同じ (同じ入力を CLI の入口 `verifyInput` に通して比べる)
 * - postMessage で移すバッファは、Worker に残す container のものではない
 */

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SubmissionReadLimits } from '@typedcode/verifier';
import { screenshotArtifactsOf } from '@typedcode/verifier/legacy-view';
import { createDirNamer } from '../../../../verify-cli/src/extractSources.js';
import { createInputRecords, verifyInput } from '../../../../verify-cli/src/verifyInput.js';
import {
  type Entries,
  bytesOf,
  forgeDeclaredSize,
  honestTab,
  totalBytes,
  zipOf,
} from '../../../../verifier/src/__tests__/submissions.js';
import { isShownPath, readSubmissionInput, type SubmissionFormat } from '../submissionReading.js';

const IMAGE = new Uint8Array([1, 2, 3, 4]);
/** 提出物に入る種類のファイルをひととおり持つ ZIP の中身 */
const ENTRIES: Entries = {
  ...honestTab('main'),
  'README.md': '# problem',
  'screenshots/manifest.json': JSON.stringify([{ filename: 'a.webp', imageHash: '0'.repeat(64) }]),
  'screenshots/a.webp': IMAGE,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('reading a submission for the verify web app (#1264)', () => {
  it('loads a ZIP once to read its proofs, sources, screenshots and the files it only shows', async () => {
    const zip = await zipOf(ENTRIES);
    const load = vi.spyOn(JSZip, 'loadAsync');

    const { reading } = await readSubmissionInput(zip, { format: 'zip' });

    expect({ loads: load.mock.calls.length, shown: reading.files.map((file) => file.path) }).toEqual({
      loads: 1,
      shown: ['main_proof.json', 'main.js', 'README.md', 'screenshots/manifest.json', 'screenshots/a.webp'],
    });
  });

  it('counts the files it only shows against the extraction budget of the proofs and sources', async () => {
    const PAD = 64;
    // 申告サイズを 1 に偽った問題文。読み込みの前の申告値の検査は通り、展開して初めて予算を超える
    const zip = forgeDeclaredSize(
      await zipOf({ ...honestTab('main'), 'README.md': new Uint8Array(PAD) }),
      'README.md',
      1
    );
    const limits = { maxTotalBytes: totalBytes(honestTab('main')) + PAD - 1 };

    const { reading } = await readSubmissionInput(zip, { format: 'zip', limits });

    expect(reading).toMatchObject({ status: 'unreadable', code: 'max-total-bytes-exceeded' });
  });

  it('hands over buffers that the container it keeps does not use', async () => {
    const { reading, container, transfer } = await readSubmissionInput(await zipOf(ENTRIES), { format: 'zip' });

    structuredClone(reading, { transfer });

    expect({
      images: [...screenshotArtifactsOf(container!)!.images.values()].map((bytes) => bytes.byteLength),
      sources: container!.sources.map((source) => source.bytes.byteLength),
    }).toEqual({ images: [IMAGE.length], sources: [bytesOf(ENTRIES['main.js']!).length] });
  });

  it.each([
    ['screenshots/manifest.json', true],
    ['screenshots/a.webp', true],
    ['screenshots/notes.txt', false],
    ['b/c.png', true],
    ['b/notes.txt', true],
    ['main_proof.json', true],
    ['bin/main.exe', false],
  ])('shows %s: %s', (path, shown) => {
    expect(isShownPath(path)).toBe(shown);
  });
});

describe('the reason a submission cannot be read is the one verify-cli gives (#1264)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  /** CLI の入口に通したときの、読めない理由 */
  async function cliReason(
    name: string,
    bytes: Uint8Array,
    limits?: SubmissionReadLimits
  ): Promise<string | undefined> {
    const path = join(mkdtempSync(join(tmpdir(), 'tc-verify-reading-')), name);
    writeFileSync(path, bytes);
    const records = createInputRecords();
    await verifyInput(
      path,
      {
        multiInput: false,
        verify: { mode: 'fast' },
        dirNamer: createDirNamer(),
        analysisBundle: false,
        aggregateBundle: false,
        limits,
      },
      records
    );
    return records.summary[0]?.reason;
  }

  const zipWithPrefix = async () => {
    const zip = await zipOf(honestTab('main'));
    const bytes = new Uint8Array(zip.length + 4);
    bytes.set(bytesOf('SFX!'));
    bytes.set(zip, 4);
    return bytes;
  };

  it.each<[string, string, () => Promise<Uint8Array> | Uint8Array, SubmissionReadLimits?]>([
    ['a .zip file that is not a ZIP', 'export.zip', () => bytesOf('not a zip')],
    ['a ZIP with data before its first entry', 'export.zip', zipWithPrefix],
    ['a truncated ZIP', 'export.zip', async () => (await zipOf(honestTab('main'))).slice(0, 200)],
    ['a ZIP over the byte limit', 'export.zip', () => zipOf(honestTab('main')), { maxTotalBytes: 10 }],
    [
      'a ZIP that goes over the byte limit only once inflated',
      'export.zip',
      async () =>
        forgeDeclaredSize(await zipOf({ ...honestTab('main'), 'notes.txt': new Uint8Array(64) }), 'notes.txt', 1),
      { maxTotalBytes: totalBytes(honestTab('main')) + 63 },
    ],
    ['a ZIP without a proof', 'export.zip', () => zipOf({ 'notes.txt': 'x' })],
    ['a .json file that is a ZIP', 'main_proof.json', () => zipOf(honestTab('main'))],
    ['malformed JSON', 'main_proof.json', () => bytesOf('{"proof":')],
    ['JSON that is not a proof', 'main_proof.json', () => bytesOf('{"hello":1}')],
    [
      'JSON over the byte limit',
      'main_proof.json',
      () => bytesOf(honestTab('main')['main_proof.json'] as string),
      {
        maxTotalBytes: 10,
      },
    ],
  ])('for %s', async (_label, name, input, limits) => {
    const bytes = await input();
    const format: SubmissionFormat = name.endsWith('.zip') ? 'zip' : 'json';

    const { reading } = await readSubmissionInput(bytes, { format, limits });

    expect(reading).toMatchObject({ status: 'unreadable', message: await cliReason(name, bytes, limits) });
  });
});
