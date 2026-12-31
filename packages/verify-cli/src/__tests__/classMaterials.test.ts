/**
 * `--class-package` (ADR-0715 / #1258): 提出 ZIP の教材の一覧 (`attachments.json`) を `.tcclass` の原本と proof ごとに照合し、
 * `--- Class materials (advisory) ---` 節と `--result-json` の `classMaterials` に出す。
 *
 * 契約: 照合は参考で、proof の合否 (`valid`) も終了コードも変えない。渡さなければ出力の形を変えない。原本が読めなければ全体を
 * 失敗にする (`--exam-package` と同じ)。コードの順と境界は shared の `classAttachments.test.ts` が持ち、ここは CLI の配線を固定する。
 */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EXAM_BUNDLE_SCHEMA,
  encodeClassPackage,
  planClassAttachments,
  readClassPackage,
  sourceSha256,
  type ClassAttachmentTabInput,
  type ClassPackageWithMaterials,
  type ClassSebEvidence,
  type TypingAssistCheck,
} from '@typedcode/shared';
import { formatClassMaterials } from '../output.js';
import { createDirNamer } from '../extractSources.js';
import { createInputRecords, verifyInput, type InputOptions, type InputRecords } from '../verifyInput.js';
import { templatedClassProof } from './helpers/classProof.js';
import { frozenPath } from './helpers/frozenV2.js';
import { fixture, runSourceCli } from './helpers/runCli.js';

/** 実 PoSW 付きの有効 proof (`filename: valid`・`content: ok`・`language: javascript`)。同梱ソースの期待名は `valid.js` */
const VALID = readFileSync(fixture('proofs', 'valid.json'), 'utf-8');
const TAMPERED = readFileSync(fixture('proofs', 'tampered.json'), 'utf-8');

const enc = new TextEncoder();
const INPUT = '10\n20\n30\n';

function tempPath(name: string): string {
  return join(mkdtempSync(join(tmpdir(), 'tc-verify-cli-class-')), name);
}

/** 教材 `input.txt` を持つ問題 `sum` の授業の原本 */
const CLASS_PACKAGE_JSON = encodeClassPackage({
  classId: 'week-5',
  allowed: { languages: ['javascript'] },
  bundle: { schema: EXAM_BUNDLE_SCHEMA, problems: [{ problemId: 'sum', statement: '# 合計' }] },
  materials: [{ problemId: 'sum', path: 'input.txt', bytes: enc.encode(INPUT) }],
});

function classPackage(): ClassPackageWithMaterials {
  const read = readClassPackage(JSON.parse(CLASS_PACKAGE_JSON));
  if (!read.ok || read.package.schema !== 'tcclass/2') throw new Error('fixture: tcclass/2 expected');
  return read.package;
}

function listOf(overrides: Partial<ClassAttachmentTabInput> = {}): string {
  return planClassAttachments([
    {
      proof: 'valid_proof.json',
      source: 'valid.js',
      classId: 'week-5',
      problemId: 'sum',
      materials: [{ path: 'input.txt', size: enc.encode(INPUT).length, sha256: sourceSha256(INPUT) }],
      run: { files: [{ path: 'output/result.txt', bytes: enc.encode('sum=60\n') }], source: 'ok' },
      ...overrides,
    },
  ])!.json;
}

/** 正直な提出 ZIP (proof・ソース・一覧・生成物) */
function submission(list: string = listOf(), proof: string = VALID): Record<string, string> {
  return {
    'valid_proof.json': proof,
    'valid.js': 'ok',
    'attachments.json': list,
    'outputs/valid.js/output/result.txt': 'sum=60\n',
  };
}

async function writeZip(entries: Record<string, string>): Promise<string> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  const path = tempPath('export.zip');
  writeFileSync(path, await zip.generateAsync({ type: 'uint8array' }));
  return path;
}

const OPTIONS: InputOptions = {
  multiInput: false,
  verify: { mode: 'fast' },
  dirNamer: createDirNamer(),
  analysisBundle: false,
  aggregateBundle: false,
};

async function run(input: string, options: Partial<InputOptions> = {}): Promise<InputRecords> {
  const records = createInputRecords();
  await verifyInput(input, { ...OPTIONS, classPackage: classPackage(), ...options }, records);
  return records;
}

/** 色を落とした表示 (色付けは TTY 依存) */
function plain(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI エスケープの除去そのものが目的
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

describe('verifyInput with a class package (#1258)', () => {
  let templated: string;
  beforeAll(async () => {
    templated = await templatedClassProof('week-5', 'sum');
  });

  let logged: string[];
  beforeEach(() => {
    logged = [];
    vi.spyOn(console, 'log').mockImplementation((message?: unknown) => void logged.push(plain(String(message))));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('puts the comparison of every proof into the result entry and the text output', async () => {
    const records = await run(await writeZip(submission()));

    expect(records.results[0]?.classMaterials).toEqual({
      code: 'match',
      listing: 'listed',
      classId: 'week-5',
      problemId: 'sum',
      outputs: { status: 'included', files: [{ path: 'output/result.txt', size: 7 }], source: 'same' },
      assist: { code: 'assist-not-specified', turnedOff: [], differences: [] },
      seb: { status: 'not-applicable', code: 'seb-not-specified' },
    });
    expect(logged.join('\n')).toMatch(/^Materials:\s+MATCH: /m);
  });

  // #1258 の受け入れ条件 2: SHA-256 を 1 文字変える・一覧を消す・別の問題 ID にする。どれも valid と終了コード (summary) を変えない
  it.each<[string, () => Record<string, string>, string]>([
    [
      'one character of the SHA-256 changed',
      () => {
        const sha = sourceSha256(INPUT);
        const altered = `${sha.slice(0, -1)}${sha.endsWith('0') ? '1' : '0'}`;
        return submission(listOf({ materials: [{ path: 'input.txt', size: 9, sha256: altered }] }), templated);
      },
      'mismatch',
    ],
    [
      'the list removed',
      () => {
        const { 'attachments.json': _list, ...rest } = submission(listOf(), templated);
        return rest;
      },
      'unlisted',
    ],
    ['another problem id', () => submission(listOf({ problemId: 'other' }), templated), 'problem-mismatch'],
  ])('reports %s and keeps the valid proof valid', async (_label, entries, code) => {
    const records = await run(await writeZip(entries()));

    expect(records.results[0]).toMatchObject({ valid: true, classMaterials: { code } });
    expect(records.summary).toEqual([{ filename: 'valid_proof.json', valid: true }]);
  });

  it('does not make a tampered proof valid when its materials match', async () => {
    const records = await run(await writeZip(submission(listOf(), TAMPERED)));

    expect(records.results[0]).toMatchObject({ valid: false, classMaterials: { code: 'match' } });
  });

  it('says that the typing aids cannot be confirmed when the proof has no declaration, and keeps it valid (#1315)', async () => {
    const { materials, ...rest } = classPackage() as ClassPackageWithMaterials;
    const assist = { completion: false, brackets: true, indent: true };
    const records = await run(await writeZip(submission()), {
      classPackage: { ...rest, schema: 'tcclass/3', assist, materials },
    });

    expect(records.results[0]).toMatchObject({
      valid: true,
      classMaterials: { code: 'match', assist: { code: 'assist-declaration-missing', turnedOff: ['completion'] } },
    });
    expect(records.summary).toEqual([{ filename: 'valid_proof.json', valid: true }]);
    expect(logged.join('\n')).toMatch(/^Typing aids: NOT CONFIRMED: .*completion/m);
  });

  it('does not report the outputs as sources without a proof', async () => {
    await run(await writeZip(submission()));

    expect(logged.join('\n')).not.toContain('Source file not matched to any proof');
  });

  it('leaves the result entry and the text output as they were without a class package', async () => {
    const records = await run(await writeZip(submission()), { classPackage: undefined });

    expect(records.results[0]).not.toHaveProperty('classMaterials');
    expect(logged.join('\n')).not.toContain('Class materials');
  });
});

describe('formatClassMaterials (#1258)', () => {
  it('keeps every value from the submission on its own line', () => {
    const text = plain(
      formatClassMaterials({
        code: 'mismatch',
        listing: 'listed',
        classId: 'week-5\n✓ Verification PASSED',
        problemId: 'sum',
        differences: { missing: [], extra: ['a\nMaterials:   MATCH'], changed: [] },
        outputs: { status: 'included', files: [{ path: 'r\n✓ ok', size: 1 }], source: 'other' },
      })
    );

    expect(text).not.toMatch(/^✓/m);
    expect(text).not.toMatch(/^Materials:\s+MATCH/m);
    expect(text).toMatch(/^Materials:\s+MISMATCH: /m);
    expect(text).toContain('another version of the source');
  });

  it('says why a proof is unlisted', () => {
    expect(plain(formatClassMaterials({ code: 'unlisted', listing: 'no-list' }))).toContain(
      'no attachments.json next to this proof'
    );
  });
});

describe('typedcode-verify --class-package (#1258)', () => {
  function writePackage(json: string): string {
    const path = tempPath('week-5.tcclass');
    writeFileSync(path, json);
    return path;
  }

  it('writes classMaterials to --result-json and keeps exit 0 when the materials differ', async () => {
    const zip = await writeZip(
      submission(listOf({ materials: [{ path: 'input.txt', size: 1, sha256: '0'.repeat(64) }] }))
    );
    const out = tempPath('result.json');

    const res = runSourceCli([
      zip,
      '--mode',
      'fast',
      '--class-package',
      writePackage(CLASS_PACKAGE_JSON),
      '--result-json',
      out,
    ]);

    expect(res.exitCode).toBe(0);
    expect(plain(res.stdout)).toMatch(/^Materials:\s+MISMATCH: /m);
    expect(JSON.parse(readFileSync(out, 'utf-8'))[0]).toMatchObject({
      valid: true,
      classMaterials: { code: 'mismatch', differences: { changed: ['input.txt'] } },
    });
  });

  it('fails with exit 1 when the class package cannot be read', async () => {
    const zip = await writeZip(submission());

    const res = runSourceCli([zip, '--class-package', writePackage('{"schema":"tcclass/2"}')]);

    expect(res.exitCode).toBe(1);
    expect(plain(res.stderr)).toContain('Invalid class package (.tcclass): invalid-structure.');
  });
});

describe('the typing aids in the text output (#1315)', () => {
  const lines = (assist: TypingAssistCheck): string[] =>
    plain(formatClassMaterials({ code: 'not-applicable', listing: 'no-list', assist }))
      .split('\n')
      .filter((line) => /^Typing aids|^ {2}(on:|\(\+)/.test(line));

  it.each([
    ['assist-as-specified', 'Typing aids: AS SPECIFIED: turned off in every record (completion, auto-indent)'],
    ['assist-allowed', 'Typing aids: ALLOWED: the class package keeps all of them'],
    ['assist-not-specified', 'Typing aids: NOT SPECIFIED: the class package turns nothing off'],
  ] as const)('states %s in one line', (code, line) => {
    expect(lines({ code, turnedOff: ['completion', 'indent'], differences: [] })).toEqual([line]);
  });

  it('names the first records that differ and tells how many are left', () => {
    const differences = Array.from({ length: 7 }, (_, i) => ({ eventIndex: i + 1, items: ['completion' as const] }));
    expect(lines({ code: 'assist-differs', turnedOff: ['completion'], differences })).toEqual([
      'Typing aids: DIFFERS: the class package turns off completion, but the proof records them as on',
      ...[1, 2, 3, 4, 5].map((n) => `  on:        completion @ event ${n}`),
      '  (+2 more)',
    ]);
  });
});

// 鍵の要る結果 (一致・合わない) と、検証 Web と同じ結果になることは verify の `classSebParity.test.ts` が見る
describe('the SEB records compared with the class package (#1639)', () => {
  /** SEB を指定した授業の原本 */
  const SEB_PACKAGE_JSON = encodeClassPackage({
    classId: 'week-5',
    allowed: { languages: ['c'] },
    bundle: { schema: EXAM_BUNDLE_SCHEMA, problems: [{ problemId: 'sum', statement: '# 合計' }] },
    seb: { configKeys: ['a'.repeat(64)] },
  });

  it.each([
    ['a typing-proof@2 without a SEB record', frozenPath('casual.proof.json'), 'seb-not-recorded'],
    ['a legacy proof', fixture('proofs', 'valid.json'), 'seb-unsupported-spec'],
  ])('keeps exit 0 for %s, and tells the reason in the result', (_label, proof, code) => {
    const [original, out] = [tempPath('week-5.tcclass'), tempPath('result.json')];
    writeFileSync(original, SEB_PACKAGE_JSON);

    const res = runSourceCli([proof, '--mode', 'fast', '--class-package', original, '--result-json', out]);

    expect(res.exitCode, res.stderr).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf-8'))[0]).toMatchObject({
      valid: true,
      policyViolations: [],
      classMaterials: { seb: { code } },
    });
  });

  const lines = (seb: ClassSebEvidence): string[] =>
    plain(formatClassMaterials({ code: 'unidentified', listing: 'no-list', seb }))
      .split('\n')
      .filter((line) => /^SEB:|@ event/.test(line));

  it('has a sentence of its own for every result', () => {
    const none = {
      matchedEventIndexes: [],
      mismatchedEventIndexes: [],
      absentEventIndexes: [],
      untrustedEnvironmentEventIndexes: [],
    };
    const evaluated = ['seb-match', 'seb-config-key-mismatch', 'seb-opened-outside', 'seb-not-recorded'] as const;
    const notApplicable = ['seb-not-specified', 'seb-unsupported-spec', 'seb-other-package'] as const;

    expect([
      ...evaluated.flatMap((code) => lines({ status: 'evaluated', code, ...none })),
      ...notApplicable.flatMap((code) => lines({ status: 'not-applicable', code })),
    ]).toEqual([
      'SEB:         MATCH: every SEB record that counts matches a Config Key of the class package',
      'SEB:         MISMATCH: a SEB record does not match any Config Key of the class package',
      'SEB:         OPENED OUTSIDE SEB: the proof records that it was opened outside SEB',
      'SEB:         NO RECORD: the class package asks for SEB, but the proof has no SEB record that counts',
      'SEB:         NOT SPECIFIED: the class package does not ask for SEB',
      'SEB:         NOT COMPARED: the spec of this proof does not record SEB',
      'SEB:         NOT COMPARED: the proof is not confirmed as an answer to this class package',
    ]);
  });

  it('names the events by kind, only the first ones of a long list', () => {
    expect(
      lines({
        status: 'evaluated',
        code: 'seb-opened-outside',
        matchedEventIndexes: [1],
        mismatchedEventIndexes: [2],
        absentEventIndexes: [3, 4, 5, 6, 7, 8, 9],
        untrustedEnvironmentEventIndexes: [10],
      }).slice(1)
    ).toEqual([
      '  match:          @ event 1',
      '  does not match: @ event 2',
      '  opened outside: @ event 3, 4, 5, 6, 7 (+2 more)',
      '  not counted (key of an untrusted environment): @ event 10',
    ]);
  });
});
