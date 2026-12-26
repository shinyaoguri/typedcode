// @vitest-environment happy-dom
/**
 * フォルダ (File System Access) で開いた提出物は、同じ内容の ZIP と同じ結論になる (#1281 の受け入れ条件 1)。
 *
 * フォルダに直接あるファイルは、ZIP と同じ `readSubmission` に 1 つの提出物として渡す。期待値は、同じファイルを ZIP に詰めて
 * 投入したときの結果そのものと、公開 API の `verifySubmission` に同じファイルの一覧を渡した結果。
 *
 * 組み立ては `folderStack` (実物のコントローラ群)。イベントを足した proof のチェーンは検証に通らないが、画像とソースの照合は
 * チェーンの検証と独立に決まる。
 */

import { sha256HexOfBytes, type StoredEvent } from '@typedcode/shared';
import { officialTrustSnapshot, verifySubmission } from '@typedcode/verifier';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bytesOf,
  filesOf,
  honestTab,
  totalBytes,
  zipOf,
  type Entries,
} from '../../../../verifier/src/__tests__/submissions.js';
import { summarizeTabScreenshots } from '../../services/screenshotSummary.js';
import type { VerifyTabState } from '../../types.js';
import { FakeFolder } from './fakeFolder.js';
import { folderStack, stopAllWatching, VALID } from './folderStack.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

type Stack = ReturnType<typeof folderStack>;

const GENUINE = bytesOf('genuine image');
const FORGED = bytesOf('forged image');
const OTHER = bytesOf('other image');

/** チェーンに `image` の撮影を記録した proof (VALID にイベントを 1 つ足したもの)。期待ソース名は `<filename>.js` */
async function proofCapturing(image: Uint8Array, filename = 'valid'): Promise<string> {
  const proof = { ...JSON.parse(VALID), filename };
  const events = proof.proof.events as StoredEvent[];
  events.push({
    ...events[events.length - 1],
    sequence: events.length,
    type: 'screenshotCapture',
    data: { imageHash: await sha256HexOfBytes(image) },
  } as unknown as StoredEvent);
  return JSON.stringify(proof);
}

/** `screenshots/` の manifest と画像。`claimed` は manifest に書く画像 (既定は置く画像そのもの)、`image` が null なら置かない */
async function screenshotsDir(
  shots: Array<{ filename: string; image: Uint8Array | null; claimed?: Uint8Array }>
): Promise<Entries> {
  const entries = await Promise.all(
    shots.map(async ({ filename, image, claimed }, index) => ({
      index,
      filename,
      imageHash: await sha256HexOfBytes((claimed ?? image)!),
      eventSequence: 1,
      timestamp: 10,
    }))
  );
  return {
    'screenshots/manifest.json': JSON.stringify({ version: '1.0', screenshots: entries }),
    ...Object.fromEntries(shots.flatMap((s) => (s.image ? [[`screenshots/${s.filename}`, s.image]] : []))),
  };
}

function summaryOf(tab: VerifyTabState) {
  const events = (tab.proofData?.proof?.events ?? []) as StoredEvent[];
  return summarizeTabScreenshots({ screenshots: tab.screenshots, events });
}

/** 一覧の行 (名前と状態。並びの違いは見ない) */
function rows(): string[] {
  return [...document.querySelectorAll<HTMLElement>('#file-list .file-item')]
    .map((row) => `${row.dataset.filename}: ${row.dataset.status}`)
    .sort();
}

/** 提出物の結論: 一覧の行の状態と、proof のタブごとの検証・画像・同梱ソース・授業の一覧 */
function verdictsOf(s: Stack) {
  const proofs = s.tabManager
    .getAllTabs()
    .filter((tab) => !tab.isPlaintext && !tab.isImage)
    .map((tab) => ({
      filename: tab.filename,
      status: tab.status,
      error: tab.error,
      valid: tab.verificationResult?.valid,
      screenshots: tab.screenshots?.map(({ filename, imageHash, verified, tampered, missing }) => ({
        filename,
        imageHash,
        verified,
        tampered,
        missing,
      })),
      summary: summaryOf(tab),
      source: tab.associatedSourceMismatch,
      // 読めない proof のタブには、授業の教材の照合の口が無い
      classSubmission: tab.proofData ? tab.classSubmission : undefined,
    }))
    .sort((a, b) => a.filename.localeCompare(b.filename));
  return { rows: rows(), proofs };
}

async function openAsFolder(entries: Entries, prepare: (s: Stack) => void = () => {}) {
  mountVerifyIndexHtml();
  const s = folderStack();
  prepare(s);
  const fake = new FakeFolder('submission', entries);
  await s.folder.openFolder(fake.handle());
  await s.drain();
  return { s, fake };
}

async function openAsZip(entries: Entries, prepare: (s: Stack) => void = () => {}): Promise<Stack> {
  mountVerifyIndexHtml();
  const s = folderStack();
  prepare(s);
  const zip = await zipOf(entries);
  await s.importFile(new File([zip.slice()], 'submission.zip'));
  await s.drain();
  return s;
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  stopAllWatching();
});

const CASES: Array<[label: string, entries: () => Promise<Entries>]> = [
  [
    'its proofs, sources and screenshots untouched',
    async () => ({
      'valid_proof.json': await proofCapturing(GENUINE),
      'valid.js': 'ok',
      ...(await screenshotsDir([{ filename: 'a.png', image: GENUINE }])),
    }),
  ],
  [
    'an image replaced',
    async () => ({
      'valid_proof.json': await proofCapturing(GENUINE),
      ...(await screenshotsDir([{ filename: 'a.png', image: FORGED, claimed: GENUINE }])),
    }),
  ],
  [
    'an image replaced together with its manifest entry (#212)',
    async () => ({
      'valid_proof.json': await proofCapturing(GENUINE),
      ...(await screenshotsDir([{ filename: 'a.png', image: FORGED }])),
    }),
  ],
  [
    'an image missing',
    async () => ({
      'valid_proof.json': await proofCapturing(GENUINE),
      ...(await screenshotsDir([{ filename: 'a.png', image: null, claimed: GENUINE }])),
    }),
  ],
  [
    'no screenshots/ for a proof that recorded one',
    async () => ({ 'valid_proof.json': await proofCapturing(GENUINE) }),
  ],
  [
    'a manifest without a screenshots field',
    async () => ({
      'valid_proof.json': await proofCapturing(GENUINE),
      'screenshots/manifest.json': '{"version":"1.0"}',
    }),
  ],
  [
    'screenshots recorded by different proofs, one of them in a tab named with a leading dot (#1182)',
    async () => ({
      'a_proof.json': await proofCapturing(GENUINE, 'a'),
      'a.js': 'ok',
      '.draft_proof.json': await proofCapturing(OTHER, '.draft'),
      '.settings.json': await proofCapturing(FORGED),
      ...(await screenshotsDir([
        { filename: 'a.png', image: GENUINE },
        { filename: 'b.png', image: OTHER },
        { filename: 'c.png', image: FORGED },
      ])),
    }),
  ],
  [
    'a source that does not match, a source that is missing and a source no proof expects',
    async () => ({
      ...honestTab('a'),
      'a.js': 'not the verified content',
      ...honestTab('c'),
      'b_proof.json': honestTab('b')['b_proof.json']!,
      'extra.py': 'print(1)',
    }),
  ],
  [
    'tabs in folders of their own, one of them without its source',
    async () => ({
      ...Object.fromEntries(Object.entries(honestTab('main')).map(([path, content]) => [`one/${path}`, content])),
      'two/main_proof.json': honestTab('main')['main_proof.json']!,
      'two/other.js': 'ok',
    }),
  ],
  [
    'a source with a byte order mark',
    async () => ({ 'valid_proof.json': VALID, 'valid.js': new Uint8Array([0xef, 0xbb, 0xbf, ...bytesOf('ok')]) }),
  ],
  [
    'a proof that cannot be read next to a readable one',
    async () => ({
      ...honestTab('main'),
      'broken_proof.json': '{"proof":',
      'broken.js': 'x',
      'empty_proof.json': '{}',
    }),
  ],
  [
    'a proof among the attachments, which is not a tab of the submission',
    async () => ({ ...honestTab('main'), 'outputs/other_proof.json': VALID, 'screenshots/shot_proof.json': VALID }),
  ],
  ['a list of class materials', async () => ({ ...honestTab('main'), 'attachments.json': '{"materials":"listed"}' })],
  ['no proof at all', async () => ({ 'main.js': 'ok', 'notes.json': '{"a":1}', 'broken.json': 'not json' })],
];

describe('a folder is judged like a ZIP of the same files (#1281)', () => {
  it.each(CASES)('gives the same result for a submission with %s', async (_label, build) => {
    const entries = await build();
    const { s } = await openAsFolder(entries);
    const folder = verdictsOf(s);

    // 画像でもテキストでもない JSON (`screenshots/` の manifest 以外) は、ZIP では一覧に出さない
    const shown = folder.rows.filter((row) => !row.startsWith('shot_proof.json'));
    expect({ ...folder, rows: shown }).toEqual(verdictsOf(await openAsZip(entries)));
  });

  it.each(CASES.filter(([label]) => label !== 'no proof at all'))(
    'agrees with verifySubmission on the screenshots and sources of a submission with %s',
    async (_label, build) => {
      const entries = await build();
      const { s } = await openAsFolder(entries);

      const result = await verifySubmission(filesOf(entries), {
        trust: officialTrustSnapshot(),
        evaluationTime: '2026-01-01T00:00:00.000Z',
        mode: 'fast',
      });
      if (result.status !== 'readable') throw new Error(result.code);

      const names = (kind: 'error' | 'warning') =>
        [...document.querySelectorAll<HTMLElement>(`#file-list .file-item[data-status="${kind}"]`)].map(
          (row) => row.dataset.filename
        );
      for (const file of result.files) {
        const tab = s.tabAt(file.path!);
        if (file.status === 'unreadable') {
          expect(tab).toMatchObject({ status: 'error', proofData: null });
          continue;
        }
        const source = tab.associatedSourceMismatch;
        expect({ path: file.path, status: source?.kind ?? 'match', valid: tab.verificationResult?.valid }).toEqual({
          path: file.path,
          status: file.source.status,
          valid: file.proof.integrity !== 'failed',
        });
        if (result.screenshots.status === 'checked') {
          const { total, verified, missing, tampered } = result.screenshots;
          expect(summaryOf(tab)).toMatchObject({ total, verified, missing, tampered });
        } else {
          expect(tab.screenshots).toEqual([]);
        }
        if (file.decision === 'rejected') expect(tab.status).toBe('error');
      }
      expect(names('warning')).toEqual(
        expect.arrayContaining(result.orphanSources.map((path) => path.split('/').pop()))
      );
    }
  );

  it('checks the proof against its class materials list, which every proof of the folder shares', async () => {
    const { s } = await openAsFolder({ ...honestTab('a'), ...honestTab('b'), 'attachments.json': '{"materials":"x"}' });

    const [a, b] = ['a_proof.json', 'b_proof.json'].map((path) => s.tabAt(path).classSubmission);
    expect([a?.path, b?.path]).toEqual(['a_proof.json', 'b_proof.json']);
    expect(a?.attachments).toBe(b?.attachments);
    expect(a?.attachments).toEqual([{ path: 'attachments.json', manifest: { materials: 'x' } }]);
  });
});

describe('a folder over the limits of a submission (#1281)', () => {
  const entries = { 'valid_proof.json': VALID, 'valid.js': 'ok', 'notes.txt': 'x'.repeat(100) };
  const limits = { maxTotalBytes: totalBytes(entries) - 1 };

  it('judges no proof of the folder, like the ZIP of the same files, which is refused', async () => {
    const zip = await openAsZip(entries, (s) => (s.reads.limits = limits));
    expect(zip.tabManager.getAllTabs()).toEqual([]);

    const { s } = await openAsFolder(entries, (stack) => (stack.reads.limits = limits));

    const tab = s.tabAt('valid_proof.json');
    expect(tab).toMatchObject({ status: 'error', proofData: null, verificationResult: null });
    expect(tab.error).toContain(`Submission size exceeds limit (${limits.maxTotalBytes} bytes)`);
    expect(s.waiting.size).toBe(0);
    expect(rows()).toEqual(['notes.txt: success', 'valid.js: success', 'valid_proof.json: error']);
  });

  it('judges the proofs once files are deleted and the folder is back within the limits', async () => {
    const { s, fake } = await openAsFolder(entries, (stack) => (stack.reads.limits = limits));

    fake.remove('notes.txt');
    await s.sync();
    await s.drain();

    expect(s.tabAt('valid_proof.json').verificationResult?.valid).toBe(true);
    const judged = rows();
    await openAsFolder({ 'valid_proof.json': VALID, 'valid.js': 'ok' });
    expect(judged).toEqual(rows());
  });
});

describe('files taken off the list of a folder (#293 / #1281)', () => {
  /** 一覧の × で外す (AppController.handleFileRemove と同じ外し方) */
  async function takeOff(s: Stack, path: string): Promise<void> {
    s.removeFile(s.fileIdAt(path)!);
    await s.settleFolder();
  }

  const submission = async (): Promise<Entries> => ({
    'a_proof.json': await proofCapturing(GENUINE, 'a'),
    'a.js': 'ok',
    'b_proof.json': await proofCapturing(OTHER, 'b'),
    'b.js': 'not the verified content',
    ...(await screenshotsDir([
      { filename: 'a.png', image: GENUINE },
      { filename: 'b.png', image: OTHER },
    ])),
  });

  it('matches the rest again when a source is taken off', async () => {
    const { s } = await openAsFolder(await submission());
    expect(s.tabAt('b_proof.json').associatedSourceMismatch?.kind).toBe('mismatch');

    await takeOff(s, 'b.js');

    expect(s.tabAt('b_proof.json').associatedSourceMismatch?.kind).toBe('missing-source');
    expect(s.tabAt('a_proof.json').associatedSourceMismatch).toBeUndefined();
  });

  it.each([
    ['an image', 'screenshots/b.png'],
    ['the manifest', 'screenshots/manifest.json'],
    ['the proof that recorded an image', 'b_proof.json'],
  ])('does not call the screenshots tampered or missing when %s is taken off', async (_what, path) => {
    const { s } = await openAsFolder(await submission());
    const before = s.tabAt('a_proof.json').screenshots;

    await takeOff(s, path);

    expect(s.tabAt('a_proof.json').screenshots).toEqual(before);
    expect(summaryOf(s.tabAt('a_proof.json'))).toMatchObject({ total: 2, verified: 2, tampered: 0, missing: 0 });
  });

  it('still notices the replacement and the deletion of an image that was taken off', async () => {
    const { s, fake } = await openAsFolder(await submission());
    await takeOff(s, 'screenshots/b.png');

    fake.write('screenshots/b.png', FORGED);
    await s.sync();
    expect(summaryOf(s.tabAt('a_proof.json'))).toMatchObject({ verified: 1, tampered: 1, missing: 0 });

    fake.remove('screenshots/b.png');
    await s.sync();
    expect(summaryOf(s.tabAt('a_proof.json'))).toMatchObject({ verified: 1, tampered: 0, missing: 1 });
  });
});

describe('files of a folder that change kind while watching (#1281)', () => {
  it('verifies a JSON file that becomes a proof, and stops when it no longer is one', async () => {
    const { s, fake } = await openAsFolder({ 'data.json': '{"a":1}' });
    expect(s.tabAt('data.json').isPlaintext).toBe(true);

    fake.write('data.json', VALID);
    await s.sync();
    await s.drain();
    expect(s.tabAt('data.json').verificationResult?.valid).toBe(true);

    fake.write('data.json', '{"a":2}');
    await s.sync();
    expect(s.tabAt('data.json')).toMatchObject({ isPlaintext: true, plaintextContent: '{"a":2}' });
    expect(rows()).toHaveLength(1);
  });
});

describe('files of a folder that change while others are still being read (#1281)', () => {
  /** `path` の次の取り込み (監視の走査の次の読み取り) を、返す関数を呼ぶまで止める */
  function holdNextLoad(fake: FakeFolder, path: string): () => void {
    let release = (): void => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const loadAt = fake.getFileCount(path) + 2;
    fake.beforeGetFile = (p, call) => (p === path && call === loadAt ? held : undefined);
    return release;
  }

  it('does not match a changed proof with a source whose change is still being read', async () => {
    const { s, fake } = await openAsFolder({ 'valid_proof.json': VALID, 'valid.js': 'ok' });
    const release = holdNextLoad(fake, 'valid.js');

    fake.write('valid_proof.json', JSON.stringify({ ...JSON.parse(VALID), content: 'next' }));
    fake.write('valid.js', 'next');
    await s.scan();
    await vi.waitFor(() => expect(s.tabAt('valid_proof.json').proofData?.content).toBe('next'));
    await s.settleFolder();
    expect(s.tabAt('valid_proof.json').associatedSourceMismatch).toBeUndefined();

    release();
    await s.folder.whenSettled();
    expect(s.tabAt('valid_proof.json').associatedSourceMismatch).toBeUndefined();
    expect(s.tabAt('valid.js').plaintextContent).toBe('next');
  });

  it('drops the result of files that have changed since, and shows the image that is in the folder now', async () => {
    const { s, fake } = await openAsFolder({
      'valid_proof.json': await proofCapturing(GENUINE),
      'notes.txt': 'v1',
      ...(await screenshotsDir([{ filename: 'a.png', image: FORGED, claimed: GENUINE }])),
    });
    // 画像が変わる前のファイルの照合を、結果を返す直前で止める
    let answer = (): void => {};
    s.reads.hold = new Promise<void>((resolve) => (answer = resolve));
    fake.write('notes.txt', 'v2');
    await s.scan();
    await vi.waitFor(() => expect(s.reads.formats).toHaveLength(2));
    s.reads.hold = undefined;

    const release = holdNextLoad(fake, 'notes.txt');
    fake.write('screenshots/a.png', OTHER);
    fake.write('notes.txt', 'v3');
    await s.scan();
    const shownIn = async (blob: Blob | null | undefined) => new TextDecoder().decode(await blob?.arrayBuffer());
    await vi.waitFor(async () => expect(await shownIn(s.tabAt('screenshots/a.png').imageBlob)).toBe('other image'));
    answer();
    await new Promise((resolve) => setTimeout(resolve));
    release();
    await s.folder.whenSettled();

    const [shot] = s.tabAt('valid_proof.json').screenshots!;
    expect(shot).toMatchObject({ filename: 'a.png', tampered: true });
    expect(await shownIn(shot!.imageBlob)).toBe('other image');
  });
});
