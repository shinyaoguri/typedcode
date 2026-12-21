/**
 * `readSubmission` (#1254 受け入れ条件 2・3)。1 つの入力を 1 回だけ、1 つの予算で読み、読めない理由を決まったコードで返す。
 * ZIP とフォルダは、同じ選び方・同じ上限で読む。
 */

import JSZip from 'jszip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZipBudgetExceededError, ZipEntryLimitExceededError } from '@typedcode/shared';
import { SubmissionReadError, readSubmission, type SubmissionInput, type SubmissionReadOptions } from '../index.js';
import { verifySubmission } from '../submission.js';
import { frozenOptions } from './fixtures.js';
import {
  HONEST_CONTENT,
  bytesOf,
  filesOf,
  forgeDeclaredSize,
  honestProof,
  honestTab,
  proofJson,
  rejectionOf,
  totalBytes,
  zipOf,
  type Entries,
} from './submissions.js';

afterEach(() => {
  vi.restoreAllMocks();
});

async function readErrorOf(input: SubmissionInput, options?: SubmissionReadOptions): Promise<SubmissionReadError> {
  const error = await rejectionOf(readSubmission(input, options));
  expect(error).toBeInstanceOf(SubmissionReadError);
  return error as SubmissionReadError;
}

/** 正直なタブ 1 つと、画像 1 枚 (`image` バイト) と、その一覧 */
function tabWithImage(image: number): Entries {
  return {
    ...honestTab('main'),
    'screenshots/manifest.json': JSON.stringify([{ filename: 'a.webp', imageHash: 'a'.repeat(64) }]),
    'screenshots/a.webp': new Uint8Array(image),
  };
}

describe('one load and one budget per submission', () => {
  const PAD = 64 * 1024;
  const entries: Entries = { ...tabWithImage(PAD), 'notes.txt': new Uint8Array(PAD) };
  const all = totalBytes(entries);

  it('reports a ZIP whose proofs, sources and images fit one by one but not together as over the byte limit', async () => {
    // 画像だけ 1 バイトと申告するので、申告値の検査は通る。予算を作り直して読むと、画像は単独で収まって通ってしまう
    const zip = forgeDeclaredSize(await zipOf(entries), 'screenshots/a.webp', 1);
    const limits = { maxTotalBytes: all - 1 };

    const error = await readErrorOf(zip, { limits });

    expect(error.code).toBe('max-total-bytes-exceeded');
    expect(error.cause).toBeInstanceOf(ZipBudgetExceededError);
  });

  it('reports a screenshot manifest that uses up the budget as over the limit, not as a broken manifest', async () => {
    const manifest = 'screenshots/manifest.json';
    const zip = forgeDeclaredSize(await zipOf({ ...honestTab('main'), [manifest]: new Uint8Array(PAD) }), manifest, 1);
    const limits = { maxTotalBytes: totalBytes(honestTab('main')) + PAD - 1 };

    expect((await readErrorOf(zip, { limits })).code).toBe('max-total-bytes-exceeded');
  });

  it('reads a ZIP whose proofs, sources and images add up to exactly the byte limit', async () => {
    const container = await readSubmission(await zipOf(entries), { limits: { maxTotalBytes: all } });

    expect(container.sources.map((source) => source.path)).toEqual(['main.js', 'notes.txt']);
  });

  it('loads the ZIP only once', async () => {
    const zip = await zipOf(entries);
    const load = vi.spyOn(JSZip, 'loadAsync');

    await readSubmission(zip);

    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('a submission that cannot be read', () => {
  const json = (value: unknown) => bytesOf(JSON.stringify(value));
  /** proof の DEFLATE の先頭のブロックを、予約された種類 (BTYPE=11) に書き換える */
  async function corruptZip(): Promise<Uint8Array> {
    const bytes = await zipOf(honestTab('main'));
    const view = new DataView(bytes.buffer);
    bytes[30 + view.getUint16(26, true) + view.getUint16(28, true)] = 0xff;
    return bytes;
  }

  const CASES: Array<
    [string, () => SubmissionInput | Promise<SubmissionInput>, string, SubmissionReadOptions['limits']?]
  > = [
    ['a truncated ZIP', async () => (await zipOf(honestTab('main'))).slice(0, 200), 'invalid-zip'],
    ['a ZIP whose proof cannot be inflated', corruptZip, 'invalid-zip'],
    ['a ZIP with too many entries', () => zipOf(honestTab('main')), 'max-entries-exceeded', { maxEntries: 1 }],
    ['a ZIP over the byte limit', () => zipOf(honestTab('main')), 'max-total-bytes-exceeded', { maxTotalBytes: 100 }],
    ['a ZIP without a proof', () => zipOf({ 'main.js': 'x', 'settings.json': '{}' }), 'no-proof'],
    ['an empty ZIP', () => zipOf({}), 'no-proof'],
    ['a folder with too many files', () => filesOf(honestTab('main')), 'max-entries-exceeded', { maxEntries: 1 }],
    [
      'a folder over the byte limit',
      () => filesOf(honestTab('main')),
      'max-total-bytes-exceeded',
      { maxTotalBytes: 100 },
    ],
    ['a folder without a proof', () => filesOf({ 'main.js': 'x' }), 'no-proof'],
    ['an empty folder', () => [], 'no-proof'],
    ['malformed JSON', () => bytesOf('{"proof":'), 'invalid-json'],
    ['no bytes', () => new Uint8Array(), 'invalid-json'],
    [
      'a JSON proof over the byte limit',
      () => json(honestProof('main')),
      'max-total-bytes-exceeded',
      { maxTotalBytes: 100 },
    ],
    ['JSON null', () => json(null), 'not-a-proof'],
    ['JSON without a proof', () => json({ typingProofHash: 'x' }), 'not-a-proof'],
    [
      'JSON without a typingProofHash',
      () => json({ ...honestProof('main'), typingProofHash: undefined }),
      'not-a-proof',
    ],
  ];

  it.each(CASES)('rejects %s with its code', async (_label, input, code, limits) => {
    expect((await readErrorOf(await input(), { limits })).code).toBe(code);
  });

  it.each(CASES)(
    'verifySubmission answers %s as unreadable with the same code',
    async (_label, input, code, limits) => {
      expect(await verifySubmission(await input(), { ...frozenOptions(), limits })).toEqual({
        resultSchema: 1,
        status: 'unreadable',
        decision: 'not-accepted',
        code,
      });
    }
  );

  it('refuses a JSON proof that starts with a BOM, as the .json input of verify-cli does', async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...json(honestProof('main'))]);

    expect((await readErrorOf(bytes)).code).toBe('invalid-json');
  });

  it('reads a ZIP whose only proof is broken, so the broken file gets its own result', async () => {
    const container = await readSubmission(await zipOf({ 'main_proof.json': '{' }));

    expect(container.unreadable).toEqual([{ path: 'main_proof.json', code: 'invalid-json' }]);
  });

  it.each<[string, SubmissionInput, SubmissionReadOptions['limits'], new (...args: never[]) => Error]>([
    ['the JSON.parse error', bytesOf('{'), undefined, SyntaxError],
    ['the entry limit error', filesOf(honestTab('main')), { maxEntries: 1 }, ZipEntryLimitExceededError],
    ['the byte limit error', filesOf(honestTab('main')), { maxTotalBytes: 1 }, ZipBudgetExceededError],
  ])('keeps %s as the cause', async (_label, input, limits, type) => {
    expect((await readErrorOf(input, { limits })).cause).toBeInstanceOf(type);
  });

  it('keeps the JSZip error of a broken ZIP as the cause', async () => {
    const zip = (await zipOf(honestTab('main'))).slice(0, 200);
    const original = await rejectionOf(JSZip.loadAsync(zip));

    expect(((await readErrorOf(zip)).cause as Error).message).toBe((original as Error).message);
  });
});

describe('the default limits', () => {
  it('are the entry limit of shared', async () => {
    const files = Array.from({ length: 5001 }, (_, i) => ({ path: `f${i}.txt`, bytes: new Uint8Array() }));

    expect((await readErrorOf(files)).code).toBe('max-entries-exceeded');
  });

  it('cap a single JSON proof at the byte limit of shared', async () => {
    // 中身は読まれない (大きさだけで止まる)。上限を掛けないと JSON として壊れていると答える
    expect((await readErrorOf(new Uint8Array(256 * 1024 * 1024 + 1))).code).toBe('max-total-bytes-exceeded');
  });
});

describe('the caller mistakes of readSubmission', () => {
  it.each<[string, unknown, unknown]>([
    ['a string input', '{}', {}],
    ['no input', undefined, {}],
    ['a file without bytes', [{ path: 'main_proof.json' }], {}],
    ['a file without a path', [{ bytes: new Uint8Array() }], {}],
    ['the same path twice', [...filesOf(honestTab('main')), ...filesOf(honestTab('main'))], {}],
    ['a NaN limit, which would never be exceeded', new Uint8Array(), { limits: { maxTotalBytes: Number.NaN } }],
    ['a negative limit', new Uint8Array(), { limits: { maxEntries: -1 } }],
    ['limits that are not an object', new Uint8Array(), { limits: 5 }],
  ])('throw a TypeError for %s', async (_label, input, options) => {
    const error = await rejectionOf(readSubmission(input as SubmissionInput, options as SubmissionReadOptions));

    expect(error).toBeInstanceOf(TypeError);
  });
});

describe('a folder and a ZIP of the same files', () => {
  const APPLE_DOUBLE = '\u0000\u0005\u0016\u0007\u0000\u0002\u0000\u0000Mac OS X        ';
  const entries: Entries = {
    ...tabWithImage(16),
    'sub/.draft_proof.json': proofJson(honestProof('.draft')),
    'sub/.draft.js': HONEST_CONTENT,
    'sub/broken_proof.json': '{"hello":1}',
    'README.md': 'readme',
    'tab-switches.json': '[]',
    'photo.png': new Uint8Array(4),
    '.DS_Store': '\u0000\u0000\u0000\u0001Bud1',
    '._main_proof.json': APPLE_DOUBLE,
    '._main.js': APPLE_DOUBLE,
  };

  it('yield the same proofs, unreadable proofs and sources, whatever the order of the files', async () => {
    const zip = await readSubmission(await zipOf(entries));
    const folder = await readSubmission(filesOf(entries).reverse());

    expect([folder.proofs, folder.unreadable, folder.sources]).toEqual([zip.proofs, zip.unreadable, zip.sources]);
  });

  it('leave out the files the operating system adds', async () => {
    const folder = await readSubmission(filesOf(entries));

    expect([
      folder.proofs.map((file) => file.path),
      folder.unreadable.map((file) => file.path),
      folder.sources.map((file) => file.path),
    ]).toEqual([['main_proof.json', 'sub/.draft_proof.json'], ['sub/broken_proof.json'], ['main.js', 'sub/.draft.js']]);
  });

  it('keep the source bytes undecoded, including a BOM', async () => {
    const source = new Uint8Array([0xef, 0xbb, 0xbf, 0x61]);
    const tab = { ...honestTab('main'), 'main.js': source };

    for (const input of [await zipOf(tab), filesOf(tab)]) {
      expect((await readSubmission(input)).sources).toEqual([{ path: 'main.js', bytes: source }]);
    }
  });

  it('keep the bytes of a folder as they were read, even if the caller reuses its buffer', async () => {
    const source = bytesOf(HONEST_CONTENT);
    const { sources } = await readSubmission([
      ...filesOf({ 'main_proof.json': proofJson(honestProof('main')) }),
      { path: 'main.js', bytes: source },
    ]);
    source.fill(0);

    expect(sources[0]!.bytes).toEqual(bytesOf(HONEST_CONTENT));
  });
});

describe('the class attachments of a submission (#1258)', () => {
  const entries: Entries = {
    ...honestTab('main'),
    'attachments.json': JSON.stringify({ schema: 'tcclass-attachments/1', tabs: [] }),
    'outputs/main.js/result.txt': 'sum=60\n',
    'sub/attachments.json': '{',
  };

  it('are read from a ZIP and a folder alike, and the outputs are not counted as sources', async () => {
    const zip = await readSubmission(await zipOf(entries));
    const folder = await readSubmission(filesOf(entries));

    expect(zip.classAttachments).toEqual([
      { path: 'attachments.json', manifest: { schema: 'tcclass-attachments/1', tabs: [] } },
      { path: 'sub/attachments.json', manifest: null },
    ]);
    expect(folder.classAttachments).toEqual(zip.classAttachments);
    expect(zip.sources.map((source) => source.path)).toEqual(['main.js']);
  });

  it('do not add a proof or an unreadable file when the outputs hold a copy of a proof or a broken proof name', async () => {
    const withOutputs: Entries = {
      ...honestTab('main'),
      'outputs/main.js/x_proof.json': proofJson(honestProof('main')),
      'outputs/main.js/broken_proof.json': '{',
    };

    for (const input of [await zipOf(withOutputs), filesOf(withOutputs)]) {
      const container = await readSubmission(input);
      expect(container.proofs.map((proof) => proof.path)).toEqual(['main_proof.json']);
      expect(container.unreadable).toEqual([]);
    }
  });

  it('are absent from a single JSON proof', async () => {
    expect((await readSubmission(bytesOf(JSON.stringify(honestProof('main'))))).classAttachments).toEqual([]);
  });
});

describe('aborting while a submission is read', () => {
  const reason = new Error('stop reading');

  /** ZIP の `path` のエントリを読み始めたときに中断する */
  function abortWhenReading(path: string): AbortSignal {
    const controller = new AbortController();
    const load = JSZip.loadAsync.bind(JSZip);
    vi.spyOn(JSZip, 'loadAsync').mockImplementation(async (data) => {
      const zip = await load(data);
      const entry = zip.files[path] as unknown as { internalStream: (type: string) => unknown };
      const original = entry.internalStream.bind(entry);
      entry.internalStream = (type) => {
        controller.abort(reason);
        return original(type);
      };
      return zip;
    });
    return controller.signal;
  }

  it.each(['main_proof.json', 'main.js', 'screenshots/manifest.json', 'screenshots/a.webp'])(
    'rejects with the abort reason when aborted at %s, not with a code or a container',
    async (path) => {
      const zip = await zipOf(tabWithImage(16));
      const signal = abortWhenReading(path);

      expect(await rejectionOf(readSubmission(zip, { signal }))).toBe(reason);
    }
  );

  it('rejects with the abort reason through verifySubmission too', async () => {
    const zip = await zipOf(tabWithImage(16));
    const signal = abortWhenReading('main_proof.json');

    expect(await rejectionOf(verifySubmission(zip, frozenOptions({ signal })))).toBe(reason);
  });

  it('stops reading the remaining entries once aborted', async () => {
    const entries = tabWithImage(16);
    const zip = await zipOf(entries);
    const signal = abortWhenReading('main_proof.json');
    const read: string[] = [];
    const load = vi.mocked(JSZip.loadAsync).getMockImplementation()!;
    vi.mocked(JSZip.loadAsync).mockImplementation(async (data) => {
      const loaded = await load(data);
      for (const entry of Object.values(loaded.files) as unknown as Array<{
        name: string;
        internalStream: (type: string) => unknown;
      }>) {
        const original = entry.internalStream.bind(entry);
        entry.internalStream = (type) => {
          read.push(entry.name);
          return original(type);
        };
      }
      return loaded;
    });

    await rejectionOf(readSubmission(zip, { signal }));

    expect(read).toEqual(['main_proof.json']);
  });

  it.each<[string, SubmissionInput]>([
    ['a folder', filesOf(honestTab('main'))],
    ['a JSON proof', bytesOf(proofJson(honestProof('main')))],
    ['malformed JSON, whose code would be an answer', bytesOf('{')],
  ])('rejects %s when the signal is already aborted', async (_label, input) => {
    expect(await rejectionOf(readSubmission(input, { signal: AbortSignal.abort(reason) }))).toBe(reason);
  });
});
