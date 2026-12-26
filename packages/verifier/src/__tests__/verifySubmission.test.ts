/**
 * `verifySubmission` の結果 (#1254 受け入れ条件 1・3・4)。1 回の呼び出しで、ファイルごとの結論・読めない証明・同梱ソースの照合・
 * 画像の集計を分けて返す。総合の結論は、全ファイルが受理できるときだけ `accepted`。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { sha256HexOfBytes } from '@typedcode/shared';
import {
  readSubmission,
  verifyProof,
  verifySubmission,
  type ReadableFileResult,
  type ReadableSubmissionResult,
  type ScreenshotSummary,
  type SubmissionFileProgress,
  type SubmissionFileResult,
  type SubmissionInput,
  type SubmissionResult,
  type SubmissionVerifyOptions,
} from '../index.js';
import { EVALUATION_TIME, frozenOptions, loadLegacyProof, loadV2Proof, type ProofJson } from './fixtures.js';
import {
  HONEST_CONTENT,
  bytesOf,
  filesOf,
  honestProof,
  honestTab,
  proofJson,
  rejectionOf,
  zipOf,
  type Entries,
} from './submissions.js';

const fast = (overrides: Partial<SubmissionVerifyOptions> = {}): SubmissionVerifyOptions => ({
  ...frozenOptions({ mode: 'fast' }),
  ...overrides,
});

async function verifyReadable(
  input: SubmissionInput,
  options: SubmissionVerifyOptions = fast()
): Promise<ReadableSubmissionResult> {
  const result = await verifySubmission(input, options);
  if (result.status !== 'readable') throw new Error(`unexpected unreadable submission: ${result.code}`);
  return result;
}

function fileAt(result: ReadableSubmissionResult, path: string): SubmissionFileResult {
  const file = result.files.find((candidate) => candidate.path === path);
  if (!file) throw new Error(`no result for ${path}`);
  return file;
}

function readableAt(result: ReadableSubmissionResult, path: string): ReadableFileResult {
  const file = fileAt(result, path);
  if (file.status !== 'readable') throw new Error(`unreadable: ${path}`);
  return file;
}

/** 本文を後から書き換えた proof。同梱ソースは書き換えた本文に合わせてある (照合は通る) */
function tamperedTab(filename: string): Entries {
  const content = `${HONEST_CONTENT}\nalert(1);`;
  return { [`${filename}_proof.json`]: proofJson({ ...honestProof(filename), content }), [`${filename}.js`]: content };
}

const MIXED: Entries = {
  ...honestTab('honest'),
  ...tamperedTab('tampered'),
  // 読めない証明 2 種
  'broken_proof.json': '{"proof":',
  'hollow_proof.json': '{"hello":1}',
  // 番号 0 の proof が無いので、どのソースと対か決められない
  'twice_proof_1.json': proofJson(honestProof('twice')),
  'twice_1.js': HONEST_CONTENT,
  // 同梱ソースだけを差し替えた
  ...honestTab('swapped'),
  'swapped.js': 'THIS IS NOT THE VERIFIED CONTENT',
  // ソースを同梱しない
  'alone_proof.json': proofJson(honestProof('alone')),
  // 比べる名前が無い
  'nameless_proof.json': proofJson({ ...honestProof('nameless'), filename: 1 }),
  // 対応していない版
  'future_proof.json': proofJson({ ...honestProof('future'), version: '9.9.9' }),
  'future.js': HONEST_CONTENT,
  'notes.txt': 'memo',
};

describe('one call on a ZIP of mixed files', () => {
  let result: ReadableSubmissionResult;
  beforeAll(async () => {
    result = await verifyReadable(await zipOf(MIXED));
  });

  it.each([
    ['an honest proof', 'honest_proof.json', 'accepted', 'accepted', 'match'],
    ['a tampered proof', 'tampered_proof.json', 'rejected', 'rejected', 'match'],
    ['a replaced source', 'swapped_proof.json', 'rejected', 'accepted', 'mismatch'],
    ['an ambiguous pair', 'twice_proof_1.json', 'rejected', 'accepted', 'ambiguous'],
    ['a proof without a name to compare', 'nameless_proof.json', 'rejected', 'accepted', 'uncheckable'],
    ['a proof without its source', 'alone_proof.json', 'accepted', 'accepted', 'missing-source'],
    ['an unsupported version', 'future_proof.json', 'unsupported', 'unsupported', 'match'],
  ])('answers %s with its own file decision, proof decision and source check', (_label, path, file, proof, source) => {
    const actual = readableAt(result, path);

    expect([actual.decision, actual.proof.decision, actual.source.status]).toEqual([file, proof, source]);
  });

  it.each([
    ['invalid-json', 'broken_proof.json'],
    ['not-a-proof', 'hollow_proof.json'],
  ])('reports a *_proof.json that cannot be read as %s instead of dropping it', (code, path) => {
    expect(fileAt(result, path)).toEqual({ status: 'unreadable', path, decision: 'unreadable', code });
  });

  it('names the failed check of the tampered proof', () => {
    expect(readableAt(result, 'tampered_proof.json').proof.reasons).toContainEqual({
      source: 'check',
      check: 'content',
      status: 'fail',
      code: 'content-mismatch',
    });
  });

  it('does not lower the integrity of a proof whose bundled source was replaced', () => {
    const [honest, swapped] = ['honest_proof.json', 'swapped_proof.json'].map((path) => readableAt(result, path));

    expect(swapped!.proof.integrity).toBe(honest!.proof.integrity);
  });

  it('gives every *_proof.json exactly one result, in path order', () => {
    expect(result.files.map((file) => file.path)).toEqual(
      Object.keys(MIXED)
        .filter((path) => path.endsWith('.json'))
        .sort()
    );
  });

  it('gives the source path only when the source exists in the submission', () => {
    const paths = result.files.flatMap((file) =>
      file.status === 'readable' && 'path' in file.source ? [[file.path, file.source.path]] : []
    );

    expect(paths).toEqual([
      ['future_proof.json', 'future.js'],
      ['honest_proof.json', 'honest.js'],
      ['swapped_proof.json', 'swapped.js'],
      ['tampered_proof.json', 'tampered.js'],
    ]);
  });

  it('lists the files no proof claims as orphan sources', () => {
    expect(result.orphanSources).toEqual(['notes.txt', 'twice_1.js']);
  });

  it('does not accept the submission', () => {
    expect(result.decision).toBe('not-accepted');
  });
});

describe('the decision of the whole submission', () => {
  it('is accepted when every file is accepted, even with a missing source and an orphan', async () => {
    const entries = { ...honestTab('a'), 'b_proof.json': proofJson(honestProof('b')), 'notes.txt': 'memo' };

    expect((await verifyReadable(await zipOf(entries))).decision).toBe('accepted');
  });

  it.each<[string, Entries]>([
    ['a tampered proof', tamperedTab('b')],
    ['a broken proof', { 'b_proof.json': '{' }],
    ['a replaced source', { ...honestTab('b'), 'b.js': 'FAKE' }],
    ['an unsupported version', { 'b_proof.json': proofJson({ ...honestProof('b'), version: '9.9.9' }) }],
  ])('is not accepted when an honest proof comes with %s', async (_label, other) => {
    expect((await verifyReadable(await zipOf({ ...honestTab('a'), ...other }))).decision).toBe('not-accepted');
  });

  it('is not accepted when a proof is over limits.maxEvents, which applies to each proof', async () => {
    const result = await verifyReadable(await zipOf(honestTab('a')), fast({ limits: { maxEvents: 1 } }));

    expect([result.decision, result.files[0]!.decision]).toEqual(['not-accepted', 'not-evaluated']);
  });
});

describe('the same submission in another form', () => {
  it('gets the same result as a folder as it does as a ZIP', async () => {
    expect(await verifySubmission(filesOf(MIXED), fast())).toEqual(await verifySubmission(await zipOf(MIXED), fast()));
  });

  it('gets the same result from a container read in advance', async () => {
    const zip = await zipOf(MIXED);

    expect(await verifySubmission(await readSubmission(zip), fast())).toEqual(await verifySubmission(zip, fast()));
  });

  it('gets the result of verifyProof for each proof', async () => {
    const proof = loadV2Proof('session');
    const result = await verifyReadable(filesOf({ 'main_proof.json': proofJson(proof) }));

    expect(readableAt(result, 'main_proof.json').proof).toEqual(await verifyProof(proof, fast()));
  });
});

describe('a single JSON proof', () => {
  it('is verified without claiming that sources or screenshots were checked', async () => {
    const result = await verifyReadable(bytesOf(proofJson(honestProof('main'))));

    expect(result.files).toHaveLength(1);
    expect(result.files[0]).toMatchObject({ decision: 'accepted', source: { status: 'not-checked' } });
    expect([result.decision, result.orphanSources, result.screenshots]).toEqual([
      'accepted',
      [],
      { status: 'not-checked', reason: 'single-proof' },
    ]);
  });

  it('carries no path, because the input has none', async () => {
    const result = await verifyReadable(bytesOf(proofJson(honestProof('main'))));

    expect('path' in result.files[0]!).toBe(false);
  });

  it('is unsupported, not unreadable, when proof is not an object, as in the .json input of verify-cli', async () => {
    const result = await verifyReadable(bytesOf('{"proof":"x","typingProofHash":"y"}'));

    expect(result.files[0]!.decision).toBe('unsupported');
  });
});

describe('the screenshots of a submission', () => {
  const image = new Uint8Array([1, 2, 3]);
  const manifest = (entries: Array<{ filename: string; imageHash: string }>) => ({
    'screenshots/manifest.json': JSON.stringify({ version: '1.0', screenshots: entries }),
  });

  /** 撮影の記録を 1 件だけ持つ proof (チェーンは壊れる。集計は proof の合否と別) */
  function proofWithCapture(imageHash: string): ProofJson {
    const proof = honestProof('main');
    proof.proof.events.push({ ...proof.proof.events.at(-1)!, type: 'screenshotCapture', data: { imageHash } });
    return proof;
  }

  async function summaryOf(entries: Entries): Promise<ScreenshotSummary> {
    const results = [await verifyReadable(await zipOf(entries)), await verifyReadable(filesOf(entries))];
    expect(results[1]!.screenshots).toEqual(results[0]!.screenshots);
    return results[0]!.screenshots;
  }

  it('are not checked when there is neither a manifest nor a capture in the chain', async () => {
    expect(await summaryOf(honestTab('main'))).toEqual({ status: 'not-checked', reason: 'no-screenshots' });
  });

  it('are counted by their bytes: verified, missing and tampered', async () => {
    const entries = manifest([
      { filename: 'ok.webp', imageHash: await sha256HexOfBytes(image) },
      { filename: 'gone.webp', imageHash: 'a'.repeat(64) },
      { filename: 'changed.webp', imageHash: 'b'.repeat(64) },
    ]);

    expect(
      await summaryOf({
        ...honestTab('main'),
        ...entries,
        'screenshots/ok.webp': image,
        'screenshots/changed.webp': image,
      })
    ).toEqual({ status: 'checked', total: 3, verified: 1, missing: 1, tampered: 1, chainOnly: 0 });
  });

  it('are reported as stripped when the chain recorded a capture but the manifest is gone', async () => {
    expect(await summaryOf({ 'main_proof.json': proofJson(proofWithCapture('c'.repeat(64))) })).toEqual({
      status: 'checked',
      total: 0,
      verified: 0,
      missing: 0,
      tampered: 0,
      chainOnly: 1,
    });
  });

  it('reject every acceptable file when one image is tampered, without lowering the integrity of the proofs', async () => {
    const tabs = { ...honestTab('a'), ...honestTab('b') };
    const honest = await verifyReadable(await zipOf(tabs));
    const entries = { ...tabs, ...manifest([{ filename: 'x.webp', imageHash: 'a'.repeat(64) }]) };

    const result = await verifyReadable(await zipOf({ ...entries, 'screenshots/x.webp': image }));

    expect(result.screenshots).toMatchObject({ status: 'checked', tampered: 1 });
    expect([result.decision, ...result.files.map((file) => file.decision)]).toEqual([
      'not-accepted',
      'rejected',
      'rejected',
    ]);
    expect(result.files.map((file) => (file as ReadableFileResult).proof)).toEqual(
      honest.files.map((file) => (file as ReadableFileResult).proof)
    );
  });

  it('leave a file that is not acceptable for another reason as it is when an image is tampered', async () => {
    const entries = {
      'future_proof.json': proofJson({ ...honestProof('future'), version: '9.9.9' }),
      ...manifest([{ filename: 'x.webp', imageHash: 'a'.repeat(64) }]),
      'screenshots/x.webp': image,
    };

    expect((await verifyReadable(await zipOf(entries))).files[0]!.decision).toBe('unsupported');
  });

  it('do not change the decision when an image is missing', async () => {
    const entries = { ...honestTab('main'), ...manifest([{ filename: 'gone.webp', imageHash: 'a'.repeat(64) }]) };
    const result = await verifyReadable(await zipOf(entries));

    expect([result.decision, result.screenshots]).toEqual([
      'accepted',
      expect.objectContaining({ status: 'checked', missing: 1, tampered: 0 }),
    ]);
  });

  it('do not change the decision of the other proofs when a capture is only in a chain', async () => {
    const entries = { ...honestTab('a'), 'b_proof.json': proofJson(proofWithCapture('c'.repeat(64))) };
    const result = await verifyReadable(await zipOf(entries));

    expect([readableAt(result, 'a_proof.json').decision, result.screenshots]).toEqual([
      'accepted',
      expect.objectContaining({ status: 'checked', chainOnly: 1, tampered: 0 }),
    ]);
  });

  it('are still counted when another proof has no readable events, and that proof gets its own result', async () => {
    const result = await verifyReadable(
      await zipOf({ ...honestTab('main'), 'odd_proof.json': '{"proof":{},"typingProofHash":"x"}' })
    );

    expect(result.files.map((file) => [file.path, file.decision])).toEqual([
      ['main_proof.json', 'accepted'],
      ['odd_proof.json', 'unsupported'],
    ]);
  });
});

describe('claims of the caller', () => {
  const exam = (): Entries => ({ 'p1_proof.json': proofJson(loadLegacyProof('exam-v1')) });
  const policy = { requireRootAnchor: true } as const;

  it('do not change the result when mixed into the options', async () => {
    const declared = {
      ...fast({ policy }),
      examBindingVerified: true,
      decision: 'accepted',
      sourceVerified: true,
      files: [],
    } as unknown as SubmissionVerifyOptions;
    const zip = await zipOf({ ...exam(), ...honestTab('b'), 'b.js': 'FAKE' });

    const withClaims = await verifySubmission(zip, declared);

    expect(withClaims).toEqual(await verifySubmission(zip, fast({ policy })));
    expect(withClaims).toMatchObject({
      decision: 'not-accepted',
      files: [{ decision: 'rejected' }, { decision: 'rejected' }],
    });
  });

  it.each(['zip', 'json'])('cannot hide a broken proof by handing over a copied container of kind %s', async (kind) => {
    const container = await readSubmission(await zipOf({ ...honestTab('a'), 'b_proof.json': '{' }));
    const forged = { kind, proofs: container.proofs, unreadable: [], sources: container.sources };

    expect(await rejectionOf(verifySubmission(forged as never, fast()))).toBeInstanceOf(TypeError);
  });

  it('cannot hide a broken proof by changing the container', async () => {
    const container = await readSubmission(await zipOf({ ...honestTab('a'), 'b_proof.json': '{' }));

    expect(() => (container.unreadable as unknown[]).pop()).toThrow(TypeError);
    expect(() => Object.assign(container, { unreadable: [] })).toThrow(TypeError);
  });
});

describe('the options of verifySubmission', () => {
  it.each<[string, unknown]>([
    ['no trust', { evaluationTime: EVALUATION_TIME }],
    ['no evaluationTime', { trust: fast().trust }],
    ['a NaN limit', fast({ limits: { maxEvents: Number.NaN } })],
  ])('throw a TypeError naming verifySubmission for %s, before reading the input', async (_label, options) => {
    const error = await rejectionOf(verifySubmission(bytesOf('not a proof'), options as SubmissionVerifyOptions));

    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toMatch(/^verifySubmission: /);
  });

  it('apply the exam package to every proof', async () => {
    const result = await verifyReadable(await zipOf(honestTab('a')), fast({ examPackage: {} }));

    expect(readableAt(result, 'a_proof.json').proof.reasons).toEqual([
      { source: 'exam-package', code: 'proof-has-no-exam' },
    ]);
  });
});

describe('the progress of each file', () => {
  it('starts every proof at 0 and ends it at its number of events, naming which proof it is', async () => {
    const events = honestProof('a').proof.events.length;
    const seen: SubmissionFileProgress[] = [];
    await verifySubmission(
      await zipOf({ ...honestTab('b'), ...honestTab('a'), 'c_proof.json': '{' }),
      fast({ onFileProgress: (progress) => seen.push(progress) })
    );

    const edges = seen.filter(({ current }) => current === 0 || current === events);
    expect(edges).toEqual([
      { index: 0, count: 2, path: 'a_proof.json', current: 0, total: events },
      { index: 0, count: 2, path: 'a_proof.json', current: events, total: events },
      { index: 1, count: 2, path: 'b_proof.json', current: 0, total: events },
      { index: 1, count: 2, path: 'b_proof.json', current: events, total: events },
    ]);
  });

  it('is also reported for a proof that is not checked', async () => {
    const seen: SubmissionFileProgress[] = [];
    const proof = { ...honestProof('a'), version: '9.9.9' };
    await verifySubmission(bytesOf(proofJson(proof)), fast({ onFileProgress: (progress) => seen.push(progress) }));

    expect(seen).toEqual([{ index: 0, count: 1, current: 0, total: proof.proof.events.length }]);
  });

  it('keeps the onProgress of verifyProof working for every proof', async () => {
    const seen: number[] = [];
    await verifySubmission(
      await zipOf({ ...honestTab('a'), ...honestTab('b') }),
      fast({ onProgress: (current) => seen.push(current) })
    );

    expect(seen.filter((current) => current === 1)).toHaveLength(2);
  });
});

describe('aborting while a submission is verified', () => {
  it.each([
    ['the first proof', 'a_proof.json'],
    ['a later proof', 'b_proof.json'],
  ])('rejects with the abort reason when aborted during %s', async (_label, path) => {
    const reason = new Error('stop verifying');
    const controller = new AbortController();
    const onFileProgress = (progress: SubmissionFileProgress) => {
      if (progress.path === path && progress.current === 1) controller.abort(reason);
    };
    const pending = verifySubmission(
      await zipOf({ ...honestTab('a'), ...honestTab('b') }),
      fast({ signal: controller.signal, onFileProgress })
    );

    expect(await rejectionOf(pending)).toBe(reason);
  });

  it('does not start the remaining proofs once aborted', async () => {
    const controller = new AbortController();
    const started = new Set<string | undefined>();
    const onFileProgress = (progress: SubmissionFileProgress) => {
      started.add(progress.path);
      if (progress.current === 1) controller.abort(new Error('stop verifying'));
    };
    const zip = await zipOf({ ...honestTab('a'), ...honestTab('b') });

    await rejectionOf(verifySubmission(zip, fast({ signal: controller.signal, onFileProgress })));

    expect([...started]).toEqual(['a_proof.json']);
  });

  it('rejects instead of answering when the container has nothing left to verify', async () => {
    const container = await readSubmission(await zipOf({ 'a_proof.json': '{' }));
    const reason = new Error('stop');

    const pending: Promise<SubmissionResult> = verifySubmission(container, fast({ signal: AbortSignal.abort(reason) }));

    expect(await rejectionOf(pending)).toBe(reason);
  });
});

describe('the result of each file as soon as it is decided (#1260)', () => {
  const entries: Entries = {
    ...honestTab('b'),
    ...honestTab('a'),
    'c_proof.json': '{',
    'a2_proof.json': '{"hello":1}',
  };

  it('gives every file of the result once: the proofs in the order they are verified, then the unreadable files', async () => {
    const seen: SubmissionFileResult[] = [];

    const result = await verifyReadable(await zipOf(entries), fast({ onFileResult: (file) => void seen.push(file) }));

    expect(seen.map((file) => file.path)).toEqual(['a_proof.json', 'b_proof.json', 'a2_proof.json', 'c_proof.json']);
    expect([...seen].sort((x, y) => (x.path! < y.path! ? -1 : 1))).toEqual(result.files);
  });

  it('gives the public result alone, with nothing about the detail of the proof', async () => {
    const argumentCounts: number[] = [];

    await verifySubmission(
      await zipOf(honestTab('a')),
      fast({ onFileResult: (...args: unknown[]) => void argumentCounts.push(args.length) })
    );

    expect(argumentCounts).toEqual([1]);
  });

  it('does not start the next proof until a returned promise settles', async () => {
    const order: string[] = [];
    const onFileResult = async (file: SubmissionFileResult) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push(`result ${file.path}`);
    };
    const onFileProgress = (progress: SubmissionFileProgress) => {
      if (progress.current === 0) order.push(`start ${progress.path}`);
    };

    await verifySubmission(
      await zipOf({ ...honestTab('a'), ...honestTab('b') }),
      fast({ onFileResult, onFileProgress })
    );

    expect(order).toEqual(['start a_proof.json', 'result a_proof.json', 'start b_proof.json', 'result b_proof.json']);
  });

  it('rejects with the error of onFileResult without verifying the remaining proofs', async () => {
    const failure = new Error('cannot show the result');
    const started: Array<string | undefined> = [];

    const error = await rejectionOf(
      verifySubmission(
        await zipOf({ ...honestTab('a'), ...honestTab('b') }),
        fast({
          onFileProgress: (progress) => void (progress.current === 0 && started.push(progress.path)),
          onFileResult: () => {
            throw failure;
          },
        })
      )
    );

    expect([error, started]).toEqual([failure, ['a_proof.json']]);
  });
});

describe('a proof whose verification throws (#1260)', () => {
  const failure = new Error('the verification of a broke');
  /** a の検証を始めたところで例外を投げる */
  const throwingOnA = (progress: SubmissionFileProgress) => {
    if (progress.path === 'a_proof.json' && progress.current === 0) throw failure;
  };

  it('rejects the submission at once, without verifying the remaining proofs', async () => {
    const results: Array<string | undefined> = [];

    const error = await rejectionOf(
      verifySubmission(
        await zipOf({ ...honestTab('a'), ...honestTab('b') }),
        fast({ onFileProgress: throwingOnA, onFileResult: (file) => void results.push(file.path) })
      )
    );

    expect([error, results]).toEqual([failure, []]);
  });
});
