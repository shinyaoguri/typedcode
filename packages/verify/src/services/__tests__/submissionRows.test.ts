/**
 * 提出物の一覧の 1 行に出す値 (#1443)。凍結した記録を実際に検証した結果から作り、1 件の画面と同じ値になることと、検査していないものを
 * 「改変が見つからない」に数えないことを見る。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { summarizeProcess } from '@typedcode/shared';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { ProofFile, VerificationStatus, VerifyTabState } from '../../types.js';
import { runProofVerification } from '../proofVerification.js';
import {
  countSubmissions,
  matchesName,
  proofFacts,
  sortSubmissions,
  submissionRow,
  type ProofFacts,
} from '../submissionRows.js';
import { calculateTabTrust, statusOfTrust } from '../tabTrust.js';

const FROZEN = join(dirname(fileURLToPath(import.meta.url)), '../../../../shared/src/__tests__/fixtures/frozen-proofs');
const readProof = (path: string) => JSON.parse(readFileSync(join(FROZEN, path), 'utf-8')) as ProofFile;
const PRACTICE = readProof('typing-proof-2/casual.proof.json');
/** 改ざん: 5 件目のイベントの時刻を書き換える */
const BROKEN = structuredClone(PRACTICE);
(BROKEN as unknown as { proof: { events: Array<{ timestamp: number }> } }).proof.events[5]!.timestamp += 1;
const RETIRED = readProof('typing-proof-1/casual.proof.json');

function tab(id: string, status: VerificationStatus, extra: Partial<VerifyTabState> = {}): VerifyTabState {
  return {
    id,
    filename: `${id}_proof.json`,
    language: 'c',
    status,
    progress: 0,
    proofData: PRACTICE,
    verificationResult: null,
    ...extra,
  };
}

async function verified(id: string, proofData: ProofFile, extra: Partial<VerifyTabState> = {}): Promise<ProofFacts> {
  const verificationResult = await runProofVerification(proofData, { mode: 'fast' });
  const state = tab(id, 'verifying', { proofData, verificationResult, ...extra });
  return proofFacts({ ...state, status: statusOfTrust(calculateTabTrust(state, verificationResult)) });
}

const rowOf = (...proofs: ProofFacts[]) =>
  submissionRow({ key: 'S01', name: 'S01', proofIds: proofs.map(({ id }) => id) }, proofs);
const named = (name: string, values: object = {}) => ({ ...rowOf(practice), key: name, name, ...values });

let practice: ProofFacts;
let broken: ProofFacts;
let retired: ProofFacts;

beforeAll(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  practice = await verified('ok', PRACTICE);
  broken = await verified('broken', BROKEN);
  retired = await verified('retired', RETIRED);
});

describe('submissionRow', () => {
  it('shows the writing time, the length and the lane by the definitions of the screen of one proof', () => {
    const { events } = PRACTICE.proof;
    const summary = summarizeProcess(events);
    const row = rowOf(practice);

    expect(row.typingMs).toBe(events.at(-1)!.timestamp - events[0]!.timestamp);
    expect(row.chars).toBe(PRACTICE.content!.length);
    const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
    expect([sum(row.lane!.inserted), sum(row.lane!.deleted)]).toEqual([summary.insertedChars, summary.deletedChars]);
  });

  it('names the event at which a broken chain cannot be confirmed any more', () => {
    expect(rowOf(broken)).toMatchObject({
      status: 'error',
      attention: true,
      record: { kind: 'broken-chain', tone: 'fail', integrity: 'failed', brokenAt: 5 },
    });
  });

  it('marks a retired version as not checked, not as intact', () => {
    expect(rowOf(retired)).toMatchObject({
      attention: true,
      checked: false,
      record: { kind: 'unsupported', tone: 'unknown', integrity: 'not-evaluated' },
      time: { kind: 'not-checked', tone: 'unknown' },
    });
  });

  it.each([
    ['pending', PRACTICE, 'pending'],
    ['verifying', PRACTICE, 'verifying'],
    ['cancelled', PRACTICE, 'cancelled'],
    ['error', PRACTICE, 'check-failed'],
    ['error', null, 'unreadable'],
  ] as const)('gives %s without a result its own mark', (status, proofData, kind) => {
    const row = rowOf(proofFacts(tab('a', status, { proofData })));

    expect(row.record.kind).toBe(kind);
    expect(row.record.integrity).toBeUndefined();
    expect(countSubmissions([row]).intact).toBe(0);
  });

  it.each([
    ['mismatch', 'error', 'source-mismatch', 'fail'],
    ['missing-source', 'warning', 'source-missing', 'warn'],
    ['ambiguous', 'error', 'source-unchecked', 'fail'],
  ] as const)(
    'shows the submitted source (%s) although the record itself is intact',
    async (kind, severity, mark, tone) => {
      const facts = await verified('a', PRACTICE, {
        associatedSourceMismatch: { filename: 'main.c', additions: 0, deletions: 0, kind, severity },
      });

      expect(rowOf(facts)).toMatchObject({ attention: true, record: { kind: mark, tone, integrity: 'proven' } });
    }
  );

  it('shows the heaviest mark of several proofs with its number, and puts that proof first', () => {
    const row = rowOf(practice, retired, broken);

    expect(row.files.map(({ id }) => id)).toEqual(['broken', 'retired', 'ok']);
    expect(row.status).toBe('error');
    expect(row.record).toMatchObject({ kind: 'broken-chain', count: 1 });
    expect(rowOf(practice, retired).record).toMatchObject({ kind: 'unsupported', count: 1 });
    expect(row.chars).toBe(practice.writing!.chars + retired.writing!.chars + broken.writing!.chars);
  });

  it('is still being checked until the last proof is done', () => {
    const waiting = proofFacts(tab('a', 'verifying'));

    expect(rowOf(practice, waiting)).toMatchObject({ checking: true, record: { kind: 'verifying' } });
    expect(rowOf(broken, waiting)).toMatchObject({ checking: true, record: { kind: 'broken-chain' } });
  });
});

describe('the list of submissions', () => {
  it('counts only the submissions whose proofs were all checked and found intact', () => {
    const waiting = proofFacts(tab('a', 'pending'));
    const rows = [rowOf(practice), rowOf(practice, retired), rowOf(broken), rowOf(practice, waiting)];

    expect(countSubmissions(rows)).toEqual({ total: 4, checking: 1, intact: 1 });
  });

  it('sorts by number, keeps rows without a value at the end in both directions, and sorts names by their number', () => {
    const rows = [
      named('S10', { typingMs: 5 }),
      named('S2', { typingMs: null }),
      named('S9', { typingMs: 70 }),
      named('S1', { typingMs: 5 }),
    ];
    const order = (column: 'name' | 'time', descending: boolean) =>
      sortSubmissions(rows, { column, descending }).map(({ name }) => name);

    expect(order('name', false)).toEqual(['S1', 'S2', 'S9', 'S10']);
    expect(order('time', false)).toEqual(['S1', 'S10', 'S9', 'S2']);
    expect(order('time', true)).toEqual(['S9', 'S1', 'S10', 'S2']);
  });

  it('finds a name whatever the width and the case of the letters', () => {
    expect(['ｋ24', ' k24 ', 'K25', ''].map((query) => matchesName('K24017', query))).toEqual([
      true,
      true,
      false,
      true,
    ]);
  });
});
