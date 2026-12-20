/**
 * 署名チェックポイントを受け取った記録から読める時刻の範囲の、CLI での出し方のテスト (#1147)。
 *
 * 区間の境界と数え方は shared の `checkpointIntervals.test.ts`・`checkpointReceiptSummary.test.ts`、Web と同じ値になることは
 * verify の `specWebCliParity.test.ts` が見る。ここは、書くのが「A の発行より後、B の発行より前」だけであること・記録の有無の
 * 分け方・絞った表示と全件の JSON・判定に効かないことを見る。
 */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type {
  AvailableCheckpointReceipts,
  CheckpointIssueInterval,
  CheckpointPublicKey,
  CheckpointReceiptSummary,
  ExportedProofV2,
  ProofFile,
} from '@typedcode/shared';
import { formatResult, type VerificationOutput } from '../output.js';
import { buildResultEntry } from '../resultJson.js';
import { verifyProof, type CLIVerificationResult } from '../verify.js';
import { loadFrozen, loadFrozenProof } from './helpers/frozenV1.js';
import { fixture, runSourceCli } from './helpers/runCli.js';

/** 不正を示す言葉 (ADR-0068 の決定 3: 足りない記録を、不正の証拠に見せない) */
const ACCUSING =
  /cheat|misconduct|tamper|suspicious|violation|fraud|dishonest|illegal|forg|fake|stripped|removed|hid(?:den|e)/i;
/** その間に何をしていたか・なぜ空いたかを推測する言葉。記録から言えるのは発行の前後だけ (受け入れ条件 5) */
const GUESSING = /offline|disconnect|network|idle|inactiv|pause|break|away|absen|delay|late|because|probably|likely/i;

const frozenV2 = (name: string): ProofFile => loadFrozen<ProofFile>(`../typing-proof-2/${name}.proof.json`);
const KEYS = [loadFrozen<CheckpointPublicKey>('../typing-proof-2/checkpoint-key.json')];
const verify = (proof: unknown) => verifyProof(proof as ProofFile, { mode: 'fast', signedCheckpointKeyRegistry: KEYS });

function plainLines(result: VerificationOutput): string[] {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: CLI 自身の色付けの除去そのものが目的
  const plain = formatResult(result).replace(/\x1b\[[0-9;]*m/g, '');
  return plain.split('\n');
}

/** 受領の行 (見出しと、字下げした続きの行) を取り出す。無ければ null */
function section(result: VerificationOutput): string[] | null {
  const lines = plainLines(result);
  const start = lines.findIndex((line) => line.startsWith('Checkpoint receipts:'));
  if (start < 0) return null;
  const end = lines.findIndex((line, index) => index > start && !line.startsWith('  '));
  return lines.slice(start, end < 0 ? undefined : end);
}

/** 凍結した typing-proof@2 の session proof (署名 cp 4・受領 3) の検証の結果 */
let session: CLIVerificationResult;
beforeAll(async () => {
  session = await verify(frozenV2('session'));
});

const sectionOf = (checkpointReceipts: CheckpointReceiptSummary): string[] =>
  section({ ...session, checkpointReceipts })!;

const issue = (checkpointIndex: number, seconds: number) => ({
  checkpointIndex,
  serverTimestamp: new Date(Date.UTC(2026, 11, 20, 0, 0, seconds)).toISOString(),
});

/** `seconds` 秒ずつあいた発行の間の区間を並べた要約 */
function withGaps(seconds: number[]): AvailableCheckpointReceipts {
  let at = 0;
  const intervals = seconds.map((gap, index): CheckpointIssueInterval => {
    const issuedAfter = issue(index, at);
    at += gap;
    return {
      fromEventIndex: index * 10,
      toEventIndex: index * 10 + 9,
      issuedAfter,
      issuedBefore: issue(index + 1, at),
    };
  });
  return {
    status: 'available',
    count: seconds.length,
    missingCheckpointEventIndexes: [],
    untrustedEnvironmentEventIndexes: [],
    intervals,
  };
}

describe('the receipts of signed checkpoints in the CLI output (#1147)', () => {
  it('say only after and before which issue the events of the frozen typing-proof@2 proof were recorded', () => {
    // 署名 cp はイベント 0・22・43・47 を指し、受領はイベント 10・23・44 にある
    expect(section(session)).toEqual([
      'Checkpoint receipts: 3',
      '  Event #0: recorded before signed checkpoint #0 was issued (2026-12-20T00:00:00.900Z)',
      '  Events #1-#9: recorded before signed checkpoint #1 was issued (2026-12-20T00:00:03.000Z)',
      '  Events #10-#22: recorded after signed checkpoint #0 was issued (2026-12-20T00:00:00.900Z) and before signed checkpoint #1 was issued (2026-12-20T00:00:03.000Z)',
      '  Events #23-#43: recorded after signed checkpoint #1 was issued (2026-12-20T00:00:03.000Z) and before signed checkpoint #2 was issued (2026-12-20T00:00:26.700Z)',
      '  Events #44-#47: recorded after signed checkpoint #2 was issued (2026-12-20T00:00:26.700Z) and before signed checkpoint #3 was issued (2026-12-20T00:00:46.700Z)',
    ]);
  });

  it('come right after the lines about the signed checkpoints', () => {
    const lines = plainLines(session);
    const at = lines.indexOf('Checkpoint receipts: 3');
    const anchoring = lines.findIndex((line) => line.startsWith('Anchoring:'));
    expect(anchoring).toBeGreaterThan(0);
    expect(lines.slice(anchoring + 1, at).filter((line) => !line.startsWith('  '))).toEqual([]);
  });

  it('list only the ranges with the longest time between two issues, and say so with the total', () => {
    const lines = sectionOf(withGaps([10, 900, 11, 12, 600, 13, 14]));
    expect(lines.map((line) => line.match(/^ {2}Events #(\d+)-/)?.[1]).filter(Boolean)).toEqual([
      '10',
      '30',
      '40',
      '50',
      '60',
    ]);
    expect(lines.at(-1)).toBe(
      '  (only the 5 ranges with the longest time between two issues, out of 7; --result-json has all of them)'
    );
  });

  it('are all in the result JSON, even when the text lists only some of them', () => {
    const checkpointReceipts = withGaps([10, 900, 11, 12, 600, 13, 14]);
    const entry = buildResultEntry('a.json', true, { ...session, checkpointReceipts });
    expect(entry.checkpointReceipts).toEqual(checkpointReceipts);
  });

  it('say how many receipts are not counted, and why, instead of leaving them out', () => {
    expect(
      sectionOf({
        ...withGaps([10]),
        count: 4,
        missingCheckpointEventIndexes: [20, 30],
        untrustedEnvironmentEventIndexes: [40],
      })
    ).toEqual([
      'Checkpoint receipts: 4',
      expect.stringMatching(/^ {2}Events #0-#9: /),
      '  2 receipt(s) not counted as a lower bound: their signed checkpoint is not in the proof',
      '  1 receipt(s) not counted as a lower bound: their signed checkpoint is signed by a key of an environment that this verifier does not trust',
    ]);
  });

  it.each([
    ['typing-proof@1', () => loadFrozenProof('casual')],
    ['legacy 1.2.0', () => JSON.parse(readFileSync(fixture('proofs', 'valid.json'), 'utf-8')) as ProofFile],
  ])('are told apart from zero for a version that does not record them (%s)', async (_, load) => {
    expect(section(await verify(load()))).toEqual([
      'Checkpoint receipts: not recorded by this proof version (this does not mean zero)',
    ]);
  });

  it('are "no record" instead of zero for a typing-proof@2 proof that holds none', async () => {
    expect(section(await verify(frozenV2('casual')))).toEqual(['Checkpoint receipts: no record']);
  });

  it('are not shown when a signed checkpoint does not pass the check, in the text and in the result JSON', async () => {
    const proof = frozenV2('session') as unknown as ExportedProofV2;
    proof.checkpoints![3]!.signature!.payload.serverTimestamp = '2030-01-01T00:00:00.000Z';
    const result = await verify(proof);
    expect(section(result)).toEqual([
      'Checkpoint receipts: not shown (the proof did not pass the hash chain check or the signed checkpoint check)',
    ]);
    expect(buildResultEntry('a.json', result.valid, result).checkpointReceipts).toEqual({ status: 'check-failed' });
  });

  it('have no line for a proof that this verifier did not check', async () => {
    const result = await verify({ ...frozenV2('session'), specVersion: 99 });
    expect(section(result)).toBeNull();
    expect(buildResultEntry('a.json', false, result)).not.toHaveProperty('checkpointReceipts');
  });

  it('use no word that suggests misconduct or guesses what happened in between, whatever their state', () => {
    const [both] = withGaps([900]).intervals as [CheckpointIssueInterval];
    const states: CheckpointReceiptSummary[] = [
      { status: 'not-recorded-by-spec' },
      { status: 'check-failed' },
      { status: 'no-record' },
      withGaps([10, 900, 11, 12, 600, 13, 14]),
      {
        ...withGaps([]),
        count: 5,
        missingCheckpointEventIndexes: [1],
        untrustedEnvironmentEventIndexes: [2],
        intervals: [
          { ...both, issuedAfter: null },
          { ...both, issuedBefore: null },
          { ...both, issuedAfter: null, issuedBefore: null },
        ],
      },
    ];
    const lines = states.flatMap(sectionOf);
    expect(lines.length, 'every state is rendered').toBe(16);
    expect(lines.filter((line) => ACCUSING.test(line) || GUESSING.test(line) || /undefined|null/.test(line))).toEqual(
      []
    );
  });
});

describe('the files written by the real CLI (#1147)', () => {
  it('hold the receipts in --result-json only', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tc-verify-cli-receipts-'));
    const proofPath = join(dir, 'proof.json');
    writeFileSync(proofPath, JSON.stringify(frozenV2('casual')), 'utf-8');
    const out = (flag: string) => join(dir, `${flag}.json`);
    const read = (flag: string) => readFileSync(out(flag), 'utf-8');
    const others = ['analysis-json', 'analysis-bundle', 'aggregate-bundle'];
    const { exitCode, stdout } = runSourceCli([
      proofPath,
      ...['result-json', ...others].flatMap((flag) => [`--${flag}`, out(flag)]),
    ]);
    expect(exitCode, stdout).toBe(0);

    const [entry] = JSON.parse(read('result-json')) as Array<{ checkpointReceipts: CheckpointReceiptSummary }>;
    expect(entry!.checkpointReceipts).toEqual({ status: 'no-record' });
    for (const flag of others) {
      expect(read(flag).length, `${flag} was written`).toBeGreaterThan(100);
      expect(read(flag), flag).not.toContain('checkpointReceipts');
    }
  });
});
