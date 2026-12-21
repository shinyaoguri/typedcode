/**
 * `@typedcode/verifier/legacy-view` (#811 段階 E)。公式アプリの既存の表示が読む shared の結果と events を、公開入口と同じ
 * 検証の経路で返す (公開の契約ではない)。
 */

import { describe, expect, it } from 'vitest';
import { ZipEntryLimitExceededError } from '@typedcode/shared';
import {
  readableEvents,
  verifyProofWithDetail,
  verifySubmissionWithDetail,
  type SubmissionFileDetail,
  type SubmissionProofFailure,
} from '../legacyView.js';
import { verifyProof, verifySubmission, type SubmissionFileProgress, type SubmissionInput } from '../index.js';
import { frozenOptions, loadLegacyProof, loadV1Proof } from './fixtures.js';
import { HONEST_CONTENT, bytesOf, honestProof, honestTab, proofJson, rejectionOf, zipOf } from './submissions.js';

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
