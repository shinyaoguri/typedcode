import { describe, expect, it } from 'vitest';
import { ClassMaterialsError, parseClassPackage, readClassPackage, type ExamBundleProblem } from '@typedcode/shared';
import { buildClassPackage } from '../classPackageAuthoring.js';

function sampleProblems(): ExamBundleProblem[] {
  return [
    {
      problemId: 'p1',
      statement: '# 問題1\n和を出力せよ。',
      starter: { filename: 'p1.c', language: 'c', content: '/* TODO */\n' },
    },
    { problemId: 'p2', statement: '# 問題2\n積を出力せよ。' },
  ];
}

describe('buildClassPackage', () => {
  it('emits a .tcclass that shared parseClassPackage round-trips', () => {
    const out = buildClassPackage({ classId: 'algo-w3', problems: sampleProblems(), languages: ['c'] });
    const parsed = parseClassPackage(JSON.parse(out));
    expect(parsed).not.toBeNull();
    expect(parsed!.classId).toBe('algo-w3');
    expect(parsed!.allowed.languages).toEqual(['c']);
    expect(parsed!.bundle.problems).toHaveLength(2);
    expect(parsed!.bundle.problems[0]!.starter?.filename).toBe('p1.c');
  });

  it('rejects a missing classId', () => {
    expect(() => buildClassPackage({ classId: '  ', problems: sampleProblems(), languages: ['c'] })).toThrow();
  });

  it('rejects an empty problem list', () => {
    expect(() => buildClassPackage({ classId: 'x', problems: [], languages: ['c'] })).toThrow();
  });

  it('rejects duplicate problemIds', () => {
    const dup = [
      { problemId: 'p1', statement: 'a' },
      { problemId: 'p1', statement: 'b' },
    ];
    expect(() => buildClassPackage({ classId: 'x', problems: dup, languages: ['c'] })).toThrow();
  });

  it('rejects an empty statement', () => {
    expect(() =>
      buildClassPackage({ classId: 'x', problems: [{ problemId: 'p1', statement: '   ' }], languages: ['c'] })
    ).toThrow();
  });

  it('rejects when no languages are allowed', () => {
    expect(() => buildClassPackage({ classId: 'x', problems: sampleProblems(), languages: [] })).toThrow();
  });

  // 入出力例 (#648)
  const examples = [
    { name: '例1', stdin: '3 5\n', stdout: '8\n' },
    { name: '入力なし', stdin: '', stdout: 'hello\n' },
  ];

  it('carries two authored input/output examples through parseClassPackage unchanged', () => {
    const problems = sampleProblems();
    problems[0]!.examples = examples;
    const parsed = parseClassPackage(JSON.parse(buildClassPackage({ classId: 'x', problems, languages: ['c'] })));
    expect(parsed!.bundle.problems[0]!.examples).toEqual(examples);
    expect(parsed!.bundle.problems[1]).not.toHaveProperty('examples');
  });

  it('drops examples whose name is blank instead of writing a package that parseClassPackage rejects', () => {
    const problems = sampleProblems();
    problems[0]!.examples = [{ name: '  ', stdin: '1\n', stdout: '1\n' }, examples[0]!];
    const parsed = parseClassPackage(JSON.parse(buildClassPackage({ classId: 'x', problems, languages: ['c'] })));
    expect(parsed!.bundle.problems[0]!.examples).toEqual([examples[0]]);
  });

  // 方針 (#645)
  it('writes the given policy so that parseClassPackage reads it back', () => {
    const policy = { screenshots: false, fullscreenTracking: false, preExportBestEffort: false };
    const out = buildClassPackage({ classId: 'x', problems: sampleProblems(), languages: ['c'], policy });
    expect(parseClassPackage(JSON.parse(out))!.policy).toEqual(policy);
  });

  it('writes no policy when none is given (a package that opens with the entry capabilities)', () => {
    const out = buildClassPackage({ classId: 'x', problems: sampleProblems(), languages: ['c'] });
    expect(JSON.parse(out)).not.toHaveProperty('policy');
  });
});

// 教材ファイル (ADR-0715 / #1256)
describe('buildClassPackage with materials', () => {
  const INPUT = new TextEncoder().encode('10\n20\n30\n');

  // 教材を足す前 (8f777c5) の buildClassPackage の出力。教材の無い配布物は 1 バイトも変えない (受け入れ条件 2)
  const BEFORE_1256 = [
    '{',
    '  "schema": "tcclass/1",',
    '  "classId": "c",',
    '  "allowed": {',
    '    "languages": [',
    '      "c"',
    '    ]',
    '  },',
    '  "policy": {',
    '    "screenshots": true,',
    '    "fullscreenTracking": true,',
    '    "preExportBestEffort": true',
    '  },',
    '  "bundle": {',
    '    "problems": [',
    '      {',
    '        "problemId": "合計",',
    '        "statement": "# 合計\\n"',
    '      }',
    '    ],',
    '    "schema": "tcexam-exam/1"',
    '  }',
    '}',
  ].join('\n');
  const POLICY = { screenshots: true, fullscreenTracking: true, preExportBestEffort: true };

  it('writes exactly the bytes it wrote before materials existed when there are none', () => {
    const problems = [{ problemId: '合計', statement: '# 合計\n' }];
    expect([
      buildClassPackage({ classId: 'c', problems, languages: ['c'], policy: POLICY }),
      buildClassPackage({ classId: 'c', problems, languages: ['c'], policy: POLICY, materials: [] }),
    ]).toEqual([BEFORE_1256, BEFORE_1256]);
  });

  it('writes a tcclass/2 whose materials read back to the same bytes', () => {
    const out = buildClassPackage({
      classId: 'x',
      problems: sampleProblems(),
      languages: ['c'],
      materials: [{ problemId: 'p1', path: 'input.txt', bytes: INPUT }],
    });
    const read = readClassPackage(JSON.parse(out));
    expect(read.ok && read.package.schema === 'tcclass/2' && read.package.materials.map((m) => m.bytes)).toEqual([
      INPUT,
    ]);
  });

  it('refuses materials on a problem whose language is not C or C++', () => {
    const problems: ExamBundleProblem[] = [
      { problemId: 'p1', statement: 'x', starter: { filename: 'p1.py', language: 'python', content: 'print()\n' } },
    ];
    expect(() =>
      buildClassPackage({
        classId: 'x',
        problems,
        languages: ['python'],
        materials: [{ problemId: 'p1', path: 'input.txt', bytes: INPUT }],
      })
    ).toThrow(/language "python"/);
  });

  it('decides the language of a problem without starter code by the first allowed language', () => {
    const write = (languages: string[]) =>
      buildClassPackage({
        classId: 'x',
        problems: [{ problemId: 'p2', statement: 'x' }],
        languages,
        materials: [{ problemId: 'p2', path: 'input.txt', bytes: INPUT }],
      });
    expect(() => write(['python', 'c'])).toThrow();
    expect(JSON.parse(write(['cpp'])).schema).toBe('tcclass/2');
  });

  it('refuses a material that breaks the package rules', () => {
    expect(() =>
      buildClassPackage({
        classId: 'x',
        problems: sampleProblems(),
        languages: ['c'],
        materials: [{ problemId: 'p1', path: 'output/x.txt', bytes: INPUT }],
      })
    ).toThrow(ClassMaterialsError);
  });
});
