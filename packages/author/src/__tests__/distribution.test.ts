/**
 * 試験定義からの書き出し (#797) を、教材フォルダ (fake) → `AuthorWorkspace.buildExamBundle` → `createDistribution`
 * (生成器) まで通して確かめる。配布物そのもの (`.tcclass` はそのままの文字列、`.tcexam` は shared の関数で復号した
 * 平文) に、解答例・ヒント・非公開ケースの内容が入らないこと、書き出しの前後で教材フォルダが変わらないことを固定する。
 */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CLASS_POLICY_PRESETS,
  DEFAULT_EXAM_KDF_PARAMS,
  NO_PROCTOR_CODE_KDF_PARAMS,
  NO_PROCTOR_CODE_START_TOKEN,
  decodeExamPlaintext,
  decryptExamPackage,
  decryptExamPackageV2,
  examPackageCoreOfV2,
  isExamWithoutProctorCode,
  parseClassPackage,
  parseExamPackageV2,
  readClassPackage,
  verifyExamPackageFileV2WithRegistry,
  typingProofV2,
  type ClassPolicyPreset,
  type ExamPackageManifest,
} from '@typedcode/shared';
import type { ExamPackageFormat } from '../config/packageSpec.js';
import {
  createDistribution,
  exportConditions,
  type Distribution,
  type ExamConditions,
  type ExamSecrets,
} from '../distribution.js';
import { AuthorWorkspace } from '../workspace/authorWorkspace.js';
import type { ExamDefinition } from '../workspace/definitions.js';
import { applyExamFormOp } from '../workspace/examForm.js';
import { MaterialFolder } from '../workspace/materialFolder.js';
import { FakeFileSystem } from '../workspace/__tests__/fakeDirectoryHandle.js';

// .tcexam の封印と復号は Argon2id を本番パラメータで回すので 1 件あたり数秒かかる (examPackageAuthoring.test.ts と同じ)
vi.setConfig({ testTimeout: 60_000 });

const SECRETS = ['HINT-SECRET', 'SOLUTION-SECRET', 'HIDDEN-STDIN', 'HIDDEN-STDOUT'];

/** 3 問 (最大値・合計・探索) の教材。最大値はヒント・解答例・公開と非公開のケースを持つ */
function material(): Record<string, string> {
  return {
    '最大値.problem.yaml': [
      'format: tc-problem/1',
      'id: 最大値',
      'statement: 最大値.md',
      'starter: 最大値.c',
      'hints: [最大値-ヒント.md]',
      'solutions: [最大値-解答.c]',
      'cases: 最大値.cases.yaml',
      '',
    ].join('\n'),
    '最大値.md': '# 最大値\n',
    '最大値.c': 'int main(void) { return 0; }\n',
    '最大値-ヒント.md': 'HINT-SECRET',
    '最大値-解答.c': 'SOLUTION-SECRET',
    '最大値.cases.yaml': [
      'format: tc-cases/1',
      'cases:',
      '  - name: 公開',
      '    stdin: "3\\n1 8 4\\n"',
      '    stdout: "8\\n"',
      '    public: true',
      '  - name: 非公開',
      '    stdin: "HIDDEN-STDIN"',
      '    stdout: "HIDDEN-STDOUT"',
      '',
    ].join('\n'),
    '合計.problem.yaml': 'format: tc-problem/1\nid: 合計\nstatement: 合計.md\nsolutions: [合計-解答.c]\n',
    '合計.md': '# 合計\n',
    '合計-解答.c': 'SOLUTION-SECRET',
    '探索.problem.yaml': 'format: tc-problem/1\nid: 探索\nstatement: 探索.md\n',
    '探索.md': '# 探索\n',
  };
}

const EMPTY_EXAM = (examId: string, kind: 'exam' | 'class') =>
  `format: tc-exam/1\nexamId: ${examId}\nkind: ${kind}\nlanguages: [c]\nproblems: []\n`;

async function setup(files: Record<string, string | Uint8Array>) {
  const fs = new FakeFileSystem('教材', files);
  const workspace = new AuthorWorkspace(new MaterialFolder(fs.root()));
  await workspace.refresh();
  return { fs, workspace };
}

/** 試験定義を文書として開き、フォームの操作を当てて保存する (画面と同じ経路) */
async function editExam(workspace: AuthorWorkspace, path: string, ops: Parameters<typeof applyExamFormOp>[2][]) {
  const opened = await workspace.open(path);
  if (!opened.ok) throw new Error('open failed');
  let text = opened.document.text;
  for (const op of ops) {
    const result = applyExamFormOp(path, text, op);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    text = result.text;
  }
  workspace.setText(path, text);
  expect((await workspace.save(path)).status).toBe('saved');
}

async function exportExam(
  workspace: AuthorWorkspace,
  path: string,
  secrets?: ExamSecrets,
  classPolicy: ClassPolicyPreset | null = 'classroom',
  format?: ExamPackageFormat
) {
  const bundle = await workspace.buildExamBundle(path);
  if (bundle.status !== 'ok') throw new Error(`cannot export: ${JSON.stringify(bundle)}`);
  // 画面 (AuthorPage の書き出し) と同じく、教材も渡す
  return createDistribution(bundle.exam, bundle.problems, {
    secrets,
    materials: bundle.materials,
    ...(classPolicy ? { classPolicy } : {}),
    now: new Date('2026-06-10T01:00:00.000Z'),
    ...(format ? { format } : {}),
  });
}

/** 試験 `e.exam.yaml` を、入力の条件を付けて書き出す (#1321) */
async function exportWithConditions(
  workspace: AuthorWorkspace,
  format: ExamPackageFormat,
  conditions: ExamConditions
): Promise<Distribution> {
  const bundle = await workspace.buildExamBundle('e.exam.yaml');
  if (bundle.status !== 'ok') throw new Error(`cannot export: ${JSON.stringify(bundle)}`);
  const now = new Date('2026-06-10T01:00:00.000Z');
  return createDistribution(bundle.exam, bundle.problems, { secrets, now, format, conditions });
}

let secrets: ExamSecrets;
let publicKey: CryptoKey;

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  publicKey = pair.publicKey;
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  secrets = { keyId: 'exam-test-797', jwk: JSON.stringify(jwk), embedPublicKey: false, proctorToken: 'ABCD1234' };
});

describe('exporting an exam definition', () => {
  it('exports only the two adopted problems of three, in the reordered order, and keeps the third in the folder', async () => {
    const { fs, workspace } = await setup({ ...material(), '中間.exam.yaml': EMPTY_EXAM('midterm', 'class') });
    await editExam(workspace, '中間.exam.yaml', [
      { kind: 'adopt', problemPath: '最大値.problem.yaml' },
      { kind: 'adopt', problemPath: '探索.problem.yaml' },
      { kind: 'move', from: 1, to: 0 },
    ]);
    const preview = await workspace.previewExam('中間.exam.yaml');
    const distribution = await exportExam(workspace, '中間.exam.yaml');
    const pkg = JSON.parse(distribution.content) as { bundle: { problems: { problemId: string }[] } };
    expect([
      preview.ok && preview.problems.map((p) => p.problemId),
      pkg.bundle.problems.map((p) => p.problemId),
      fs.readFile('合計.problem.yaml') !== undefined,
    ]).toEqual([['探索', '最大値'], ['探索', '最大値'], true]);
  });

  it('exports from two exam definitions that adopt the same problem', async () => {
    const { workspace } = await setup({
      ...material(),
      '中間.exam.yaml': EMPTY_EXAM('midterm', 'class'),
      '期末.exam.yaml': EMPTY_EXAM('final', 'class'),
    });
    await editExam(workspace, '中間.exam.yaml', [{ kind: 'adopt', problemPath: '合計.problem.yaml' }]);
    await editExam(workspace, '期末.exam.yaml', [
      { kind: 'adopt', problemPath: '探索.problem.yaml' },
      { kind: 'adopt', problemPath: '合計.problem.yaml' },
    ]);
    const midterm = await exportExam(workspace, '中間.exam.yaml');
    const final = await exportExam(workspace, '期末.exam.yaml');
    const ids = (content: string) =>
      (JSON.parse(content) as { bundle: { problems: { problemId: string }[] } }).bundle.problems.map(
        (p) => p.problemId
      );
    expect([midterm.filename, ids(midterm.content), final.filename, ids(final.content)]).toEqual([
      'midterm.tcclass',
      ['合計'],
      'final.tcclass',
      ['探索', '合計'],
    ]);
  });

  it('keeps hints, solutions and hidden cases out of an exported .tcclass', async () => {
    const exam =
      'format: tc-exam/1\nexamId: c\nkind: class\nlanguages: [c]\nproblems: [最大値.problem.yaml, 合計.problem.yaml]\n';
    const { workspace } = await setup({ ...material(), 'c.exam.yaml': exam });
    const distribution = await exportExam(workspace, 'c.exam.yaml');
    expect([
      distribution.content.includes('"stdin": "3\\n1 8 4\\n"'),
      SECRETS.filter((s) => distribution.content.includes(s)),
    ]).toEqual([true, []]);
  });

  it('keeps hints, solutions and hidden cases out of the decrypted plaintext of an exported .tcexam', async () => {
    const exam =
      'format: tc-exam/1\nexamId: e\nkind: exam\nlanguages: [c]\nproblems: [最大値.problem.yaml, 合計.problem.yaml]\n';
    const { workspace } = await setup({ ...material(), 'e.exam.yaml': exam });
    const distribution = await exportExam(workspace, 'e.exam.yaml', secrets);
    if (distribution.kind !== 'exam') throw new Error('expected an exam package');
    const manifest = distribution.created.manifest;
    if (!('formatVersion' in manifest)) throw new Error('expected a legacy .tcexam');
    const decrypted = await decryptExamPackage(manifest, secrets.proctorToken);
    if (!decrypted.ok) throw new Error('cannot decrypt');
    const decoded = decodeExamPlaintext(decrypted.plaintext);
    expect([
      decoded.kind === 'bundle' && decoded.bundle.problems.map((p) => p.problemId),
      decrypted.plaintext.includes('3\\n1 8 4\\n'),
      SECRETS.filter((s) => decrypted.plaintext.includes(s) || distribution.content.includes(s)),
    ]).toEqual([['最大値', '合計'], true, []]);
  });

  it('leaves the material folder unchanged by exporting', async () => {
    const exam = 'format: tc-exam/1\nexamId: e\nkind: exam\nlanguages: [c]\nproblems: [最大値.problem.yaml]\n';
    const { fs, workspace } = await setup({ ...material(), 'e.exam.yaml': exam });
    const before = fs.snapshot();
    await exportExam(workspace, 'e.exam.yaml', secrets);
    expect(fs.snapshot()).toEqual(before);
  });

  // #645: 「教室で実施」「持ち帰り」は、選んだプリセットの方針 (shared の CLASS_POLICY_PRESETS) を書く。
  // プリセットが /class・/assignment の能力と一致することは editor の core/__tests__/mode.classPolicy.test.ts が見る
  it.each(['classroom', 'take-home'] as const)('writes the %s preset policy into the class package', async (preset) => {
    const exam = 'format: tc-exam/1\nexamId: c\nkind: class\nlanguages: [c]\nproblems: [合計.problem.yaml]\n';
    const { workspace } = await setup({ ...material(), 'c.exam.yaml': exam });
    const distribution = await exportExam(workspace, 'c.exam.yaml', undefined, preset);
    const pkg = parseClassPackage(JSON.parse(distribution.content));
    expect(pkg?.policy).toEqual(CLASS_POLICY_PRESETS[preset]);
  });

  it('writes the chosen typing aids into a class package as tcclass/3 (#1315)', async () => {
    const exam = 'format: tc-exam/1\nexamId: c\nkind: class\nlanguages: [c]\nproblems: [合計.problem.yaml]\n';
    const { workspace } = await setup({ ...material(), 'c.exam.yaml': exam });
    const bundle = await workspace.buildExamBundle('c.exam.yaml');
    if (bundle.status !== 'ok') throw new Error('cannot export');
    const classAssist = { completion: false, brackets: true, indent: true };
    const now = new Date('2026-06-10T01:00:00.000Z');
    const distribution = await createDistribution(bundle.exam, bundle.problems, {
      classPolicy: 'take-home',
      classAssist,
      now,
    });
    expect(readClassPackage(JSON.parse(distribution.content))).toMatchObject({
      ok: true,
      package: { schema: 'tcclass/3', assist: classAssist, policy: CLASS_POLICY_PRESETS['take-home'] },
    });
  });

  it('writes the Config Key into a class package as tcclass/4, and does not drop a missing one (#1051)', async () => {
    const definition = 'format: tc-exam/1\nexamId: c\nkind: class\nlanguages: [c]\nproblems: [合計.problem.yaml]\n';
    const { workspace } = await setup({ ...material(), 'c.exam.yaml': definition });
    const bundle = await workspace.buildExamBundle('c.exam.yaml');
    if (bundle.status !== 'ok') throw new Error('cannot export');
    const exam = { ...bundle.exam, seb: 'quiz.seb' };
    const options = { classPolicy: 'classroom', now: new Date('2026-06-10T01:00:00.000Z') } as const;
    const sebConfigKey = 'c'.repeat(64);
    const distribution = await createDistribution(exam, bundle.problems, { ...options, sebConfigKey });
    expect(readClassPackage(JSON.parse(distribution.content))).toMatchObject({
      ok: true,
      package: { schema: 'tcclass/4', seb: { configKeys: [sebConfigKey] } },
    });
    await expect(createDistribution(exam, bundle.problems, options)).rejects.toThrow();
  });

  it('refuses to create a class package without a chosen policy', async () => {
    const exam = 'format: tc-exam/1\nexamId: c\nkind: class\nlanguages: [c]\nproblems: [合計.problem.yaml]\n';
    const { workspace } = await setup({ ...material(), 'c.exam.yaml': exam });
    await expect(exportExam(workspace, 'c.exam.yaml', undefined, null)).rejects.toThrow();
  });

  it('refuses to create an exam package without a signing key', async () => {
    const exam = 'format: tc-exam/1\nexamId: e\nkind: exam\nlanguages: [c]\nproblems: [合計.problem.yaml]\n';
    const { workspace } = await setup({ ...material(), 'e.exam.yaml': exam });
    await expect(exportExam(workspace, 'e.exam.yaml')).rejects.toThrow();
  });

  // #936 / #1144: 新仕様 (exam-package@2) の書き出し。既定 (format 無し) は legacy のまま変えない
  describe('with a signed exam-package format', () => {
    const exam =
      'format: tc-exam/1\nexamId: e\nkind: exam\nlanguages: [c]\nproblems: [最大値.problem.yaml, 合計.problem.yaml]\n';

    it('never embeds the public key in an exam-package@2 even when the secrets ask for it', async () => {
      const { workspace } = await setup({ ...material(), 'e.exam.yaml': exam });
      const distribution = await exportExam(
        workspace,
        'e.exam.yaml',
        { ...secrets, embedPublicKey: true },
        null,
        'exam-package@2'
      );
      expect(JSON.parse(distribution.content)).not.toHaveProperty('publicKeyJwk');
    });

    // #1144: 検証と復号は shared の @2 の読み手が通すこと (= editor が開けること) で見る
    it('writes a signed exam-package@2 that asks for no SEB when that format is chosen', async () => {
      const { workspace } = await setup({ ...material(), 'e.exam.yaml': exam });
      const distribution = await exportExam(workspace, 'e.exam.yaml', secrets, null, 'exam-package@2');
      if (distribution.kind !== 'exam') throw new Error('expected an exam package');
      const parsed = parseExamPackageV2(JSON.parse(distribution.content));
      if (!parsed.ok) throw new Error(`not an exam-package@2: ${parsed.code}`);
      const signature = await verifyExamPackageFileV2WithRegistry(parsed.file, [
        {
          keyId: secrets.keyId,
          algorithm: 'ECDSA-P256',
          publicKeyJwk: await crypto.subtle.exportKey('jwk', publicKey),
          status: 'active',
          validFrom: '2026-01-01T00:00:00.000Z',
        },
      ]);
      const decrypted = await decryptExamPackageV2(parsed.file, secrets.proctorToken);
      if (!decrypted.ok) throw new Error('cannot decrypt');
      expect([
        parsed.file.seb,
        signature.valid,
        decrypted.bundle.problems.map((p) => p.problemId),
        SECRETS.filter((s) => decrypted.plaintext.includes(s) || distribution.content.includes(s)),
        distribution.created.packageHash === typingProofV2.computeExamPackageHashV2(examPackageCoreOfV2(parsed.file)),
      ]).toEqual([null, true, ['最大値', '合計'], [], true]);
    });

    // #1321 / ADR-1017
    it('writes the chosen input conditions and variant into an exam-package@2 named after the variant', async () => {
      const { workspace } = await setup({ ...material(), 'e.exam.yaml': exam });
      const input = { externalText: 'deny', assist: { completion: false, brackets: true, indent: true } } as const;
      const distribution = await exportWithConditions(workspace, 'exam-package@2', { input, variant: 'B' });
      const parsed = parseExamPackageV2(JSON.parse(distribution.content));
      if (!parsed.ok) throw new Error(`not an exam-package@2: ${parsed.code}`);
      expect([distribution.filename, parsed.file.variant, parsed.file.input]).toEqual(['e-B.tcexam', 'B', input]);
    });

    it('writes no input conditions and no variant into an exam-package@2 when none are chosen', async () => {
      const { workspace } = await setup({ ...material(), 'e.exam.yaml': exam });
      const distribution = await exportExam(workspace, 'e.exam.yaml', secrets, null, 'exam-package@2');
      const file = JSON.parse(distribution.content) as Record<string, unknown>;
      expect([distribution.filename, file.variant, file.input]).toEqual(['e.tcexam', null, null]);
    });

    it('refuses to drop input conditions silently when writing the legacy format', async () => {
      const { workspace } = await setup({ ...material(), 'e.exam.yaml': exam });
      const conditions = { input: { externalText: 'deny', assist: null }, variant: null } as const;
      await expect(exportWithConditions(workspace, 'legacy', conditions)).rejects.toThrow(/cannot carry/);
    });

    // #1605 / ADR-1605
    const KEY = 'a'.repeat(64);
    const problem = { problemId: '合計', statement: '# 合計\n' };
    const definition: ExamDefinition = { examId: 'e', kind: 'exam', languages: ['c'], problems: ['合計.problem.yaml'] };
    const now = new Date('2026-06-10T01:00:00.000Z');
    const seal = async (format: ExamPackageFormat, seb: string | undefined, sebConfigKey: string | null) => {
      const exam = { ...definition, ...(seb ? { seb } : {}) };
      const { content } = await createDistribution(exam, [problem], { secrets, now, format, sebConfigKey });
      return (JSON.parse(content) as Record<string, unknown>).seb;
    };

    it.each([
      ['the one Config Key of the chosen .seb file', 'quiz.seb', KEY, { configKeys: [KEY] }],
      ['no SEB when no .seb file is chosen', undefined, null, null],
    ])('writes %s into an exam-package@2', async (_name, seb, key, expected) => {
      expect(await seal('exam-package@2', seb, key)).toEqual(expected);
    });

    it('refuses to drop the chosen .seb file silently when its Config Key is not given', async () => {
      await expect(seal('exam-package@2', 'quiz.seb', null)).rejects.toThrow(/Config Key/);
    });

    it('leaves the chosen .seb file out of the legacy format, which cannot carry it', async () => {
      expect(await seal('legacy', 'quiz.seb', KEY)).toBeUndefined();
    });

    // #1624 / ADR-1624
    const sealWithCode = async (proctorCode?: false, format: ExamPackageFormat = 'exam-package@2') => {
      const exam = { ...definition, ...(proctorCode === false ? { proctorCode } : {}) };
      const distribution = await createDistribution(exam, [problem], { secrets, now, format });
      return JSON.parse(distribution.content) as unknown;
    };
    const readV2 = (value: unknown) => {
      const parsed = parseExamPackageV2(value);
      if (!parsed.ok) throw new Error(`not an exam-package@2: ${parsed.code}`);
      return parsed.file;
    };

    it('seals an exam without a proctor code so that anyone can open it, whatever the code field holds', async () => {
      const file = readV2(await sealWithCode(false));
      expect([await isExamWithoutProctorCode(file), file.kdf.params]).toEqual([true, NO_PROCTOR_CODE_KDF_PARAMS]);
      expect((await decryptExamPackageV2(file, NO_PROCTOR_CODE_START_TOKEN)).ok).toBe(true);
    });

    it('seals an exam that uses a proctor code with that code and the usual Argon2id params', async () => {
      const file = readV2(await sealWithCode());
      expect([await isExamWithoutProctorCode(file), file.kdf.params]).toEqual([false, DEFAULT_EXAM_KDF_PARAMS]);
      expect((await decryptExamPackageV2(file, secrets.proctorToken)).ok).toBe(true);
    });

    it('still seals with the code in the legacy format, which cannot leave it out', async () => {
      const manifest = (await sealWithCode(false, 'legacy')) as ExamPackageManifest;
      expect((await decryptExamPackage(manifest, secrets.proctorToken)).ok).toBe(true);
    });

    it('refuses to seal an exam that uses a code with the public value of exams without one', async () => {
      const reserved = { ...secrets, proctorToken: 'n0c0-de' };
      for (const format of ['exam-package@2', 'legacy'] as const) {
        await expect(createDistribution(definition, [problem], { secrets: reserved, now, format })).rejects.toThrow(
          /reserved/
        );
      }
    });

    it('writes a legacy .tcexam (no kind, a formatVersion) when no format is given', async () => {
      const { workspace } = await setup({ ...material(), 'e.exam.yaml': exam });
      const distribution = await exportExam(workspace, 'e.exam.yaml', secrets);
      const json = JSON.parse(distribution.content) as Record<string, unknown>;
      expect([json.kind, json.formatVersion]).toEqual([undefined, 1]);
    });

    it('does not change a class package', async () => {
      const classExam = 'format: tc-exam/1\nexamId: c\nkind: class\nlanguages: [c]\nproblems: [合計.problem.yaml]\n';
      const { workspace } = await setup({ ...material(), 'c.exam.yaml': classExam });
      const distribution = await exportExam(workspace, 'c.exam.yaml', undefined, 'classroom', 'exam-package@2');
      expect(parseClassPackage(JSON.parse(distribution.content))).not.toBeNull();
    });
  });
});

// 教材ファイル (ADR-0715 / #1256): 教材フォルダ → buildExamBundle → createDistribution を通す
// 試験定義に書いた条件 (ADR-1445)。書き出しのパネルで選んでいたときと、同じ引数・同じ配布物になること
describe('conditions written in the exam definition', () => {
  const definition = { examId: 'e', languages: ['c'], problems: ['a.problem.yaml'] };
  const assist = { completion: false, brackets: true, indent: true };
  const written = { input: { externalText: 'deny', assist }, classPolicy: 'take-home', variant: 'B' } as const;

  it('gives an exam its input conditions and variant, and not the class policy', () => {
    expect(exportConditions({ ...definition, kind: 'exam', ...written }, 'exam-package@2')).toEqual({
      ok: true,
      options: { conditions: { input: { externalText: 'deny', assist }, variant: 'B' } },
    });
  });

  it('gives a class its policy and typing aids, and not the pasting condition or the variant', () => {
    expect(exportConditions({ ...definition, kind: 'class', ...written }, 'exam-package@2')).toEqual({
      ok: true,
      options: { classPolicy: 'take-home', classAssist: assist },
    });
  });

  it('gives an exam without conditions the arguments that specify nothing', () => {
    expect(exportConditions({ ...definition, kind: 'exam' }, 'exam-package@2')).toEqual({
      ok: true,
      options: { conditions: { input: null, variant: null } },
    });
  });

  it('gives a class that turns no aid off no typing aids', () => {
    const input = { externalText: 'unspecified', assist: { completion: true, brackets: true, indent: true } } as const;
    expect(exportConditions({ ...definition, kind: 'class', classPolicy: 'classroom', input }, 'legacy')).toEqual({
      ok: true,
      options: { classPolicy: 'classroom' },
    });
  });

  it('gives a legacy exam no conditions even when the definition has them', () => {
    expect(exportConditions({ ...definition, kind: 'exam', ...written, variant: 'A/B' }, 'legacy')).toEqual({
      ok: true,
      options: {},
    });
  });

  it('refuses a class whose policy is not chosen', () => {
    expect(exportConditions({ ...definition, kind: 'class' }, 'exam-package@2')).toEqual({
      ok: false,
      reason: 'no-policy',
    });
  });

  it('refuses an exam whose variant has characters that cannot be used', () => {
    expect(exportConditions({ ...definition, kind: 'exam', variant: 'A/B' }, 'exam-package@2')).toEqual({
      ok: false,
      reason: 'invalid-variant',
    });
  });

  it('exports the same class package from the definition as from the same choices given directly', async () => {
    const { workspace } = await setup({
      ...material(),
      'c.exam.yaml': `${EMPTY_EXAM('week-7', 'class').replace('[]', '[探索.problem.yaml]')}input: { assist: { completion: false } }\nclassPolicy: take-home\n`,
    });
    const bundle = await workspace.buildExamBundle('c.exam.yaml');
    if (bundle.status !== 'ok') throw new Error(JSON.stringify(bundle));
    const conditions = exportConditions(bundle.exam, 'exam-package@2');
    if (!conditions.ok) throw new Error(conditions.reason);
    const now = new Date('2026-06-10T01:00:00.000Z');
    const fromDefinition = await createDistribution(bundle.exam, bundle.problems, { ...conditions.options, now });
    const direct = await createDistribution(bundle.exam, bundle.problems, {
      classPolicy: 'take-home',
      classAssist: assist,
      now,
    });
    expect(fromDefinition).toEqual(direct);
  });
});

describe('exporting problems with materials', () => {
  const INPUT = new TextEncoder().encode('10\n20\n30\n');
  const SUM: Record<string, string> = {
    '合計.problem.yaml':
      'format: tc-problem/1\nid: 合計\nstatement: 合計.md\nstarter: 合計.c\nmaterials: [教材/input.txt]\n',
    '合計.md': '# 合計\n',
    '合計.c': 'int main(void) { return 0; }\n',
  };
  const exam = (kind: 'class' | 'exam') =>
    `format: tc-exam/1\nexamId: lesson\nkind: ${kind}\nlanguages: [c]\nproblems: [合計.problem.yaml]\n`;

  it('writes a tcclass/2 for a C problem with input.txt and reads the same bytes back', async () => {
    const { workspace } = await setup({ ...SUM, '教材/input.txt': INPUT, '授業.exam.yaml': exam('class') });
    const distribution = await exportExam(workspace, '授業.exam.yaml');
    const read = readClassPackage(JSON.parse(distribution.content));
    if (!read.ok || read.package.schema !== 'tcclass/2') throw new Error(`not a tcclass/2: ${JSON.stringify(read)}`);
    expect([
      distribution.filename,
      read.package.materials.map(({ problemId, path, bytes }) => [problemId, path, bytes]),
    ]).toEqual(['lesson.tcclass', [['合計', 'input.txt', INPUT]]]);
  });

  it('refuses to export a problem with materials whose starter code is Python, naming the problem', async () => {
    const files = {
      ...SUM,
      '合計.problem.yaml': SUM['合計.problem.yaml']!.replace('starter: 合計.c', 'starter: 合計.py'),
      '合計.py': 'print()\n',
      '教材/input.txt': INPUT,
      '授業.exam.yaml': exam('class'),
    };
    const { workspace } = await setup(files);
    const bundle = await workspace.buildExamBundle('授業.exam.yaml');
    expect(bundle).toEqual({
      status: 'invalid',
      issues: [{ kind: 'materials-language', problem: '合計.problem.yaml', language: 'python' }],
    });
  });

  it('refuses to export an exam that adopts a problem with materials, naming the problem', async () => {
    const { workspace } = await setup({ ...SUM, '教材/input.txt': INPUT, '期末.exam.yaml': exam('exam') });
    const bundle = await workspace.buildExamBundle('期末.exam.yaml');
    expect(bundle).toEqual({
      status: 'invalid',
      issues: [{ kind: 'materials-in-exam', problem: '合計.problem.yaml', references: ['教材/input.txt'] }],
    });
  });

  it('refuses to seal materials into an exam package even when asked directly', async () => {
    const { workspace } = await setup({ ...material(), 'e.exam.yaml': exam('exam') });
    const bundle = await workspace.buildExamBundle('e.exam.yaml');
    if (bundle.status !== 'ok') throw new Error(JSON.stringify(bundle));
    await expect(
      createDistribution(bundle.exam, bundle.problems, {
        secrets,
        now: new Date('2026-06-10T01:00:00.000Z'),
        materials: [{ problemId: '合計', path: 'input.txt', bytes: INPUT }],
      })
    ).rejects.toThrow(/cannot carry materials/);
  });

  it('leaves the material folder unchanged by exporting materials', async () => {
    const { fs, workspace } = await setup({ ...SUM, '教材/input.txt': INPUT, '授業.exam.yaml': exam('class') });
    const before = fs.readBytes('教材/input.txt');
    await exportExam(workspace, '授業.exam.yaml');
    expect(fs.readBytes('教材/input.txt')).toEqual(before);
  });
});
