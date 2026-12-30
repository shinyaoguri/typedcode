import { describe, expect, it } from 'vitest';
import {
  type CaseInput,
  createCasesDefinitionText,
  createExamDefinitionText,
  createProblemDefinitionText,
  parseCasesDefinition,
  parseExamDefinition,
  parseProblemDefinition,
  type SerializeResult,
  updateCasesDefinitionText,
  updateExamDefinitionText,
  updateProblemDefinitionText,
} from '../definitions.js';
import { UNSPECIFIED_INPUT } from '../../inputConditions.js';
import { problemIdFromPath } from '../paths.js';

function textOf(result: SerializeResult): string {
  if (!result.ok) throw new Error(`serialize failed: ${JSON.stringify(result.issues)}`);
  return result.text;
}

const PROBLEM_WITH_COMMENTS = `# 数列の最大値の問題
format: tc-problem/1
id: 最大値 # 改名で変えない
statement: 最大値.md
solutions: [最大値-解答.c] # 解答例
grader-note: 採点メモ # アプリの知らないキー
`;

/**
 * 往復させる値 (受け入れ条件 1)。後半の空白だけの行からなる値は、yaml 2.9 に書き方を任せると
 * `|+` になって読み戻しで値が変わる罠 (definitions.ts の stabilizeCaseStrings が二重引用符へ逃がす)。
 */
const TRICKY_VALUES: [string, string][] = [
  ['empty string', ''],
  ['leading and trailing spaces', '  3\n1 8 4  '],
  ['blank line in the middle', '3\n\n1 8 4\n'],
  ['no trailing newline', '8'],
  ['one trailing newline', '8\n'],
  ['two trailing newlines', '8\n\n'],
  ['three trailing newlines', '8\n\n\n'],
  ['CRLF line endings', '3\r\n1 8 4\r\n'],
  ['tabs', '\ta\tb\n'],
  ['whitespace-only lines between content', '  \n \nx\n \n'],
  ['a single whitespace-only line', ' \n'],
  ['only whitespace-only lines', '  \n \n'],
  ['a whitespace-only line followed by an empty line', ' \n\n'],
  ['only newlines', '\n\n'],
  ['long lines that the writer might fold', `${'a '.repeat(70)}\n ${'b '.repeat(70)}\n`],
  ['a long line without spaces', `${'w'.repeat(200)}  ${'q'.repeat(100)} `],
  ['YAML-looking content', '# not a comment\n- not a list\nkey: value\n'],
];

describe('cases: stdin / stdout round-trip', () => {
  it.each(TRICKY_VALUES)('preserves %s exactly through create then parse', (_label, value) => {
    const text = textOf(createCasesDefinitionText([{ name: 'c', stdin: value, stdout: value }]));
    const parsed = parseCasesDefinition(text);
    expect(parsed.ok && [parsed.value[0]!.stdin, parsed.value[0]!.stdout]).toEqual([value, value]);
  });

  it.each(TRICKY_VALUES)('preserves %s exactly when an existing case is updated to it', (_label, value) => {
    const original = textOf(createCasesDefinitionText([{ name: 'c', stdin: 'x\n', stdout: 'y\n' }]));
    const text = textOf(updateCasesDefinitionText(original, [{ name: 'c', stdin: value, stdout: value }]));
    const parsed = parseCasesDefinition(text);
    expect(parsed.ok && [parsed.value[0]!.stdin, parsed.value[0]!.stdout]).toEqual([value, value]);
  });
});

describe('cases: parse rules', () => {
  it('defaults public to false and match to trim', () => {
    const parsed = parseCasesDefinition('format: tc-cases/1\ncases:\n  - name: a\n    stdin: ""\n    stdout: ""\n');
    expect(parsed.ok && { public: parsed.value[0]!.public, match: parsed.value[0]!.match }).toEqual({
      public: false,
      match: 'trim',
    });
  });

  it('rejects a duplicated case name within one file and names the offending key', () => {
    const parsed = parseCasesDefinition(
      'format: tc-cases/1\ncases:\n  - {name: a, stdin: "", stdout: ""}\n  - {name: a, stdin: "", stdout: ""}\n'
    );
    expect(parsed).toEqual({ ok: false, issues: [{ kind: 'duplicate-case-name', key: 'cases[1].name', name: 'a' }] });
  });

  it('rejects an empty case name', () => {
    const parsed = parseCasesDefinition('format: tc-cases/1\ncases:\n  - {name: " ", stdin: "", stdout: ""}\n');
    expect(parsed).toEqual({
      ok: false,
      issues: [{ kind: 'invalid-type', key: 'cases[0].name', expected: 'non-empty-string' }],
    });
  });

  it('rejects a match value other than trim or exact', () => {
    const parsed = parseCasesDefinition(
      'format: tc-cases/1\ncases:\n  - {name: a, stdin: "", stdout: "", match: fuzzy}\n'
    );
    expect(parsed).toEqual({
      ok: false,
      issues: [{ kind: 'invalid-value', key: 'cases[0].match', allowed: ['trim', 'exact'] }],
    });
  });

  it('rejects a non-string stdout instead of coercing it', () => {
    const parsed = parseCasesDefinition('format: tc-cases/1\ncases:\n  - {name: a, stdin: "", stdout: 8}\n');
    expect(parsed).toEqual({
      ok: false,
      issues: [{ kind: 'invalid-type', key: 'cases[0].stdout', expected: 'string' }],
    });
  });

  it('collects issues from every case rather than stopping at the first', () => {
    const parsed = parseCasesDefinition(
      'format: tc-cases/1\ncases:\n  - {name: a, stdin: ""}\n  - {stdin: "", stdout: ""}\n'
    );
    expect(parsed.ok ? [] : parsed.issues.map((i) => (i.kind === 'missing-key' ? i.key : i.kind))).toEqual([
      'cases[0].stdout',
      'cases[1].name',
    ]);
  });

  it('refuses to create a cases file whose names collide', () => {
    const cases: CaseInput[] = [
      { name: 'a', stdin: '', stdout: '' },
      { name: 'a', stdin: '', stdout: '' },
    ];
    expect(createCasesDefinitionText(cases).ok).toBe(false);
  });

  it('writes public and match only when they differ from the defaults', () => {
    const text = textOf(
      createCasesDefinitionText([
        { name: 'a', stdin: '', stdout: '' },
        { name: 'b', stdin: '', stdout: '', public: true, match: 'exact' },
      ])
    );
    expect([text.match(/public:/g)?.length, text.match(/match:/g)?.length]).toEqual([1, 1]);
  });

  it('keeps comments and unknown keys of untouched cases when a case is appended', () => {
    const original =
      'format: tc-cases/1\ncases:\n  # 境界\n  - name: a\n    stdin: ""\n    stdout: ""\n    weight: 2 # 配点\n';
    const text = textOf(
      updateCasesDefinitionText(original, [
        { name: 'a', stdin: '', stdout: '' },
        { name: 'b', stdin: '1\n', stdout: '1\n', public: true },
      ])
    );
    expect(['# 境界', 'weight: 2 # 配点', 'name: b'].every((s) => text.includes(s))).toBe(true);
  });

  it('drops trailing cases that are no longer in the list', () => {
    const original = textOf(
      createCasesDefinitionText([
        { name: 'a', stdin: '', stdout: '' },
        { name: 'b', stdin: '', stdout: '' },
      ])
    );
    const parsed = parseCasesDefinition(
      textOf(updateCasesDefinitionText(original, [{ name: 'a', stdin: '', stdout: '' }]))
    );
    expect(parsed.ok && parsed.value.map((c) => c.name)).toEqual(['a']);
  });

  it('removes public and match keys when a case returns to the defaults', () => {
    const original = textOf(
      createCasesDefinitionText([{ name: 'a', stdin: '', stdout: '', public: true, match: 'exact' }])
    );
    const text = textOf(updateCasesDefinitionText(original, [{ name: 'a', stdin: '', stdout: '' }]));
    expect(/public:|match:/.test(text)).toBe(false);
  });

  it('builds each case from the original node named by sources, using an original node at most once', () => {
    const original =
      'format: tc-cases/1\ncases:\n  - name: a\n    stdin: ""\n    stdout: ""\n    weight: 1\n  - name: b # 2 件目\n    stdin: ""\n    stdout: ""\n';
    // b を先頭へ、a は 2 回 (2 回目は新しい節点なので未知のキーを持たない)
    const text = textOf(
      updateCasesDefinitionText(
        original,
        [
          { name: 'b', stdin: '', stdout: '' },
          { name: 'a', stdin: '', stdout: '' },
          { name: 'a2', stdin: '', stdout: '' },
        ],
        [1, 0, 0]
      )
    );
    expect(text.indexOf('# 2 件目')).toBeLessThan(text.indexOf('name: a'));
    expect(text.match(/weight: 1/g)?.length).toBe(1);
    const parsed = parseCasesDefinition(text);
    expect(parsed.ok && parsed.value.map((c) => c.name)).toEqual(['b', 'a', 'a2']);
  });
});

describe('problem definitions', () => {
  it('keeps comments and unknown keys when one solution is appended', () => {
    const text = textOf(
      updateProblemDefinitionText(PROBLEM_WITH_COMMENTS, { solutions: ['最大値-解答.c', '最大値-別解.c'] })
    );
    const kept = [
      '# 数列の最大値の問題',
      '# 改名で変えない',
      '# 解答例',
      'grader-note: 採点メモ # アプリの知らないキー',
    ];
    expect(kept.filter((s) => !text.includes(s))).toEqual([]);
  });

  it('writes the appended solution so that it reads back', () => {
    const text = textOf(
      updateProblemDefinitionText(PROBLEM_WITH_COMMENTS, { solutions: ['最大値-解答.c', '最大値-別解.c'] })
    );
    const parsed = parseProblemDefinition(text);
    expect(parsed.ok && parsed.value.solutions).toEqual(['最大値-解答.c', '最大値-別解.c']);
  });

  it('keeps a flow-style list in flow style when it is edited', () => {
    const text = textOf(
      updateProblemDefinitionText(PROBLEM_WITH_COMMENTS, { solutions: ['最大値-解答.c', '最大値-別解.c'] })
    );
    expect(text).toMatch(/^solutions: \[最大値-解答\.c, 最大値-別解\.c\]/m);
  });

  it('returns the original text byte for byte when the patch repeats current values', () => {
    // 描き直すと揃ってしまう書き方 (コロンの後の余分な空白・flow の内側の空白) を含めておく
    const original = 'format: tc-problem/1\nid:   最大値\nstatement: 最大値.md\nhints: [ a.md ]\n';
    const text = textOf(updateProblemDefinitionText(original, { id: '最大値', hints: ['a.md'] }));
    expect(text).toBe(original);
  });

  it('keeps the trailing comment of a scalar whose value is changed', () => {
    const text = textOf(updateProblemDefinitionText(PROBLEM_WITH_COMMENTS, { id: '最大値2' }));
    expect(text).toContain('id: 最大値2 # 改名で変えない');
  });

  it('removes an optional key when the patch sets it to undefined', () => {
    const text = textOf(updateProblemDefinitionText(PROBLEM_WITH_COMMENTS, { solutions: undefined }));
    expect(text.includes('solutions')).toBe(false);
  });

  it('rejects reading a file whose format is a newer version and reports the found format', () => {
    const parsed = parseProblemDefinition('format: tc-problem/99\nid: a\nstatement: a.md\n');
    expect(parsed).toEqual({
      ok: false,
      issues: [{ kind: 'unsupported-format', found: 'tc-problem/99', expected: 'tc-problem/1' }],
    });
  });

  it('refuses to write back over a file whose format is unknown', () => {
    const result = updateProblemDefinitionText('format: tc-problem/99\nid: a\nstatement: a.md\n', { title: 'x' });
    expect(result.ok).toBe(false);
  });

  it('reports broken YAML with its line instead of throwing', () => {
    const parsed = parseProblemDefinition('format: tc-problem/1\nhints: [a.md\n');
    expect(parsed.ok === false && parsed.issues[0]!.kind === 'yaml-syntax' && parsed.issues[0]!.line).toBe(3);
  });

  it('reports a document that is not a mapping', () => {
    expect(parseProblemDefinition('- a\n- b\n')).toEqual({ ok: false, issues: [{ kind: 'not-a-mapping' }] });
  });

  it('reports a missing format key', () => {
    expect(parseProblemDefinition('id: a\nstatement: a.md\n')).toEqual({
      ok: false,
      issues: [{ kind: 'missing-key', key: 'format' }],
    });
  });

  it('reports every missing or mistyped key at once', () => {
    const parsed = parseProblemDefinition('format: tc-problem/1\nhints: a.md\n');
    expect(parsed).toEqual({
      ok: false,
      issues: [
        { kind: 'missing-key', key: 'id' },
        { kind: 'missing-key', key: 'statement' },
        { kind: 'invalid-type', key: 'hints', expected: 'string-list' },
      ],
    });
  });

  it('creates a definition whose id is the file name stem', () => {
    const path = '過去問/探索.problem.yaml';
    const text = textOf(
      createProblemDefinitionText({ id: problemIdFromPath(path), statement: '探索.md', hints: [], solutions: [] })
    );
    expect(parseProblemDefinition(text)).toEqual({
      ok: true,
      value: { id: '探索', statement: '探索.md', hints: [], solutions: [] },
    });
  });

  it('refuses to create a definition with an empty id', () => {
    expect(createProblemDefinitionText({ id: '', statement: 'a.md', hints: [], solutions: [] }).ok).toBe(false);
  });
});

describe('exam definitions', () => {
  const EXAM =
    'format: tc-exam/1\nexamId: midterm-2026 # 中間\nkind: exam\nlanguages: [c]\nproblems:\n  - a.problem.yaml\n';

  it('round-trips a created exam definition', () => {
    const definition = {
      examId: 'm',
      kind: 'class' as const,
      languages: ['c', 'python'],
      problems: ['a.problem.yaml'],
    };
    expect(parseExamDefinition(textOf(createExamDefinitionText(definition)))).toEqual({ ok: true, value: definition });
  });

  it('rejects a kind other than exam or class', () => {
    expect(parseExamDefinition('format: tc-exam/1\nexamId: m\nkind: quiz\nlanguages: [c]\nproblems: []\n')).toEqual({
      ok: false,
      issues: [{ kind: 'invalid-value', key: 'kind', allowed: ['exam', 'class'] }],
    });
  });

  it('rejects a cases file passed as an exam definition', () => {
    const parsed = parseExamDefinition('format: tc-cases/1\ncases: []\n');
    expect(parsed.ok === false && parsed.issues[0]!.kind).toBe('unsupported-format');
  });

  it('keeps comments when problems are reordered', () => {
    const text = textOf(updateExamDefinitionText(EXAM, { problems: ['b.problem.yaml', 'a.problem.yaml'] }));
    const parsed = parseExamDefinition(text);
    expect([text.includes('# 中間'), parsed.ok && parsed.value.problems]).toEqual([
      true,
      ['b.problem.yaml', 'a.problem.yaml'],
    ]);
  });

  it('refuses to drop a required key', () => {
    expect(updateExamDefinitionText(EXAM, { examId: undefined })).toEqual({
      ok: false,
      issues: [{ kind: 'missing-key', key: 'examId' }],
    });
  });
});

// 入力の条件・実施のしかた・配布物の区分 (ADR-1445)
describe('exam definition conditions', () => {
  const BASE = 'examId: m\nkind: exam\nlanguages: [c]\nproblems: []\n';
  const V1 = `format: tc-exam/1\n${BASE}`;
  const V2 = `format: tc-exam/2\n${BASE}`;
  const REQUIRED = { examId: 'm', kind: 'exam', languages: ['c'], problems: [] };

  it.each([V1, V2])('reads the same conditions from both formats: %j', (head) => {
    const text = `${head}input:\n  externalText: deny\n  assist: { completion: false }\nclassPolicy: take-home\nvariant: B\n`;
    expect(parseExamDefinition(text)).toEqual({
      ok: true,
      value: {
        ...REQUIRED,
        input: { externalText: 'deny', assist: { completion: false, brackets: true, indent: true } },
        classPolicy: 'take-home',
        variant: 'B',
      },
    });
  });

  it.each(['', 'input: {}\n', 'input:\n'])('reads a definition with %j as having no conditions', (keys) => {
    expect(parseExamDefinition(V2 + keys)).toEqual({ ok: true, value: REQUIRED });
  });

  it('keeps a variant with characters that cannot be used instead of rejecting the definition', () => {
    const parsed = parseExamDefinition(`${V2}variant: A/B\n`);
    expect(parsed.ok && parsed.value.variant).toBe('A/B');
  });

  it.each([
    ['input: { paste: deny }', { kind: 'unknown-key', key: 'input.paste' }],
    ['input: { assist: { snippets: false } }', { kind: 'unknown-key', key: 'input.assist.snippets' }],
    [
      'input: { externalText: maybe }',
      { kind: 'invalid-value', key: 'input.externalText', allowed: ['allow', 'deny'] },
    ],
    ['classPolicy: home', { kind: 'invalid-value', key: 'classPolicy', allowed: ['classroom', 'take-home'] }],
  ])('rejects %s', (line, issue) => {
    expect(parseExamDefinition(`${V2}${line}\n`)).toEqual({ ok: false, issues: [issue] });
  });

  it.each([
    ['input: deny', 'input'],
    ['input: { assist: false }', 'input.assist'],
    ['input: { assist: { indent: "no" } }', 'input.assist.indent'],
    ['variant: 1', 'variant'],
  ])('rejects %s as a wrong type', (line, key) => {
    const parsed = parseExamDefinition(`${V2}${line}\n`);
    expect(parsed.ok ? [] : parsed.issues.map((issue) => [issue.kind, 'key' in issue && issue.key])).toEqual([
      ['invalid-type', key],
    ]);
  });

  it('writes a tc-exam/1 definition without conditions back as tc-exam/1, changing only the edited line', () => {
    const text = `# 前期\n${V1}note: x # メモ\n`;
    expect(textOf(updateExamDefinitionText(text, { examId: 'n' }))).toBe(text.replace('examId: m', 'examId: n'));
  });

  it('creates a definition without conditions as tc-exam/1', () => {
    const text = textOf(createExamDefinitionText({ examId: 'm', kind: 'exam', languages: ['c'], problems: [] }));
    expect(text.split('\n')[0]).toBe('format: tc-exam/1');
  });

  it('turns the format into tc-exam/2 when a condition is written', () => {
    const text = textOf(updateExamDefinitionText(V1, { classPolicy: 'classroom' }));
    expect(text).toBe(`${V2}classPolicy: classroom\n`);
  });

  it('turns the format into tc-exam/2 when a tc-exam/1 definition with a hand-written condition is edited', () => {
    const text = textOf(updateExamDefinitionText(`${V1}variant: B\n`, { examId: 'n' }));
    expect(text).toBe(`${V2}variant: B\n`.replace('examId: m', 'examId: n'));
  });

  it('keeps tc-exam/2 when the last condition is removed', () => {
    expect(textOf(updateExamDefinitionText(`${V2}variant: B\n`, { variant: undefined }))).toBe(V2);
  });

  it('keeps comments and unknown top-level keys when a condition changes', () => {
    const text = `${V2}input:\n  # 期末は禁止\n  externalText: deny # 貼り付け\n  assist: {completion: false} # 補完だけ\nnote: x\n`;
    const updated = textOf(
      updateExamDefinitionText(text, {
        input: { externalText: 'allow', assist: { completion: false, brackets: true, indent: true } },
      })
    );
    expect(updated).toBe(text.replace('externalText: deny', 'externalText: allow'));
  });

  it('removes the input key when neither the pasting condition nor the aids are specified', () => {
    const text = `${V2}input: { externalText: deny }\n`;
    expect(textOf(updateExamDefinitionText(text, { input: UNSPECIFIED_INPUT }))).toBe(V2);
  });

  it('reads back the conditions it wrote', () => {
    const conditions = {
      input: { externalText: 'deny', assist: { completion: false, brackets: true, indent: false } },
      classPolicy: 'take-home',
      variant: 'B',
    } as const;
    const text = textOf(updateExamDefinitionText(V1, conditions));
    expect(parseExamDefinition(text)).toEqual({ ok: true, value: { ...REQUIRED, ...conditions } });
  });
});

// Safe Exam Browser の設定ファイルへの参照 (ADR-1605)
describe('exam definition .seb reference', () => {
  const BASE = 'examId: m\nkind: exam\nlanguages: [c]\nproblems: []\n';
  const REQUIRED = { examId: 'm', kind: 'exam', languages: ['c'], problems: [] } as const;
  const definition = (version: 1 | 2 | 3, rest = '') => `format: tc-exam/${version}\n${BASE}${rest}`;

  it.each([1, 2, 3] as const)('reads a reference written in tc-exam/%i', (version) => {
    expect(parseExamDefinition(definition(version, 'seb: quiz.seb\n'))).toEqual({
      ok: true,
      value: { ...REQUIRED, seb: 'quiz.seb' },
    });
  });

  it.each(['seb: ""', 'seb: 1'])('rejects %s', (line) => {
    const parsed = parseExamDefinition(definition(3, `${line}\n`));
    expect(parsed.ok ? [] : parsed.issues).toEqual([
      { kind: 'invalid-type', key: 'seb', expected: 'non-empty-string' },
    ]);
  });

  it.each([1, 2] as const)('turns tc-exam/%i into tc-exam/3 when a reference is written', (version) => {
    expect(textOf(updateExamDefinitionText(definition(version), { seb: 'quiz.seb' }))).toBe(
      definition(3, 'seb: quiz.seb\n')
    );
  });

  it('creates a definition with a reference as tc-exam/3', () => {
    const text = textOf(createExamDefinitionText({ ...REQUIRED, languages: ['c'], problems: [], seb: 'quiz.seb' }));
    expect([text.split('\n')[0], parseExamDefinition(text)]).toEqual([
      'format: tc-exam/3',
      { ok: true, value: { ...REQUIRED, seb: 'quiz.seb' } },
    ]);
  });

  it('removes the key and keeps tc-exam/3 when the reference is cleared', () => {
    const text = definition(3, 'variant: B\nseb: quiz.seb\n');
    expect(textOf(updateExamDefinitionText(text, { seb: undefined }))).toBe(definition(3, 'variant: B\n'));
  });

  it('changes only the reference and keeps comments and unknown keys', () => {
    const text = definition(3, '# 期末\nseb: quiz.seb # 小テストから\nnote: x\n');
    expect(textOf(updateExamDefinitionText(text, { seb: '設定/b.seb' }))).toBe(text.replace('quiz.seb', '設定/b.seb'));
  });
});

// 監督コードを省く指定 (ADR-1624)
describe('exam definition proctor code', () => {
  const REQUIRED = { examId: 'm', kind: 'exam', languages: ['c'], problems: [] } as const;
  const V1 = 'format: tc-exam/1\nexamId: m\nkind: exam\nlanguages: [c]\nproblems: []\n';

  it('reads only false as leaving the code out, and true like no key at all', () => {
    const read = (rest: string) => {
      const parsed = parseExamDefinition(`${V1}${rest}`);
      return parsed.ok ? parsed.value : parsed.issues;
    };
    expect([read('proctorCode: false\n'), read('proctorCode: true\n'), read('')]).toEqual([
      { ...REQUIRED, proctorCode: false },
      REQUIRED,
      REQUIRED,
    ]);
  });

  it.each(['"false"', 'no', '0'])('does not open a definition whose proctorCode is %s', (value) => {
    const parsed = parseExamDefinition(`${V1}proctorCode: ${value}\n`);
    expect(parsed.ok ? [] : parsed.issues).toEqual([{ kind: 'invalid-type', key: 'proctorCode', expected: 'boolean' }]);
  });

  it('writes and removes only the key, and keeps the format and the comments', () => {
    const text = `${V1}# 期末\nnote: x\n`;
    const omitted = textOf(updateExamDefinitionText(text, { proctorCode: false }));
    expect(omitted).toBe(`${text}proctorCode: false\n`);
    expect(textOf(updateExamDefinitionText(omitted, { proctorCode: undefined }))).toBe(text);
  });

  it('does not rewrite a definition that uses a code when the code is chosen again', () => {
    const text = `${V1}proctorCode: true # 監督が伝える\n`;
    expect(textOf(updateExamDefinitionText(text, { proctorCode: undefined }))).toBe(text);
  });

  it('creates a definition with the key as tc-exam/1', () => {
    const text = textOf(createExamDefinitionText({ ...REQUIRED, languages: ['c'], problems: [], proctorCode: false }));
    expect(text).toMatch(/^format: tc-exam\/1\n[\s\S]*\nproctorCode: false\n$/);
  });
});

// 教材ファイル (ADR-0715 / #1256)
describe('problem definition materials', () => {
  const BASE = 'format: tc-problem/1\nid: 合計\nstatement: 合計.md\n';

  it('reads the materials list as references', () => {
    const parsed = parseProblemDefinition(`${BASE}materials: [入力.txt, data/b.bin]\n`);
    expect(parsed.ok && parsed.value.materials).toEqual(['入力.txt', 'data/b.bin']);
  });

  it('leaves materials out of a definition that has none or an empty list', () => {
    const none = parseProblemDefinition(BASE);
    const empty = parseProblemDefinition(`${BASE}materials: []\n`);
    expect([none.ok && 'materials' in none.value, empty.ok && 'materials' in empty.value]).toEqual([false, false]);
  });

  it('rejects a materials value that is not a list of strings', () => {
    const parsed = parseProblemDefinition(`${BASE}materials: input.txt\n`);
    expect(!parsed.ok && parsed.issues).toEqual([{ kind: 'invalid-type', key: 'materials', expected: 'string-list' }]);
  });

  it('writes appended materials in flow style so that they read back', () => {
    const text = textOf(updateProblemDefinitionText(BASE, { materials: ['入力.txt'] }));
    const parsed = parseProblemDefinition(text);
    expect([text.endsWith('materials: [入力.txt]\n'), parsed.ok && parsed.value.materials]).toEqual([
      true,
      ['入力.txt'],
    ]);
  });

  it('removes the key when the materials become empty', () => {
    const text = textOf(updateProblemDefinitionText(`${BASE}materials: [入力.txt]\n`, { materials: [] }));
    expect(text).toBe(BASE);
  });
});
