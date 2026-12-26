/**
 * 授業・課題の提出 ZIP の教材の一覧と生成物 (`exam/classAttachments.ts`。ADR-0715 / #1258、system-spec §5.2.2)。
 *
 * 書き手 (`planClassAttachments`) の上限と並び、読み手 (`parseClassAttachments`) の拒否、照合 (`checkClassAttachments`) の
 * コードの順 (`unidentified` → `problem-mismatch` → `not-applicable` → `unlisted` → `mismatch` → `match`) と、生成物の
 * 「提出したソースとは別の版」の印を固定する。提出物から一覧を読む `readClassAttachmentFiles` もここで見る。
 */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import {
  CLASS_ATTACHMENTS_SCHEMA,
  EXAM_BUNDLE_SCHEMA,
  MAX_CLASS_OUTPUTS_TOTAL_BYTES,
  ZipExtractionBudget,
  checkClassAttachments,
  classTemplateName,
  encodeClassPackage,
  fileSubmissionEntries,
  parseClassAttachments,
  planClassAttachments,
  readClassAttachmentFiles,
  readClassPackage,
  sourceSha256,
  type ClassAttachmentTabInput,
  type ClassAttachments,
} from '../index.js';
import type { AnyClassPackage, ClassPackage, ClassPackageWithMaterials } from '../types/exam.js';

const enc = new TextEncoder();
const hex = (text: string): string => bytesToHex(sha256(enc.encode(text)));

const INPUT = '10\n20\n30\n';

/** 2 問の授業。`sum` だけが教材 `input.txt` を持つ */
function originalPackage(): ClassPackageWithMaterials {
  const read = readClassPackage(
    JSON.parse(
      encodeClassPackage({
        classId: 'week-5',
        allowed: { languages: ['c'] },
        bundle: {
          schema: EXAM_BUNDLE_SCHEMA,
          problems: [
            { problemId: 'sum', statement: '# 合計' },
            { problemId: 'hello', statement: '# 挨拶' },
          ],
        },
        materials: [{ problemId: 'sum', path: 'input.txt', bytes: enc.encode(INPUT) }],
      })
    )
  );
  if (!read.ok || read.package.schema !== 'tcclass/2') throw new Error('fixture: tcclass/2 expected');
  return read.package;
}

/** 授業の問題のタブの proof (雛形の記録は `templateName` があるときだけ) */
function proofOf(content: string, templateName?: string): unknown {
  return {
    content,
    proof: {
      events: templateName ? [{ type: 'templateInjection', data: { templateName } }] : [{ type: 'contentChange' }],
    },
  };
}

function tabInput(overrides: Partial<ClassAttachmentTabInput> = {}): ClassAttachmentTabInput {
  return {
    proof: 'sum_proof.json',
    source: 'sum.c',
    classId: 'week-5',
    problemId: 'sum',
    materials: [{ path: 'input.txt', size: enc.encode(INPUT).length, sha256: hex(INPUT) }],
    run: { files: [{ path: 'output/result.txt', bytes: enc.encode('sum=60\n') }], source: 'int main;' },
    ...overrides,
  };
}

/** `planClassAttachments` が書く一覧 (照合の入力にする) */
function manifestOf(...tabs: ClassAttachmentTabInput[]): ClassAttachments {
  const plan = planClassAttachments(tabs);
  if (!plan) throw new Error('fixture: a manifest expected');
  return JSON.parse(plan.json) as ClassAttachments;
}

const bytesOfSize = (size: number): Uint8Array => new Uint8Array(size);

describe('planClassAttachments', () => {
  it('returns null when no tab belongs to a problem with materials, so nothing is added to the zip', () => {
    expect(
      planClassAttachments([tabInput({ materials: [] }), tabInput({ proof: 'b_proof.json', materials: [] })])
    ).toBe(null);
  });

  it('lists only the tabs whose problem has materials', () => {
    const plan = planClassAttachments([
      tabInput({ proof: 'hello_proof.json', source: 'hello.c', problemId: 'hello', materials: [] }),
      tabInput(),
    ]);

    expect(plan?.manifest.tabs.map((tab) => tab.proof)).toEqual(['sum_proof.json']);
  });

  it('puts the outputs under outputs/<source>/ with their paths in the working directory, and lists them as included', () => {
    const plan = planClassAttachments([
      tabInput({
        run: {
          files: [
            { path: 'result.txt', bytes: enc.encode('another\n') },
            { path: 'output/result.txt', bytes: enc.encode('sum=60\n') },
            { path: 'output/sub/log.txt', bytes: enc.encode('ok') },
          ],
          source: 'int main;',
        },
      }),
    ]);

    expect(plan?.files.map((file) => file.path)).toEqual([
      'outputs/sum.c/result.txt',
      'outputs/sum.c/output/result.txt',
      'outputs/sum.c/output/sub/log.txt',
    ]);
    expect(plan?.manifest.tabs[0]?.outputs).toEqual({
      status: 'included',
      sourceSha256: sourceSha256('int main;'),
      files: [
        { path: 'result.txt', size: 8 },
        { path: 'output/result.txt', size: 7 },
        { path: 'output/sub/log.txt', size: 2 },
      ],
    });
  });

  it('marks a tab that has not run, or whose run wrote nothing, as none', () => {
    const plan = planClassAttachments([
      tabInput({ run: null }),
      tabInput({ proof: 'b_proof.json', source: 'b.c', run: { files: [], source: 'x' } }),
    ]);

    expect(plan?.manifest.tabs.map((tab) => tab.outputs)).toEqual([{ status: 'none' }, { status: 'none' }]);
    expect(plan?.files).toEqual([]);
  });

  it('includes outputs that add up to exactly the limit', () => {
    const plan = planClassAttachments([
      tabInput({
        run: { files: [{ path: 'output/a.bin', bytes: bytesOfSize(MAX_CLASS_OUTPUTS_TOTAL_BYTES) }], source: '' },
      }),
    ]);

    expect(plan?.omitted).toEqual([]);
    expect(plan?.manifest.tabs[0]?.outputs.status).toBe('included');
  });

  it('omits every output of a tab that would go over the limit, lists it, and still includes a later tab that fits', () => {
    const half = MAX_CLASS_OUTPUTS_TOTAL_BYTES / 2;
    const run = (sizes: number[]) => ({
      files: sizes.map((size, i) => ({ path: `output/f${i}.bin`, bytes: bytesOfSize(size) })),
      source: '',
    });
    const plan = planClassAttachments([
      tabInput({ proof: 'a_proof.json', source: 'a.c', run: run([half]) }),
      tabInput({ proof: 'b_proof.json', source: 'b.c', run: run([half, 1]) }),
      tabInput({ proof: 'c_proof.json', source: 'c.c', run: run([half]) }),
    ]);

    expect(plan?.omitted).toEqual(['b.c']);
    expect(plan?.manifest.tabs.map((tab) => tab.outputs.status)).toEqual(['included', 'omitted', 'included']);
    expect(plan?.manifest.tabs[1]?.outputs).toMatchObject({
      files: [{ path: 'output/f0.bin' }, { path: 'output/f1.bin' }],
    });
    expect(plan?.files.map((file) => file.path)).toEqual(['outputs/a.c/output/f0.bin', 'outputs/c.c/output/f0.bin']);
  });

  it('writes json that the reader reads back to the same manifest', () => {
    const plan = planClassAttachments([tabInput(), tabInput({ proof: 'b_proof.json', run: null })]);

    expect(parseClassAttachments(JSON.parse(plan!.json))).toEqual(plan!.manifest);
  });
});

describe('parseClassAttachments', () => {
  const valid = (): Record<string, unknown> => JSON.parse(planClassAttachments([tabInput()])!.json);
  const firstTab = (manifest: Record<string, unknown>): Record<string, unknown> =>
    (manifest.tabs as Record<string, unknown>[])[0]!;

  it('drops keys it does not know', () => {
    const manifest = { ...valid(), extra: 1 };
    firstTab(manifest).note = 'x';

    expect(parseClassAttachments(manifest)).toEqual(planClassAttachments([tabInput()])!.manifest);
  });

  const materialOf = (manifest: Record<string, unknown>): Record<string, unknown> =>
    (firstTab(manifest).materials as Record<string, unknown>[])[0]!;

  it.each<[string, (manifest: Record<string, unknown>) => void]>([
    [
      'another schema',
      (m) => {
        m.schema = 'tcclass-attachments/3';
      },
    ],
    [
      'tabs that are not an array',
      (m) => {
        m.tabs = {};
      },
    ],
    [
      'an empty proof name',
      (m) => {
        firstTab(m).proof = '';
      },
    ],
    [
      'a material with a SHA-256 that is not 64 lowercase hex digits',
      (m) => {
        materialOf(m).sha256 = 'A'.repeat(64);
      },
    ],
    [
      'a material with a negative size',
      (m) => {
        materialOf(m).size = -1;
      },
    ],
    ['the same material twice in one tab', (m) => void (firstTab(m).materials as unknown[]).push(materialOf(m))],
    [
      'outputs with an unknown status',
      (m) => {
        firstTab(m).outputs = { status: 'partial' };
      },
    ],
    [
      'included outputs without the source SHA-256',
      (m) => void delete (firstTab(m).outputs as Record<string, unknown>).sourceSha256,
    ],
    ['two tabs for the same proof', (m) => void (m.tabs as unknown[]).push(firstTab(m))],
  ])('rejects the whole list for %s', (_name, mutate) => {
    const manifest = valid();
    mutate(manifest);

    expect(parseClassAttachments(manifest)).toBeNull();
  });
});

describe('checkClassAttachments', () => {
  const SUM_TEMPLATE = classTemplateName('week-5', 'sum');

  function check(
    manifest: unknown,
    proof: unknown = proofOf('int main;', SUM_TEMPLATE),
    classPackage: AnyClassPackage = originalPackage()
  ) {
    const attachments = manifest === undefined ? [] : [{ path: 'attachments.json', manifest }];
    return checkClassAttachments({ proofs: [{ path: 'sum_proof.json', proof }], attachments, classPackage })[0]!;
  }

  it('matches when the listed materials equal the original', () => {
    expect(check(manifestOf(tabInput()))).toMatchObject({
      code: 'match',
      listing: 'listed',
      classId: 'week-5',
      problemId: 'sum',
    });
  });

  it('reports a mismatch with the changed name when one character of a listed SHA-256 differs', () => {
    const sha = hex(INPUT);
    const altered = `${sha.slice(0, -1)}${sha.endsWith('0') ? '1' : '0'}`;
    const manifest = manifestOf(tabInput({ materials: [{ path: 'input.txt', size: 9, sha256: altered }] }));

    expect(check(manifest)).toMatchObject({
      code: 'mismatch',
      differences: { missing: [], extra: [], changed: ['input.txt'] },
    });
  });

  it('reports a mismatch with the changed name when the listed size differs', () => {
    const manifest = manifestOf(tabInput({ materials: [{ path: 'input.txt', size: 10, sha256: hex(INPUT) }] }));

    expect(check(manifest).differences).toEqual({ missing: [], extra: [], changed: ['input.txt'] });
  });

  it('reports the missing and the extra names when the listed name differs', () => {
    const manifest = manifestOf(tabInput({ materials: [{ path: 'data.txt', size: 9, sha256: hex(INPUT) }] }));

    expect(check(manifest)).toMatchObject({
      code: 'mismatch',
      differences: { missing: ['input.txt'], extra: ['data.txt'], changed: [] },
    });
  });

  it('reports unlisted when there is no list next to the proof', () => {
    expect(check(undefined)).toMatchObject({ code: 'unlisted', listing: 'no-list', problemId: 'sum' });
  });

  it('reports unlisted when the list cannot be read', () => {
    expect(check(null)).toMatchObject({ code: 'unlisted', listing: 'invalid-list' });
  });

  it('reports unlisted when the list does not name the proof', () => {
    expect(check(manifestOf(tabInput({ proof: 'other_proof.json' })))).toMatchObject({
      code: 'unlisted',
      listing: 'not-listed',
    });
  });

  it('reports a problem mismatch when the listed problem differs from the template record', () => {
    const manifest = manifestOf(tabInput({ problemId: 'hello' }));

    expect(check(manifest)).toMatchObject({ code: 'problem-mismatch', problemId: 'hello' });
  });

  it('reports a problem mismatch when the listed class is not the class of the original', () => {
    const manifest = manifestOf(tabInput({ classId: 'week-6' }));

    expect(check(manifest, proofOf('x'))).toMatchObject({ code: 'problem-mismatch', classId: 'week-6' });
  });

  it('reports a problem mismatch when the listed problem is not in the original', () => {
    const manifest = manifestOf(tabInput({ problemId: 'gone' }));

    expect(check(manifest, proofOf('x'))).toMatchObject({ code: 'problem-mismatch', problemId: 'gone' });
  });

  it('reports a problem mismatch when an unlisted proof names a problem the original does not have', () => {
    expect(check(undefined, proofOf('x', classTemplateName('week-5', 'gone')))).toMatchObject({
      code: 'problem-mismatch',
    });
  });

  it('compares the materials of a package that also sets the typing aids (tcclass/3)', () => {
    const { materials, ...rest } = originalPackage();
    const pkg: AnyClassPackage = {
      ...rest,
      schema: 'tcclass/3',
      assist: { completion: false, brackets: true, indent: true },
      materials,
    };
    expect([check(manifestOf(tabInput()), undefined, pkg).code, check(undefined, undefined, pkg).code]).toEqual([
      'match',
      'unlisted',
    ]);
  });

  it('checks the declared typing aids against the setting of the original (#1315)', () => {
    const { materials: _materials, ...rest } = originalPackage();
    const pkg: AnyClassPackage = {
      ...rest,
      schema: 'tcclass/3',
      assist: { completion: true, brackets: true, indent: false },
    };
    const proofWith = (autoIndent: string) => ({
      content: '',
      proof: {
        events: [
          { type: 'templateInjection', data: { templateName: SUM_TEMPLATE } },
          { type: 'environmentProbe', data: { editorAssist: { autoIndent } } },
        ],
      },
    });
    expect([
      check(undefined, proofWith('none'), pkg).assist,
      check(undefined, proofWith('full'), pkg).assist,
      check(undefined, proofWith('full')).assist?.code,
    ]).toEqual([
      { code: 'assist-as-specified', turnedOff: ['indent'], differences: [] },
      { code: 'assist-differs', turnedOff: ['indent'], differences: [{ eventIndex: 1, items: ['indent'] }] },
      'assist-not-specified',
    ]);
  });

  it('checks the typing aids of an answer whose problem is unknown, but not of an answer to another package', () => {
    expect([
      check(manifestOf(tabInput({ classId: 'week-6' })), proofOf('x')),
      check(undefined, proofOf('x', classTemplateName('week-6', 'sum'))),
      check(undefined, proofOf('x')),
    ]).toEqual([
      expect.not.objectContaining({ assist: expect.anything() }),
      expect.not.objectContaining({ assist: expect.anything() }),
      expect.objectContaining({
        code: 'unidentified',
        assist: expect.objectContaining({ code: 'assist-not-specified' }),
      }),
    ]);
  });

  it('reports unidentified when neither the list nor the template record names a problem', () => {
    expect(check(undefined, proofOf('x'))).toMatchObject({ code: 'unidentified', listing: 'no-list' });
  });

  it('identifies the problem from the list alone when the problem has no starter', () => {
    expect(check(manifestOf(tabInput()), proofOf('x'))).toMatchObject({ code: 'match', problemId: 'sum' });
  });

  it('reports not applicable for a problem without materials that the list does not name', () => {
    expect(check(undefined, proofOf('x', classTemplateName('week-5', 'hello')))).toMatchObject({
      code: 'not-applicable',
      problemId: 'hello',
    });
  });

  it('reports not applicable for every identified proof against a class package without materials', () => {
    const { materials: _materials, ...rest } = originalPackage();
    const plain: ClassPackage = { ...rest, schema: 'tcclass/1' };

    expect(check(undefined, undefined, plain)).toMatchObject({ code: 'not-applicable', problemId: 'sum' });
  });

  it('reports a mismatch with the extra names when the list gives materials to a problem without materials', () => {
    const manifest = manifestOf(tabInput({ proof: 'sum_proof.json', problemId: 'hello' }));

    expect(check(manifest, proofOf('x', classTemplateName('week-5', 'hello')))).toMatchObject({
      code: 'mismatch',
      differences: { missing: [], extra: ['input.txt'], changed: [] },
    });
  });

  it('marks outputs made from another version of the source than the submitted one', () => {
    const manifest = manifestOf(
      tabInput({ run: { files: [{ path: 'output/r', bytes: enc.encode('1') }], source: 'v1' } })
    );

    expect(check(manifest, proofOf('v2', SUM_TEMPLATE)).outputs).toEqual({
      status: 'included',
      files: [{ path: 'output/r', size: 1 }],
      source: 'other',
    });
  });

  it('reads a list of the previous version, whose output paths start inside output/ (#1306)', () => {
    const manifest = manifestOf(
      tabInput({ run: { files: [{ path: 'sub/r', bytes: enc.encode('1') }], source: 'v1' } })
    ) as ClassAttachments;
    const previous = { ...manifest, schema: 'tcclass-attachments/1' };

    expect(parseClassAttachments(previous)).toEqual(previous);
    expect(check(previous, proofOf('v1', SUM_TEMPLATE))).toMatchObject({
      code: 'match',
      outputs: { status: 'included', files: [{ path: 'output/sub/r', size: 1 }], source: 'same' },
    });
  });

  it('marks outputs made from the submitted source as the same', () => {
    const manifest = manifestOf(
      tabInput({ run: { files: [{ path: 'output/r', bytes: enc.encode('1') }], source: 'v1' } })
    );

    expect(check(manifest, proofOf('v1', SUM_TEMPLATE)).outputs?.source).toBe('same');
  });

  it('does not compare the source when the tab has no outputs or the proof has no content', () => {
    expect(check(manifestOf(tabInput({ run: null }))).outputs).toEqual({
      status: 'none',
      files: [],
      source: 'not-checked',
    });
    expect(check(manifestOf(tabInput()), { proof: { events: [] } }).outputs?.source).toBe('not-checked');
  });

  it('keeps the code independent of the outputs', () => {
    const manifest = manifestOf(
      tabInput({ run: { files: [{ path: 'output/r', bytes: enc.encode('1') }], source: 'v1' } })
    );

    expect(check(manifest, proofOf('v2', SUM_TEMPLATE)).code).toBe('match');
  });

  it('reads the list in the folder of each proof and answers in the order of the proofs', () => {
    const results = checkClassAttachments({
      proofs: [
        { path: 'b/sum_proof.json', proof: proofOf('x', SUM_TEMPLATE) },
        { path: 'a/sum_proof.json', proof: proofOf('x', SUM_TEMPLATE) },
        { proof: proofOf('x', SUM_TEMPLATE) },
      ],
      attachments: [
        { path: 'a/attachments.json', manifest: manifestOf(tabInput()) },
        { path: 'attachments.json', manifest: manifestOf(tabInput()) },
      ],
      classPackage: originalPackage(),
    });

    expect(results.map(({ proofPath, code, listing }) => ({ proofPath, code, listing }))).toEqual([
      { proofPath: 'b/sum_proof.json', code: 'unlisted', listing: 'no-list' },
      { proofPath: 'a/sum_proof.json', code: 'match', listing: 'listed' },
      { proofPath: undefined, code: 'unlisted', listing: 'not-listed' },
    ]);
  });
});

describe('readClassAttachmentFiles', () => {
  it('reads every attachments.json outside the attachment folders, in path order, and keeps unreadable ones as null', async () => {
    const files = new Map(
      Object.entries({
        'b/attachments.json': '{"schema":"x"}',
        'attachments.json': '{',
        'outputs/sum.c/attachments.json': '{}',
        'screenshots/attachments.json': '{}',
        'notes/my-attachments.json': '{}',
      }).map(([path, text]) => [path, enc.encode(text)])
    );

    expect(await readClassAttachmentFiles(fileSubmissionEntries(files, new ZipExtractionBudget()))).toEqual([
      { path: 'attachments.json', manifest: null },
      { path: 'b/attachments.json', manifest: { schema: 'x' } },
    ]);
  });

  it('writes the schema the reader expects', () => {
    expect(planClassAttachments([tabInput()])?.manifest.schema).toBe(CLASS_ATTACHMENTS_SCHEMA);
  });
});
