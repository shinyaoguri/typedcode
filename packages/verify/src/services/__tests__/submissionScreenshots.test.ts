/**
 * Worker が読んだ提出物 (ZIP) の画像の照合を、表示の形 (`VerifyScreenshot`) に写す (`screenshotsOfReading`。#1264)。
 *
 * 照合の値は verifier のもの (verify-cli と同じ) で、ここでは判定しない。ZIP をそのまま開く経路と、展開したフォルダを開く経路
 (#1281) で、タブの状態を決める集計 (`summarizeTabScreenshots`) が同じになることもここで確かめる。
 */

import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { sha256HexOfBytes, type StoredEvent } from '@typedcode/shared';
import type { VerifyScreenshot } from '../../types.js';
import { summarizeTabScreenshots } from '../screenshotSummary.js';
import { readSubmissionInput, type ReadableSubmissionReading } from '../submissionReading.js';
import { screenshotsOfReading, startTimestampOf } from '../submissionScreenshots.js';

const enc = new TextEncoder();
const ORIGINAL = enc.encode('original');
const ATTACKER = enc.encode('attacker');

/** チェーンに `hashes` の撮影が焼かれた proof の events */
function eventsOf(hashes: string[]): StoredEvent[] {
  return [
    { sequence: 0, type: 'humanAttestation', timestamp: 0, data: {} },
    ...hashes.map((imageHash, i) => ({
      sequence: i + 1,
      type: 'screenshotCapture',
      timestamp: 10 * (i + 1),
      data: { imageHash },
    })),
  ] as unknown as StoredEvent[];
}

interface Shot {
  filename: string;
  imageHash: string;
  /** ZIP / フォルダに入れる画像 (無ければ欠損) */
  image?: Uint8Array;
}

function manifestOf(shots: Shot[]): string {
  return JSON.stringify({
    version: '1.0',
    screenshots: shots.map((shot, index) => ({
      index: index + 7,
      filename: shot.filename,
      imageHash: shot.imageHash,
      captureType: 'periodic',
      eventSequence: index + 1,
      timestamp: 10 * (index + 1),
      createdAt: 1_000_000,
      displayInfo: {},
      fileSizeBytes: shot.image?.length ?? 0,
    })),
  });
}

/** 提出物を ZIP のまま読み、画像の照合を表示の形にする */
async function viaZip(events: StoredEvent[], shots: Shot[]): Promise<VerifyScreenshot[]> {
  const zip = new JSZip();
  zip.file('main_proof.json', JSON.stringify({ content: '', language: 'typescript', proof: { events } }));
  zip.file('screenshots/manifest.json', manifestOf(shots));
  for (const shot of shots) if (shot.image) zip.file(`screenshots/${shot.filename}`, shot.image);
  const { reading } = await readSubmissionInput(await zip.generateAsync({ type: 'uint8array' }), { format: 'zip' });
  return screenshotsOfReading(reading as ReadableSubmissionReading, manifestOf(shots));
}

/** 同じ提出物を展開したフォルダとして読んだときの画像の照合 (#1281) */
async function viaFolder(events: StoredEvent[], shots: Shot[]): Promise<VerifyScreenshot[]> {
  const files = [
    {
      path: 'main_proof.json',
      bytes: enc.encode(JSON.stringify({ content: '', language: 'typescript', proof: { events } })),
    },
    { path: 'screenshots/manifest.json', bytes: enc.encode(manifestOf(shots)) },
    ...shots.flatMap((shot) => (shot.image ? [{ path: `screenshots/${shot.filename}`, bytes: shot.image }] : [])),
  ];
  const { reading } = await readSubmissionInput(files, { format: 'files' });
  return screenshotsOfReading(reading as ReadableSubmissionReading, manifestOf(shots));
}

describe('screenshots of a submission read by the worker (#1264)', () => {
  it('shows each image as verified, tampered or missing the way the verifier checked it', async () => {
    const original = await sha256HexOfBytes(ORIGINAL);
    const events = eventsOf([original, original]);

    const shown = await viaZip(events, [
      { filename: 'a.webp', imageHash: original, image: ORIGINAL },
      { filename: 'b.webp', imageHash: original, image: ATTACKER },
      { filename: 'c.webp', imageHash: original },
    ]);

    expect(
      shown.map(({ filename, verified, missing, tampered }) => ({ filename, verified, missing, tampered }))
    ).toEqual([
      { filename: 'a.webp', verified: true, missing: false, tampered: false },
      { filename: 'b.webp', verified: false, missing: false, tampered: true },
      { filename: 'c.webp', verified: false, missing: true, tampered: undefined },
    ]);
  });

  it('takes the id and the display fields of an image from its manifest entry, and its bytes from the submission', async () => {
    const original = await sha256HexOfBytes(ORIGINAL);

    const [shot] = await viaZip(eventsOf([original]), [{ filename: 'a.webp', imageHash: original, image: ORIGINAL }]);

    expect({ ...shot, imageBlob: new Uint8Array(await shot!.imageBlob!.arrayBuffer()) }).toEqual({
      id: 'ss-7',
      filename: 'a.webp',
      imageHash: original,
      captureType: 'periodic',
      eventSequence: 1,
      timestamp: 10,
      imageUrl: null,
      imageBlob: ORIGINAL,
      displayInfo: {},
      fileSizeBytes: ORIGINAL.length,
      verified: true,
      missing: false,
      tampered: false,
    });
  });

  it('shows no screenshots for a submission whose images the verifier did not check', () => {
    const reading: ReadableSubmissionReading = {
      status: 'readable',
      kind: 'json',
      proofs: [{}],
      unreadable: [],
      paths: [],
      files: [],
      classAttachments: [],
    };

    expect(screenshotsOfReading(reading, undefined)).toEqual([]);
  });

  it('lines up the images with the manifest entries the verifier checked, skipping entries without a file name or hash', async () => {
    const original = await sha256HexOfBytes(ORIGINAL);
    const manifest = JSON.stringify([
      { index: 1, filename: 'x.webp' },
      { index: 2, filename: 'a.webp', imageHash: original, captureType: 'periodic' },
    ]);
    const zip = new JSZip();
    zip.file(
      'main_proof.json',
      JSON.stringify({ content: '', language: 'typescript', proof: { events: eventsOf([original]) } })
    );
    zip.file('screenshots/manifest.json', manifest);
    zip.file('screenshots/a.webp', ORIGINAL);
    const { reading } = await readSubmissionInput(await zip.generateAsync({ type: 'uint8array' }), { format: 'zip' });

    expect(screenshotsOfReading(reading as ReadableSubmissionReading, manifest)).toEqual([
      expect.objectContaining({ id: 'ss-2', filename: 'a.webp', captureType: 'periodic', verified: true }),
    ]);
  });

  it('keeps the verdict of an image but not the display fields of a manifest entry that does not line up with it', () => {
    const reading: ReadableSubmissionReading = {
      status: 'readable',
      kind: 'zip',
      proofs: [{ path: 'main_proof.json' }],
      unreadable: [],
      paths: ['main_proof.json'],
      files: [],
      classAttachments: [],
      screenshots: { checks: [{ filename: 'a.webp', imageHash: 'h', status: 'tampered' }], images: [] },
    };

    expect(
      screenshotsOfReading(reading, '{"screenshots": [{"index": 3, "filename": "z.webp", "imageHash": "h"}]}')
    ).toEqual([
      expect.objectContaining({
        id: 'ss-0',
        filename: 'a.webp',
        captureType: undefined,
        tampered: true,
        imageBlob: null,
      }),
    ]);
  });

  it.each<[string, (hash: (bytes: Uint8Array) => Promise<string>) => Promise<{ chain: string[]; shots: Shot[] }>]>([
    [
      'an untampered image',
      async (hash) => ({
        chain: [await hash(ORIGINAL)],
        shots: [{ filename: 'a.webp', imageHash: await hash(ORIGINAL), image: ORIGINAL }],
      }),
    ],
    [
      'an image whose bytes were replaced',
      async (hash) => ({
        chain: [await hash(ORIGINAL)],
        shots: [{ filename: 'a.webp', imageHash: await hash(ORIGINAL), image: ATTACKER }],
      }),
    ],
    [
      'an image replaced together with its manifest entry',
      async (hash) => ({
        chain: [await hash(ORIGINAL)],
        shots: [{ filename: 'a.webp', imageHash: await hash(ATTACKER), image: ATTACKER }],
      }),
    ],
    [
      'a missing image',
      async (hash) => ({
        chain: [await hash(ORIGINAL)],
        shots: [{ filename: 'a.webp', imageHash: await hash(ORIGINAL) }],
      }),
    ],
    [
      'an image no proof recorded next to the recorded one (#1181)',
      async (hash) => ({
        chain: [await hash(ORIGINAL)],
        shots: [
          { filename: 'a.webp', imageHash: await hash(ORIGINAL), image: ORIGINAL },
          { filename: 'b.webp', imageHash: await hash(ATTACKER), image: ATTACKER },
        ],
      }),
    ],
    ['a capture that is only in the chain', async (hash) => ({ chain: [await hash(ORIGINAL)], shots: [] })],
  ])('sums up %s the same way as the folder path', async (_label, material) => {
    const { chain, shots } = await material(sha256HexOfBytes);
    const events = eventsOf(chain);

    const zip = summarizeTabScreenshots({ screenshots: await viaZip(events, shots), events });
    const folder = summarizeTabScreenshots({ screenshots: await viaFolder(events, shots), events });

    expect(zip).toEqual(folder);
  });
});

describe('the start time of the recording taken from the manifest', () => {
  const shots = [{ timestamp: 10 }, { timestamp: 30 }] as VerifyScreenshot[];

  it('is the export time less the time of the last screenshot', () => {
    expect(startTimestampOf(shots, JSON.stringify({ exportedAt: new Date(1_000_000).toISOString() }))).toBe(999_970);
  });

  it.each([
    ['there are no screenshots', [], '{"exportedAt":"2026-01-01T00:00:00Z"}'],
    ['there is no manifest', shots, undefined],
    ['the manifest is a list of entries without an export time', shots, '[]'],
    ['the export time is not a time', shots, '{"exportedAt":"yesterday"}'],
    ['the manifest is not JSON', shots, '{'],
  ])('is unknown when %s', (_label, screenshots, manifest) => {
    expect(startTimestampOf(screenshots, manifest)).toBeUndefined();
  });
});
