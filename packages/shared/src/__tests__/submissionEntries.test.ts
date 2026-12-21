/**
 * 提出物のファイルの列 (`fileProcessing/submissionEntries.ts`。#1254)。ZIP とフォルダを同じ形にし、proof・ソース・画像を
 * 1 つの予算で読む。選び方は `readSubmissionProofs` / `readSubmissionSources` / `readScreenshotArtifacts` だけが持つ。
 */

import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import {
  ZipBudgetExceededError,
  ZipEntryLimitExceededError,
  ZipExtractionBudget,
  extractAllProofsFromZip,
  extractScreenshotArtifactsFromZip,
  extractSubmissionSourcesFromZip,
  fileSubmissionEntries,
  loadZipWithinLimits,
  readScreenshotArtifacts,
  readSubmissionProofs,
  readSubmissionSources,
  zipSubmissionEntries,
} from '../index.js';

const enc = new TextEncoder();
const PROOF = JSON.stringify({ proof: { events: [] }, typingProofHash: 'abc' });

const FILES: Record<string, string> = {
  'b_proof.json': PROOF,
  'a_proof.json': PROOF,
  'c_proof.json': '{',
  'a.js': 'a',
  'sub/b.js': 'b',
  'README.md': 'readme',
  'screenshots/manifest.json': JSON.stringify([{ filename: 'x.webp', imageHash: 'h' }]),
  'screenshots/x.webp': 'image',
};

const asMap = (files: Record<string, string>) =>
  new Map(Object.entries(files).map(([path, text]) => [path, enc.encode(text)]));

async function zipOf(files: Record<string, string>): Promise<ArrayBuffer> {
  const zip = new JSZip();
  // `file('sub/b.js')` は `sub/` のフォルダのエントリも作る
  for (const [path, text] of Object.entries(files)) zip.file(path, text);
  return zip.generateAsync({ type: 'arraybuffer' });
}

describe('the entries of a zip', () => {
  it('list the files without the folders', async () => {
    const zip = await loadZipWithinLimits(await zipOf(FILES));
    expect(Object.keys(zip.files)).toContain('sub/');

    expect(zipSubmissionEntries(zip, new ZipExtractionBudget()).paths).toEqual(new Set(Object.keys(FILES)));
  });

  it('are read with one budget: proofs, sources and screenshots are charged to the same total', async () => {
    const budget = new ZipExtractionBudget();
    const entries = zipSubmissionEntries(await loadZipWithinLimits(await zipOf(FILES)), budget);

    await readSubmissionProofs(entries);
    await readSubmissionSources(entries);
    await readScreenshotArtifacts(entries);

    const { 'README.md': _unread, ...read } = FILES;
    expect(budget.used).toBe(Object.values(read).reduce((sum, text) => sum + enc.encode(text).length, 0));
  });

  it('are read as the single-purpose extractors read them', async () => {
    const buffer = await zipOf(FILES);
    const entries = zipSubmissionEntries(await loadZipWithinLimits(buffer), new ZipExtractionBudget());

    expect([
      await readSubmissionProofs(entries),
      await readSubmissionSources(entries),
      await readScreenshotArtifacts(entries),
    ]).toEqual([
      await extractAllProofsFromZip(buffer),
      await extractSubmissionSourcesFromZip(buffer),
      await extractScreenshotArtifactsFromZip(buffer),
    ]);
  });

  it('are refused over the limits of the caller before anything is extracted', async () => {
    const buffer = await zipOf(FILES);

    await expect(loadZipWithinLimits(buffer, { maxEntries: 1 })).rejects.toThrow(ZipEntryLimitExceededError);
    await expect(loadZipWithinLimits(buffer, { maxTotalBytes: 1 })).rejects.toThrow(ZipBudgetExceededError);
  });
});

describe('the entries of a folder', () => {
  it('are selected by the same rules as the entries of a zip', async () => {
    const zip = zipSubmissionEntries(await loadZipWithinLimits(await zipOf(FILES)), new ZipExtractionBudget());
    const folder = fileSubmissionEntries(asMap(FILES), new ZipExtractionBudget());

    for (const read of [readSubmissionProofs, readSubmissionSources, readScreenshotArtifacts]) {
      expect(await read(folder)).toEqual(await read(zip));
    }
  });

  it.each([
    ['at the file limit', { maxEntries: 2 }, null],
    ['over the file limit', { maxEntries: 1 }, ZipEntryLimitExceededError],
    ['at the byte limit, counting files that are never read', { maxTotalBytes: 30 }, null],
    ['over the byte limit, counting files that are never read', { maxTotalBytes: 29 }, ZipBudgetExceededError],
  ])('are checked %s', (_label, limits, error) => {
    const files = new Map([
      ['a_proof.json', new Uint8Array(10)],
      ['photo.png', new Uint8Array(20)],
    ]);
    const open = () => fileSubmissionEntries(files, new ZipExtractionBudget(), limits);

    if (error === null) expect(open).not.toThrow();
    else expect(open).toThrow(error);
  });

  it('are charged to the budget when they are read, but a second read is not charged again', async () => {
    const budget = new ZipExtractionBudget(10);
    const entries = fileSubmissionEntries(new Map([['a.js', new Uint8Array(8)]]), budget);

    await entries.read('a.js');
    await entries.read('a.js');

    expect(budget.used).toBe(8);
  });

  it('hand out a copy in its own buffer, not a view into the buffer of the caller', async () => {
    const shared = enc.encode('..image..');
    const entries = fileSubmissionEntries(new Map([['x.webp', shared.subarray(2, 7)]]), new ZipExtractionBudget());

    const bytes = await entries.read('x.webp');
    shared.fill(0);

    expect(new TextDecoder().decode(bytes.buffer)).toBe('image');
  });
});
