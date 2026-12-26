/** 教材に足りないもの・読めないものの判定 (#1444) と、重なりの除き方、選んだときに開くファイル */

import { describe, expect, it } from 'vitest';
import type { IndexedExam, IndexedProblem } from '../../workspace/authorWorkspace.js';
import {
  examFindings,
  type Finding,
  findingFile,
  findingSeverity,
  problemFindings,
  uniqueFindings,
} from '../problemFindings.js';

const PATH = 'max.problem.yaml';
const part = (role: string, path: string | null, exists = true, over: object = {}) => ({
  role,
  reference: path ?? 'bad',
  path,
  exists,
  ...over,
});
function problem(parts: object[]): IndexedProblem {
  return {
    path: PATH,
    status: 'ok',
    definition: { id: 'max', cases: 'max.cases.yaml' },
    parts,
  } as unknown as IndexedProblem;
}
const FULL = [part('statement', 'max.md'), part('solution', 'max.c'), part('cases', 'max.cases.yaml')];
const CASES = 'format: tc-cases/1\ncases:\n  - { name: a, stdin: x, stdout: y }\n';
const kinds = (findings: Finding[]) => findings.map(({ issue }) => issue.kind);

describe('problemFindings', () => {
  it('a complete problem has no findings', () => {
    expect(problemFindings(problem(FULL), CASES)).toEqual([]);
  });

  it.each([
    ['no solution', FULL.filter(({ role }) => role !== 'solution'), CASES, ['no-solutions']],
    ['no case file', FULL.slice(0, 2), undefined, ['no-cases']],
    ['an empty case file', FULL, 'format: tc-cases/1\ncases: []\n', ['empty-cases']],
    ['an unreadable case file', FULL, 'cases: [', ['invalid-definition']],
    ['a case file that has not been read yet', FULL, undefined, []],
    ['a missing hint', [...FULL, part('hint', 'gone.md', false)], CASES, ['missing-file']],
    [
      'a reference that leaves the folder',
      [...FULL, part('hint', null, false, { rejection: 'outside-root' })],
      CASES,
      ['invalid-reference'],
    ],
  ])('finds %s', (_name, parts, casesText, expected) => {
    expect(kinds(problemFindings(problem(parts), casesText))).toEqual(expected);
  });

  it('an unreadable definition is the only finding, because nothing else can be known', () => {
    const invalid = { path: PATH, status: 'invalid', issues: [] } as unknown as IndexedProblem;
    expect(kinds(problemFindings(invalid, undefined))).toEqual(['invalid-definition']);
  });

  it('missing files are errors and missing cases are only a warning', () => {
    const findings = problemFindings(
      problem([part('statement', 'gone.md', false), part('solution', 'max.c')]),
      undefined
    );
    expect(findings.map(findingSeverity)).toEqual(['error', 'warning']);
  });
});

describe('examFindings', () => {
  it('reports an unreadable exam definition without a problem', () => {
    const exam = { path: 'a.exam.yaml', status: 'unreadable', message: 'x' } as unknown as IndexedExam;
    expect(examFindings(exam).map(({ problem: p, issue }) => [p, issue.kind])).toEqual([[null, 'unreadable-file']]);
  });
});

describe('uniqueFindings', () => {
  const finding = (over: Partial<Finding>): Finding => ({
    problem: PATH,
    source: PATH,
    issue: { kind: 'missing-file', problem: PATH, path: 'gone.md' },
    ...over,
  });

  it('keeps the first of the same reason found from the problem and from an exam', () => {
    const own = finding({});
    expect(uniqueFindings([own, finding({ source: 'a.exam.yaml' })])).toEqual([own]);
  });

  it('keeps the same gap of two problems', () => {
    const gap = (path: string) => finding({ problem: path, source: path, issue: { kind: 'no-cases' } });
    expect(uniqueFindings([gap('a'), gap('b')])).toHaveLength(2);
  });

  it('keeps two duplicate ids that differ', () => {
    const duplicate = (id: string) =>
      finding({ problem: null, issue: { kind: 'duplicate-problem-id', id, problems: ['a', 'b'] } });
    expect(uniqueFindings([duplicate('x'), duplicate('y')])).toHaveLength(2);
  });
});

describe('findingFile', () => {
  const issue = { kind: 'missing-file', problem: PATH, path: 'max.md' } as const;

  it.each([
    ['the file of the reason when it exists', ['max.md', PATH], 'max.md'],
    ['the problem definition when the file is gone', [PATH], PATH],
    ['the definition where it was found when neither exists', [], 'a.exam.yaml'],
  ])('is %s', (_name, files, expected) => {
    expect(findingFile({ problem: PATH, source: 'a.exam.yaml', issue }, (path) => files.includes(path))).toBe(expected);
  });
});
