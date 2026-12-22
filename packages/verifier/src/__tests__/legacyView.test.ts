/**
 * `@typedcode/verifier/legacy-view` (#811 段階 E)。公式アプリの既存の表示が読む shared の結果と events を、公開入口と同じ
 * 検証の経路で返す (公開の契約ではない)。
 */

import { describe, expect, it } from 'vitest';
import { ZipEntryLimitExceededError } from '@typedcode/shared';
import {
  checkSubmissionWithDetail,
  readSubmissionWithDetail,
  readableEvents,
  screenshotArtifactsOf,
  verifyProofWithDetail,
  verifySubmissionFileWithDetail,
  verifySubmissionWithDetail,
  type SubmissionFileDetail,
  type SubmissionProofFailure,
} from '../legacyView.js';
import {
  readSubmission,
  verifyProof,
  verifySubmission,
  type SubmissionContainer,
  type SubmissionFileProgress,
  type SubmissionInput,
} from '../index.js';
import { frozenOptions, loadLegacyProof, loadV1Proof } from './fixtures.js';
import {
  HONEST_CONTENT,
  bytesOf,
  corruptEntry,
  forgeDeclaredSize,
  honestProof,
  honestTab,
  proofJson,
  rejectionOf,
  totalBytes,
  zipOf,
} from './submissions.js';

describe('verifyProofWithDetail', () => {
  it('returns the same public result as verifyProof', async () => {
    const options = frozenOptions({ mode: 'fast', examPackage: {} });

    const { result } = await verifyProofWithDetail(loadLegacyProof('exam-v1'), options);

    expect(result).toEqual(await verifyProof(loadLegacyProof('exam-v1'), options));
  });

  it('returns the shared result with the legacy detail the official apps display', async () => {
    const { spec } = await verifyProofWithDetail(loadLegacyProof('casual-anchored'), frozenOptions({ mode: 'fast' }));

    expect(spec.support.spec).toBe('legacy-typing-proof@1.2.0');
    expect(spec.detail && 'legacyProof' in spec.detail).toBe(true);
  });

  it('returns the shared result with the typing-proof@1 detail the official apps display', async () => {
    const { spec } = await verifyProofWithDetail(loadV1Proof('session'), frozenOptions({ mode: 'fast' }));

    expect(spec.detail && 'languageHistory' in spec.detail).toBe(true);
  });

  it('returns the very events of a proof the verifier read', async () => {
    const proof = loadV1Proof('session');

    const { events } = await verifyProofWithDetail(proof, frozenOptions({ mode: 'fast' }));

    expect(events).toBe(proof.proof.events);
  });

  it('returns the readable events of an unsupported version, so the result can still be drawn', async () => {
    const proof = { ...loadLegacyProof('casual-anchored'), version: '9.9.9' };

    const { result, events } = await verifyProofWithDetail(proof, frozenOptions({ mode: 'fast' }));

    expect(result.decision).toBe('unsupported');
    expect(events).toBe(proof.proof.events);
  });
});

describe('readableEvents', () => {
  const withEvents = (events: unknown) => ({ version: '2.0.0', proof: { events } });

  it.each([
    ['no input', undefined],
    ['null', null],
    ['a string', 'proof'],
    ['a proof without a body', { version: '2.0.0' }],
    ['events that are not an array', withEvents({ length: 3 })],
    ['a null event', withEvents([null])],
    ['an event without its fields', withEvents([{ type: 'contentChange' }])],
  ])('returns no events for %s, so drawing the result never throws', (_label, input) => {
    expect(readableEvents(input)).toEqual([]);
  });
});

describe('verifySubmissionWithDetail', () => {
  const options = frozenOptions({ mode: 'fast' });

  async function readable(input: SubmissionInput) {
    const run = await verifySubmissionWithDetail(input, options);
    if (run.status !== 'readable') throw new Error('unexpected unreadable submission');
    return run;
  }

  it('returns the same public result as verifySubmission', async () => {
    const zip = await zipOf({ ...honestTab('a'), ...honestTab('b'), 'b.js': 'FAKE', 'c_proof.json': '{' });

    expect((await readable(zip)).result).toEqual(await verifySubmission(zip, options));
  });

  it('returns the detail of verifyProofWithDetail for each proof, in the order of the container', async () => {
    const { proofs, container } = await readable(await zipOf({ ...honestTab('b'), ...honestTab('a') }));
    const expected = await verifyProofWithDetail(honestProof('a'), options);

    expect(proofs.map((entry) => entry.path)).toEqual(['a_proof.json', 'b_proof.json']);
    expect(proofs[0]).toMatchObject(expected);
    expect(proofs[0]!.proof).toBe(container.proofs[0]!.proof);
  });

  it('returns the pair of each proof, whose source bytes the container gives back undecoded', async () => {
    const { proofs, container } = await readable(await zipOf({ ...honestTab('a'), 'a.js': '\ufeffFAKE' }));

    expect(proofs[0]!.pair).toEqual({
      proofPath: 'a_proof.json',
      status: 'mismatch',
      expectedSource: 'a.js',
      mismatch: { proofContentBytes: bytesOf(HONEST_CONTENT).length, sourceBytes: 7, firstDifferenceOffset: 0 },
    });
    expect(container.sources.find((source) => source.path === proofs[0]!.pair!.expectedSource)!.bytes).toEqual(
      bytesOf('\ufeffFAKE')
    );
  });

  it('keeps the expected name of a missing source, which the public result leaves out', async () => {
    const { proofs, result } = await readable(await zipOf({ 'a_proof.json': proofJson(honestProof('a')) }));

    expect(proofs[0]!.pair!.expectedSource).toBe('a.js');
    expect(JSON.stringify(result)).not.toContain('a.js');
  });

  it('returns the check of each screenshot and their summary', async () => {
    const manifest = JSON.stringify([{ filename: 'a.webp', imageHash: 'a'.repeat(64) }]);
    const { screenshots } = await readable(
      await zipOf({ ...honestTab('a'), 'screenshots/manifest.json': manifest, 'screenshots/a.webp': 'x' })
    );

    expect(screenshots).toEqual({
      checks: [{ filename: 'a.webp', imageHash: 'a'.repeat(64), status: 'tampered' }],
      summary: { total: 1, verified: 0, missing: 0, tampered: 1, chainOnly: 0 },
    });
  });

  it('returns neither a source report nor screenshot checks for a single JSON proof', async () => {
    const run = await readable(bytesOf(proofJson(honestProof('a'))));

    expect([run.report, run.screenshots, run.proofs[0]!.pair]).toEqual([undefined, undefined, undefined]);
  });

  it('returns the read error, with the original error as its cause, for an unreadable submission', async () => {
    const run = await verifySubmissionWithDetail(await zipOf(honestTab('a')), {
      ...options,
      limits: { maxEntries: 1 },
    });

    expect(run).toMatchObject({ status: 'unreadable', error: { code: 'max-entries-exceeded' } });
    expect((run as { error: Error }).error.cause).toBeInstanceOf(ZipEntryLimitExceededError);
  });
});

describe('the detail of each file as soon as it is decided (#1260)', () => {
  const options = frozenOptions({ mode: 'fast' });
  const manifest = JSON.stringify([{ filename: 'a.webp', imageHash: 'a'.repeat(64) }]);
  const entries = {
    ...honestTab('a'),
    ...honestTab('b'),
    'c_proof.json': '{',
    'screenshots/manifest.json': manifest,
    'screenshots/a.webp': 'x',
  };

  it('gives each verified proof the detail the run returns, with the checks of the whole submission', async () => {
    const seen: Array<[string | undefined, SubmissionFileDetail | undefined]> = [];

    const run = await verifySubmissionWithDetail(await zipOf(entries), {
      ...options,
      onFileResult: (file, detail) => void seen.push([file.path, detail]),
    });
    if (run.status !== 'readable') throw new Error('unexpected unreadable submission');

    expect(seen).toEqual([
      ['a_proof.json', { index: 0, proof: run.proofs[0], report: run.report, screenshots: run.screenshots }],
      ['b_proof.json', { index: 1, proof: run.proofs[1], report: run.report, screenshots: run.screenshots }],
      ['c_proof.json', undefined],
    ]);
  });

  describe('with onProofError', () => {
    const failure = new Error('the verification of a broke');
    /** a の検証を始めたところで例外を投げる (verifier の中で proof 1 件の検証が投げたときと同じ経路) */
    const throwingOnA = (progress: SubmissionFileProgress) => {
      if (progress.path === 'a_proof.json' && progress.current === 0) throw failure;
    };

    it('reports the proof that threw, verifies the remaining files, and then rejects with that error', async () => {
      const failures: SubmissionProofFailure[] = [];
      const results: Array<string | undefined> = [];

      const error = await rejectionOf(
        verifySubmissionWithDetail(await zipOf(entries), {
          ...options,
          onFileProgress: throwingOnA,
          onFileResult: (file) => void results.push(file.path),
          onProofError: (reported) => void failures.push(reported),
        })
      );

      expect(error).toBe(failure);
      expect(results).toEqual(['b_proof.json', 'c_proof.json']);
      expect(failures).toMatchObject([
        {
          index: 0,
          path: 'a_proof.json',
          proof: honestProof('a'),
          pair: { proofPath: 'a_proof.json', status: 'match' },
          report: { orphanSources: [] },
          screenshots: { summary: { tampered: 1 } },
          error: failure,
        },
      ]);
    });

    it('does not report an abort as a proof that threw, and verifies nothing more', async () => {
      const reason = new Error('stop verifying');
      const controller = new AbortController();
      const failures: SubmissionProofFailure[] = [];
      const started: Array<string | undefined> = [];

      const error = await rejectionOf(
        verifySubmissionWithDetail(await zipOf(entries), {
          ...options,
          signal: controller.signal,
          onFileProgress: (progress) => {
            if (progress.current === 0) started.push(progress.path);
            if (progress.current === 1) controller.abort(reason);
          },
          onProofError: (reported) => void failures.push(reported),
        })
      );

      expect([error, failures, started]).toEqual([reason, [], ['a_proof.json']]);
    });
  });
});

describe('readSubmissionWithDetail (#1264)', () => {
  const showAll = { include: () => true };

  it('reads the same container as readSubmission', async () => {
    const zip = await zipOf({ ...honestTab('a'), 'b_proof.json': '{', 'screenshots/manifest.json': '[]' });

    const read = await readSubmissionWithDetail(zip, showAll);

    expect(read).toMatchObject({ status: 'readable', container: await readSubmission(zip) });
  });

  it('returns the paths the submission reads in the order of the ZIP, and the files to show among them', async () => {
    const zip = await zipOf({ 'b/notes.txt': 'n', ...honestTab('a'), '.hidden': 'x', 'b/c.png': 'img' });

    const read = await readSubmissionWithDetail(zip, { include: (path) => path.startsWith('b/') });

    expect(read.paths).toEqual(['b/notes.txt', 'a_proof.json', 'a.js', 'b/c.png']);
    expect(read.files).toEqual([
      { path: 'b/notes.txt', bytes: bytesOf('n') },
      { path: 'b/c.png', bytes: bytesOf('img') },
    ]);
  });

  it('reads the files to show from the same extraction budget as the proofs, sources and screenshots', async () => {
    const entries = { ...honestTab('a'), 'README.md': 'n'.repeat(100) };
    const zip = forgeDeclaredSize(await zipOf(entries), 'README.md', 1);
    const limits = { maxTotalBytes: totalBytes(entries) - 1 };

    const read = await readSubmissionWithDetail(zip, { ...showAll, limits });

    expect(read).toMatchObject({ status: 'unreadable', error: { code: 'max-total-bytes-exceeded' } });
  });

  it('returns the files to show of a submission without a proof, with the no-proof error', async () => {
    const read = await readSubmissionWithDetail(await zipOf({ 'main.c': 'int main;' }), showAll);

    expect(read).toMatchObject({ status: 'unreadable', error: { code: 'no-proof' } });
    expect(read.files).toEqual([{ path: 'main.c', bytes: bytesOf('int main;') }]);
  });

  it('skips a file to show whose entry cannot be inflated, and still reads the submission', async () => {
    const zip = corruptEntry(await zipOf({ ...honestTab('a'), 'README.md': 'n'.repeat(100) }), 'README.md');

    const read = await readSubmissionWithDetail(zip, showAll);

    expect(read.status).toBe('readable');
    expect(read.files.map((file) => file.path)).toEqual(['a_proof.json', 'a.js']);
  });

  it('stops reading the files to show and rejects with the abort reason once aborted', async () => {
    const reason = new Error('stop reading');
    const controller = new AbortController();
    const asked: string[] = [];
    const include = (path: string) => {
      asked.push(path);
      controller.abort(reason);
      return true;
    };
    const zip = await zipOf({ ...honestTab('a'), 'README.md': 'n' });

    const error = await rejectionOf(readSubmissionWithDetail(zip, { include, signal: controller.signal }));

    expect([error, asked]).toEqual([reason, ['a_proof.json']]);
  });

  it.each([
    ['a broken JSON', async () => bytesOf('{'), 'invalid-json'],
    ['a JSON larger than the limit', async () => bytesOf(proofJson(honestProof('a'))), 'max-total-bytes-exceeded'],
    ['a ZIP larger than the limit', async () => zipOf({ ...honestTab('a'), 'b.txt': 'b' }), 'max-total-bytes-exceeded'],
  ])('returns the read error of %s instead of rejecting', async (_name, input, code) => {
    const read = await readSubmissionWithDetail(await input(), { ...showAll, limits: { maxTotalBytes: 10 } });

    expect(read).toMatchObject({ status: 'unreadable', error: { code }, paths: [], files: [] });
  });

  it('returns neither paths nor files to show for a single JSON proof', async () => {
    const read = await readSubmissionWithDetail(bytesOf(proofJson(honestProof('a'))), showAll);

    expect(read).toMatchObject({ status: 'readable', paths: [], files: [] });
  });

  it('rejects with a TypeError when the files to show are not chosen', async () => {
    const options = {} as Parameters<typeof readSubmissionWithDetail>[1];

    expect(await rejectionOf(readSubmissionWithDetail(bytesOf('{}'), options))).toEqual(
      new TypeError('readSubmissionWithDetail: options.include must be a function')
    );
  });
});

describe('screenshotArtifactsOf (#1264)', () => {
  it('returns the manifest entries the verifier checks and the image bytes', async () => {
    const manifest = JSON.stringify([{ filename: 'a.webp', imageHash: 'a'.repeat(64) }, { filename: 1 }]);
    const container = await readSubmission(
      await zipOf({ ...honestTab('a'), 'screenshots/manifest.json': manifest, 'screenshots/a.webp': 'x' })
    );

    expect(screenshotArtifactsOf(container)).toEqual({
      entries: [{ filename: 'a.webp', imageHash: 'a'.repeat(64) }],
      images: new Map([['a.webp', bytesOf('x').buffer]]),
    });
  });

  it('returns null for a submission without a screenshot manifest', async () => {
    expect(screenshotArtifactsOf(await readSubmission(await zipOf(honestTab('a'))))).toBeNull();
  });

  it('throws a TypeError for a value readSubmission did not return', () => {
    expect(() => screenshotArtifactsOf({} as SubmissionContainer)).toThrow(
      new TypeError('screenshotArtifactsOf: the container must be the one readSubmission returned')
    );
  });
});

describe('verifySubmissionFileWithDetail (#1264)', () => {
  const options = frozenOptions({ mode: 'fast' });
  const manifest = JSON.stringify([{ filename: 'a.webp', imageHash: 'a'.repeat(64) }]);

  it.each([
    ['a source that does not match', { ...honestTab('a'), ...honestTab('b'), 'b.js': 'FAKE' }],
    ['a tampered screenshot', { ...honestTab('a'), 'screenshots/manifest.json': manifest, 'screenshots/a.webp': 'x' }],
    ['a missing source', { 'a_proof.json': proofJson(honestProof('a')) }],
  ])('returns, for each proof of a submission with %s, the file verifySubmission returns', async (_name, entries) => {
    const container = await readSubmission(await zipOf(entries));
    const whole = await verifySubmission(container, options);

    const files = await Promise.all(
      container.proofs.map(
        async (_proof, index) => (await verifySubmissionFileWithDetail(container, index, options)).file
      )
    );

    expect(whole.status === 'readable' && whole.files).toEqual(files);
  });

  it('returns the detail verifySubmissionWithDetail gives the same proof', async () => {
    const entries = { ...honestTab('a'), ...honestTab('b'), 'screenshots/manifest.json': manifest };
    const container = await readSubmission(await zipOf(entries));
    const run = await verifySubmissionWithDetail(container, options);
    if (run.status !== 'readable') throw new Error('unexpected unreadable submission');

    const { detail } = await verifySubmissionFileWithDetail(container, 1, options);

    expect(detail).toEqual({ index: 1, proof: run.proofs[1], report: run.report, screenshots: run.screenshots });
  });

  it('checks the sources and screenshots of a container once, and gives every proof the same checks', async () => {
    const container = await readSubmission(await zipOf({ ...honestTab('a'), ...honestTab('b') }));

    const first = await verifySubmissionFileWithDetail(container, 0, options);
    const second = await verifySubmissionFileWithDetail(container, 1, options);

    expect(second.detail.report).toBe(first.detail.report);
    expect(await checkSubmissionWithDetail(container)).toEqual({
      report: first.detail.report,
      screenshots: first.detail.screenshots,
    });
  });

  it('gives a single JSON proof neither a source report nor screenshot checks', async () => {
    const container = await readSubmission(bytesOf(proofJson(honestProof('a'))));

    expect((await verifySubmissionFileWithDetail(container, 0, options)).detail).toEqual({
      index: 0,
      proof: expect.objectContaining({ proof: container.proofs[0]!.proof }),
    });
  });

  it.each([-1, 0.5, 1])('rejects with a RangeError for the index %s, which points at no proof', async (index) => {
    const container = await readSubmission(await zipOf(honestTab('a')));

    expect(await rejectionOf(verifySubmissionFileWithDetail(container, index, options))).toBeInstanceOf(RangeError);
  });

  it.each([
    [
      'verifySubmissionFileWithDetail',
      (forged: SubmissionContainer) => verifySubmissionFileWithDetail(forged, 0, options),
    ],
    ['checkSubmissionWithDetail', (forged: SubmissionContainer) => checkSubmissionWithDetail(forged)],
  ])('%s rejects with a TypeError for a container readSubmission did not return', async (caller, call) => {
    const forged = {
      kind: 'zip',
      proofs: [{ proof: honestProof('a') }],
      sources: [],
    } as unknown as SubmissionContainer;

    expect(await rejectionOf(call(forged))).toEqual(
      new TypeError(`${caller}: the container must be the one readSubmission returned`)
    );
  });

  it('rejects with a TypeError when the trust input is missing', async () => {
    const container = await readSubmission(await zipOf(honestTab('a')));
    const missing = {} as Parameters<typeof verifySubmissionFileWithDetail>[2];

    const error = await rejectionOf(verifySubmissionFileWithDetail(container, 0, missing));

    expect(error).toBeInstanceOf(TypeError);
    expect((error as TypeError).message).toMatch(/^verifySubmissionFileWithDetail: /);
  });
});
