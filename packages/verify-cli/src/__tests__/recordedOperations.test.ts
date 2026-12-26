/**
 * typing-proof@2 で増えた記録 (編集の原因・検索と置換・撮影の失敗・実行環境の確認) と、答案の文字の由来の出し方のテスト
 * (#1145・#1146)。
 *
 * 数え方は shared の `recordedOperations.test.ts`、Web と同じ値になることは verify の `specWebCliParity.test.ts` が見る。
 * ここは CLI の言葉の分け方 (この版では記録しない / 記録が無い / 不明 / 検査を通らなかった)・利用者が入れた文字列の無害化・
 * 検索語が出てよいファイルとよくないファイルを見る。
 */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CHARACTER_ORIGINS,
  typingProofV2,
  type AvailableRecordedOperations,
  type ExportedProofV2,
  type ProofFile,
  type RecordedOperations,
  type RecordedReplacement,
  type RecordedSearch,
} from '@typedcode/shared';
import { formatResult, type VerificationOutput } from '../output.js';
import { buildResultEntry } from '../resultJson.js';
import { verifyProof } from '../verify.js';
import { loadFrozen } from './helpers/frozenV2.js';
import { fixture, runSourceCli } from './helpers/runCli.js';

const HEADING = '--- Recorded operations ---';

/** 不正を示す言葉 (ADR-0068 の決定 3: 足りない記録を、不正の証拠に見せない) */
const ACCUSING =
  /cheat|misconduct|tamper|suspicious|violation|fraud|dishonest|illegal|forg|fake|stripped|removed|hid(?:den|e)/i;

/** 凍結した typing-proof@2 の casual proof (読むだけ)。検索 1 件・置換 1 件・すべて置換 3 件・取り消し 3 件を持つ */
const frozenV2 = (): ExportedProofV2 => loadFrozen<ExportedProofV2>('typing-proof-2/casual.proof.json');

/**
 * 凍結 proof の写しのイベントの `data` を書き換え、チェーンをつなぎ直した proof。shared の記録器 (`V2Recorder`) は
 * verify-cli の `rootDir` の外で import できないので、shared の公開 API だけで組む (`helpers/postHocV1.ts` と同じ)。
 */
function rechained(rewrite: (type: string, data: Record<string, unknown>) => void): ExportedProofV2 {
  const proof = frozenV2();
  const { events } = proof.proof;
  for (const [index, event] of events.entries()) {
    rewrite(event.type, event.data as Record<string, unknown>);
    if (index > 0) event.previousHash = events[index - 1]!.hash;
    event.hash = typingProofV2.computeEventHashV2({ ...event });
  }
  for (const checkpoint of proof.checkpoints ?? []) checkpoint.hash = events[checkpoint.eventIndex]!.hash;
  proof.proof.finalHash = events.at(-1)!.hash;
  proof.typingProofData.finalEventChainHash = proof.proof.finalHash;
  proof.typingProofHash = typingProofV2.computeFinalHashV2(proof.typingProofData);
  return proof;
}

const verify = (proof: unknown) => verifyProof(proof as ProofFile, { mode: 'fast' });

/** 出力から「Recorded operations」の節の行だけを取り出す (見出しは除く)。節が無ければ null */
function section(result: VerificationOutput): string[] | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: CLI 自身の色付けの除去そのものが目的
  const plain = formatResult(result).replace(/\x1b\[[0-9;]*m/g, '');
  const lines = plain.split('\n');
  const start = lines.indexOf(HEADING);
  if (start < 0) return null;
  const end = lines.findIndex((line, index) => index > start && (line === '' || line.startsWith('--- ')));
  return lines.slice(start + 1, end < 0 ? undefined : end);
}

const NOTHING_RECORDED: AvailableRecordedOperations = {
  status: 'available',
  characterOrigins: {
    total: { inserted: 0, remaining: 0 },
    origins: [],
    internalCopySources: { external: { inserted: 0, remaining: 0 }, unknown: { inserted: 0, remaining: 0 } },
  },
  editCauses: [],
  replacementSources: [],
  findReplace: [],
  unrecordedReplacements: [],
  screenshotFailures: { count: 0, reasons: [] },
  lastEnvironmentProbe: null,
  typingAssist: null,
};

const searched = (text: string, overrides: Partial<RecordedSearch> = {}): RecordedSearch => ({
  action: 'search',
  eventIndex: 8,
  query: { text, length: text.length, truncated: false },
  querySource: 'typed',
  regex: false,
  matchCase: false,
  wholeWord: false,
  ...overrides,
});

const replaced = (overrides: Partial<RecordedReplacement> = {}): RecordedReplacement => ({
  ...searched('a'),
  action: 'replace',
  replacement: { text: 'xy', length: 2, truncated: false },
  replacementSource: 'pasted',
  preserveCase: false,
  matchCount: 2,
  ...overrides,
});

/** 要約の値だけを差し替えた結果を組み、節を取り出す */
async function sectionOf(operations: RecordedOperations): Promise<string[]> {
  return section({ ...(await verify(frozenV2())), recordedOperations: operations })!;
}

describe('the recorded operations in the CLI output (#1145)', () => {
  it('shows the causes of the edits and the find and replace of the frozen typing-proof@2 proof', async () => {
    expect(section(await verify(frozenV2()))).toEqual([
      'Characters by origin:',
      '  Total: 20 inserted, 15 left in the answer',
      '  Typing: 20 inserted, 15 left in the answer',
      'Edits by cause:',
      '  Typing: 16 edit(s), +16 chars',
      '  Delete: 1 edit(s), +0 chars',
      '  Replace: 1 edit(s), +1 chars',
      '  Replace all: 3 edit(s), +3 chars',
      '  Undo: 3 edit(s), +3 chars',
      'Text put in by replacing:',
      '  typed: 4 edit(s), +4 chars',
      'Find and replace:',
      '  Find "1" (typed) [match case] @ event 20',
      '  Replace "1" (typed) with "2" (typed), 1 match(es) [match case] @ event 21',
      '  Replace "a" (typed) with "x" (typed), 3 match(es) [match case] @ event 23',
      'Failed screenshots: no record',
      'Last environment check: 0s after the start, when recording started, completed @ event 1',
      'Typing aids: completion not known; auto-closing brackets not known; auto-indent not known',
    ]);
  });

  it('lists the inserted and the remaining characters by origin, and how many of the copies were from outside', async () => {
    const lines = await sectionOf({
      ...NOTHING_RECORDED,
      characterOrigins: {
        total: { inserted: 1_052, remaining: 1_045 },
        origins: [
          { origin: 'type', inserted: 1_000, remaining: 1_000 },
          { origin: 'internalCopy', inserted: 22, remaining: 20 },
          { origin: 'external', inserted: 30, remaining: 25 },
        ],
        internalCopySources: { external: { inserted: 16, remaining: 15 }, unknown: { inserted: 4, remaining: 3 } },
      },
    });
    expect(lines.slice(0, 7)).toEqual([
      'Characters by origin:',
      '  Total: 1,052 inserted, 1,045 left in the answer',
      '  Typing: 1,000 inserted, 1,000 left in the answer',
      "  Copied from this session's own text: 22 inserted, 20 left in the answer",
      '    originally from outside: 16 inserted, 15 left in the answer',
      '    original unknown: 4 inserted, 3 left in the answer',
      '  From outside (paste, drop): 30 inserted, 25 left in the answer',
    ]);
  });

  it('says that the origins could not be counted, without any number, when they do not add up to the answer', async () => {
    const [line, next] = await sectionOf({ ...NOTHING_RECORDED, characterOrigins: null });
    expect(line).toMatch(/^Characters by origin: could not be counted, .*\(this does not mean zero\)$/);
    expect(line).not.toMatch(/\d/);
    expect(next, 'the other records are still shown').toBe('Edits by cause: no record');
  });

  it('tells text replaced in from outside apart, and lists the failed screenshots with their reasons', async () => {
    const lines = await sectionOf({
      ...NOTHING_RECORDED,
      replacementSources: [{ source: 'pasted', edits: 2, insertedChars: 4 }],
      findReplace: [replaced({ regex: true, wholeWord: true, preserveCase: true })],
      screenshotFailures: {
        count: 3,
        reasons: [
          { reason: 'frame-unavailable', count: 1 },
          { reason: 'share-ended', count: 2 },
        ],
      },
      lastEnvironmentProbe: { eventIndex: 40, elapsedMs: 245_000, trigger: 'visible', status: 'failed' },
    });
    expect(lines).toEqual([
      'Characters by origin: no record',
      'Edits by cause: no record',
      'Text put in by replacing:',
      '  pasted or dropped from outside: 2 edit(s), +4 chars',
      'Find and replace:',
      '  Replace "a" (typed) with "xy" (pasted or dropped from outside), 2 match(es) [regex, whole word, preserve case] @ event 8',
      'Failed screenshots: 3 (no picture from the shared screen 1, screen sharing had ended 2)',
      'Last environment check: 4m 05s after the start, when the page was shown again, could not be completed @ event 40',
      'Typing aids: no record',
    ]);
  });

  it.each([['legacy 1.2.0', () => JSON.parse(readFileSync(fixture('proofs', 'valid.json'), 'utf-8')) as ProofFile]])(
    'says that %s does not record them, without any count',
    async (_, load) => {
      const lines = section(await verify(load()));
      expect(lines).toHaveLength(1);
      expect(lines![0]).toMatch(
        /^Not recorded by this proof version: character origins, edit causes, find and replace/
      );
      expect(lines![0]).not.toMatch(/\d/);
    }
  );

  it('calls a cause, an origin and a match count that could not be decided unknown', async () => {
    const lines = await sectionOf({
      ...NOTHING_RECORDED,
      editCauses: [{ kind: 'unknown', edits: 1, insertedChars: 3 }],
      findReplace: [replaced({ querySource: 'unknown', replacementSource: 'unknown', matchCount: null })],
    });
    expect(lines).toContain('  Unknown: 1 edit(s), +3 chars');
    expect(lines).toContain(
      '  Replace "a" (origin unknown) with "xy" (origin unknown), number of matches unknown @ event 8'
    );
  });

  it('says "no record" instead of zero when a typing-proof@2 proof holds none of them', async () => {
    expect(await sectionOf(NOTHING_RECORDED)).toEqual([
      'Characters by origin: no record',
      'Edits by cause: no record',
      'Find and replace: no record',
      'Failed screenshots: no record',
      'Last environment check: no record',
      'Typing aids: no record',
    ]);
  });

  it('names a replacement without its record as a gap in the list, instead of saying there is no record at all', async () => {
    const lines = await sectionOf({ ...NOTHING_RECORDED, unrecordedReplacements: [{ eventIndexes: [8, 9] }] });
    expect(lines).toContain('Find and replace:');
    expect(lines).toContain('  Replace: no record of what was replaced with what (2 edit(s)) @ event 8');
  });

  it('shows only that the check failed when the chain is broken, in the text and in the result JSON', async () => {
    const proof = rechained((type, data) => {
      if (type === 'replacePerformed') data.replacement = { text: 'SECRET-REPLACEMENT', length: 18 };
    });
    proof.proof.events[3]!.edit!.kind = 'suggest';
    const result = await verify(proof);
    expect(section(result)).toEqual(['Not shown: the proof did not pass the hash chain check.']);
    expect(buildResultEntry('a.json', result.valid, result).recordedOperations).toEqual({
      status: 'chain-check-failed',
    });
    expect(formatResult(result)).not.toContain('SECRET-REPLACEMENT');
  });

  it('has no section for a proof that this verifier did not check', async () => {
    const result = await verify({ ...frozenV2(), specVersion: 99 });
    expect(section(result)).toBeNull();
    expect(buildResultEntry('a.json', false, result)).not.toHaveProperty('recordedOperations');
  });

  it('uses no word that suggests misconduct, whatever the state of the records', async () => {
    const everything: AvailableRecordedOperations = {
      status: 'available',
      characterOrigins: {
        total: { inserted: 7, remaining: 7 },
        origins: CHARACTER_ORIGINS.map((origin) => ({ origin, inserted: 1, remaining: 1 })),
        internalCopySources: { external: { inserted: 1, remaining: 1 }, unknown: { inserted: 1, remaining: 1 } },
      },
      editCauses: typingProofV2.EDIT_KINDS_V2.map((kind) => ({ kind, edits: 1, insertedChars: 1 })),
      replacementSources: typingProofV2.TEXT_SOURCES_V2.map((source) => ({ source, edits: 1, insertedChars: 1 })),
      findReplace: [searched('a'), replaced({ matchCount: null })],
      unrecordedReplacements: [{ eventIndexes: [8] }],
      screenshotFailures: {
        count: 4,
        reasons: typingProofV2.SCREENSHOT_FAILURE_REASONS_V2.map((reason) => ({ reason, count: 1 })),
      },
      lastEnvironmentProbe: null,
      typingAssist: null,
    };
    const states: RecordedOperations[] = [
      everything,
      NOTHING_RECORDED,
      { ...NOTHING_RECORDED, characterOrigins: null },
      {
        ...NOTHING_RECORDED,
        typingAssist: { probes: 3, unreadable: 1, completion: 'on', brackets: 'mixed', indent: 'unknown' },
      },
      { status: 'not-recorded-by-spec' },
      { status: 'chain-check-failed' },
      ...typingProofV2.PROBE_TRIGGERS_V2.flatMap((trigger) =>
        typingProofV2.PROBE_STATUSES_V2.map((status) => ({
          ...NOTHING_RECORDED,
          lastEnvironmentProbe: { eventIndex: 1, elapsedMs: 0, trigger, status },
        }))
      ),
    ];
    const lines = (await Promise.all(states.map(sectionOf))).flat();
    expect(lines.length, 'every state is rendered').toBeGreaterThan(60);
    expect(lines.filter((line) => ACCUSING.test(line) || line.includes('undefined'))).toEqual([]);
  });
});

describe('a search term entered by the author in the CLI output (#1145)', () => {
  it('stays on one line with its control characters written out, so it can neither add a line nor move the cursor', async () => {
    const lines = await sectionOf({
      ...NOTHING_RECORDED,
      findReplace: [searched('\u001b[2K\r\nHash Chain:  PASS\t\u009b1A\u007f')],
    });
    expect(lines).toHaveLength(7);
    expect(lines[3]).toBe('  Find "\\u001b[2K\\r\\nHash Chain:  PASS\\t1A" (sanitized) (typed) @ event 8');
  });

  it('is cut for the display, with the original length when the proof itself holds only its beginning', async () => {
    const query = { text: 'b'.repeat(1_000), length: 1_234, truncated: true };
    const lines = await sectionOf({ ...NOTHING_RECORDED, findReplace: [searched('', { query })] });
    expect(lines[3]).toBe(
      `  Find "${'b'.repeat(199)} (sanitized) [only the first 1,000 of 1,234 chars are recorded] (typed) @ event 8`
    );
  });
});

describe('the files written by the real CLI for a typing-proof@2 proof (#1145)', () => {
  it('hold the search terms and the replacement texts in --result-json only', () => {
    const proof = rechained((type, data) => {
      if (type === 'searchPerformed') data.query = { text: 'SECRET-SEARCH', length: 13 };
      if (type === 'replacePerformed') data.replacement = { text: 'SECRET-REPLACEMENT', length: 18 };
    });
    const dir = mkdtempSync(join(tmpdir(), 'tc-verify-cli-recorded-'));
    const proofPath = join(dir, 'proof.json');
    writeFileSync(proofPath, JSON.stringify(proof), 'utf-8');
    const out = (flag: string) => join(dir, `${flag}.json`);
    const read = (flag: string) => readFileSync(out(flag), 'utf-8');
    const contentFree = ['analysis-json', 'analysis-bundle', 'aggregate-bundle'];
    const { exitCode, stdout } = runSourceCli([
      proofPath,
      ...['result-json', ...contentFree].flatMap((flag) => [`--${flag}`, out(flag)]),
    ]);
    expect(exitCode, stdout).toBe(0);

    const [entry] = JSON.parse(read('result-json')) as Array<{ recordedOperations: AvailableRecordedOperations }>;
    expect(entry!.recordedOperations.characterOrigins?.total.remaining).toBe(proof.content.length);
    expect(entry!.recordedOperations.findReplace.map((found) => Object.values(found).map((v) => v?.text ?? v))).toEqual(
      expect.arrayContaining([
        expect.arrayContaining(['search', 'SECRET-SEARCH']),
        expect.arrayContaining(['replace', 'SECRET-REPLACEMENT']),
      ])
    );
    for (const flag of contentFree) {
      expect(read(flag).length, `${flag} was written`).toBeGreaterThan(100);
      expect(read(flag), flag).not.toContain('SECRET');
      expect(read(flag), flag).not.toContain('characterOrigins');
    }
  });
});
