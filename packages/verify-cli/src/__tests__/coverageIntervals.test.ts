/**
 * 区間ごとの分析の材料 (#1019) の、CLI のファイル出力のテスト。
 *
 * 数え方は shared の `coverageIntervals.test.ts`、Web と同じ値になることは verify の `specWebCliParity.test.ts` が見る。
 * ここは、`--analysis-json` にだけ全区間が載り、サーバの時刻が Tier A・S (ADR-0024) へ出ないことを見る。
 */

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnalysisReport, CoverageIntervalSummary, ProofFile } from '@typedcode/shared';
import { verifyProof } from '../verify.js';
import { fixture, runSourceCli } from './helpers/runCli.js';

/** 集計の失敗を起こす。実物の失敗の条件は shared の `coverageIntervals.test.ts` が見る */
const counting = vi.hoisted(() => ({ fails: false }));
vi.mock('@typedcode/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@typedcode/shared')>();
  const summarizeCoverageIntervals: typeof actual.summarizeCoverageIntervals = (input) =>
    counting.fails ? { status: 'failed' } : actual.summarizeCoverageIntervals(input);
  return { ...actual, summarizeCoverageIntervals };
});

afterEach(() => {
  counting.fails = false;
});

describe('the input counted by interval in the CLI files (#1019)', () => {
  it('is in --analysis-json next to the totals it adds up to, and in no other file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tc-intervals-'));
    const out = (flag: string) => join(dir, `${flag}.json`);
    const read = (flag: string) => readFileSync(out(flag), 'utf-8');
    const others = ['result-json', 'analysis-bundle', 'aggregate-bundle'];
    const { exitCode, stdout } = runSourceCli([
      fixture('proofs', 'valid.json'),
      ...['analysis-json', ...others].flatMap((flag) => [`--${flag}`, out(flag)]),
    ]);
    expect(exitCode, stdout).toBe(0);

    const [entry] = JSON.parse(read('analysis-json')) as Array<{
      analysis: AnalysisReport;
      coverageIntervals: Extract<CoverageIntervalSummary, { status: 'available' }>;
    }>;
    const { intervals } = entry!.coverageIntervals;
    const inserted = intervals.reduce((sum, { editEvidence }) => sum + editEvidence.insertedChars, 0);
    expect(inserted).toBeGreaterThan(0);
    expect(inserted).toBe(entry!.analysis.coverage!.editEvidence.insertedChars);
    for (const flag of others) {
      expect(read(flag).length, `${flag} was written`).toBeGreaterThan(100);
      expect(read(flag), flag).not.toContain('coverageIntervals');
    }
  });

  it('leaves the verdict and every other result as they were when it cannot be counted', async () => {
    const proof = JSON.parse(readFileSync(fixture('proofs', 'valid.json'), 'utf-8')) as ProofFile;
    const { coverageIntervals, ...counted } = await verifyProof(proof, { mode: 'fast' });
    counting.fails = true;
    const { coverageIntervals: failed, ...uncounted } = await verifyProof(proof, { mode: 'fast' });
    expect([coverageIntervals?.status, failed?.status]).toEqual(['available', 'failed']);
    expect(uncounted.valid).toBe(true);
    // duration は検証にかかった時間なので、毎回違う
    expect({ ...uncounted, duration: 0 }).toEqual({ ...counted, duration: 0 });
  });
});
