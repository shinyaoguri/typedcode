/** 試験定義を書き出せない理由の並べ方と、直す場所 (ADR-1445)。判定そのものは各モジュールのテストが見る。 */

import { describe, expect, it } from 'vitest';
import type { Finding } from '../../verification/problemFindings.js';
import type { IndexedExam } from '../authorWorkspace.js';
import type { ExamDefinition } from '../definitions.js';
import { type ExportReasonInputs, exportReasons } from '../exportReasons.js';

const PATH = '中間.exam.yaml';
const DEFINITION: ExamDefinition = { examId: 'm', kind: 'exam', languages: ['c'], problems: ['a.problem.yaml'] };
const NOTHING: ExportReasonInputs = { unsaved: [], findings: [], format: 'exam-package@2', exists: () => true };

const exam = (patch: Partial<ExamDefinition> = {}): IndexedExam => ({
  status: 'ok',
  path: PATH,
  definition: { ...DEFINITION, ...patch },
});
const summary = (entry: IndexedExam, inputs: Partial<ExportReasonInputs> = {}) =>
  exportReasons(entry, { ...NOTHING, ...inputs }).map(({ kind, target }) => [kind, target]);

describe('exportReasons', () => {
  it('gives no reason for a saved exam that can be exported', () => {
    expect(summary(exam())).toEqual([]);
  });

  it('points every unsaved file at itself', () => {
    expect(summary(exam(), { unsaved: ['a.md', PATH] })).toEqual([
      ['dirty', { path: 'a.md' }],
      ['dirty', { path: PATH }],
    ]);
  });

  it.each([
    [{ problems: [] }, 'empty', 'problems'],
    [{ languages: [] }, 'no-languages', 'basic'],
    [{ kind: 'class' }, 'no-policy', 'policy'],
    [{ variant: 'A/B' }, 'invalid-variant', 'variant'],
  ] satisfies [Partial<ExamDefinition>, string, string][])(
    'points %j at the section of the settings that fixes it',
    (patch, kind, section) => {
      expect(summary(exam(patch))).toEqual([[kind, { path: PATH, section }]]);
    }
  );

  it('gives only the reading error for an unreadable exam definition', () => {
    const reasons = exportReasons(
      { status: 'invalid', path: PATH, issues: [{ kind: 'missing-key', key: 'kind' }] },
      NOTHING
    );
    expect(reasons.map((reason) => [reason.kind === 'finding' && reason.finding.issue.kind, reason.target])).toEqual([
      ['invalid-definition', { path: PATH }],
    ]);
  });

  it('points a missing file at the definition of its problem', () => {
    const missing: Finding = {
      problem: 'a.problem.yaml',
      source: PATH,
      issue: { kind: 'missing-file', problem: 'a.problem.yaml', path: 'a.md' },
    };
    expect(summary(exam(), { findings: [missing], exists: (path) => path !== 'a.md' })).toEqual([
      ['finding', { path: 'a.problem.yaml' }],
    ]);
  });

  it('points a reason of the exam itself at the list of problems in the settings', () => {
    const duplicate: Finding = {
      problem: null,
      source: PATH,
      issue: { kind: 'duplicate-problem-id', id: 'a', problems: ['a.problem.yaml', 'b.problem.yaml'] },
    };
    expect(summary(exam(), { findings: [duplicate] })).toEqual([['finding', { path: PATH, section: 'problems' }]]);
  });

  it('points a .seb file that cannot be used at its section of the settings, not at the file', () => {
    const encrypted: Finding = {
      problem: null,
      source: PATH,
      issue: {
        kind: 'invalid-seb',
        problem: null,
        setting: 'seb',
        path: 'quiz.seb',
        reason: { kind: 'encrypted', scheme: 'password' },
      },
    };
    expect(summary(exam(), { findings: [encrypted] })).toEqual([['finding', { path: PATH, section: 'seb' }]]);
  });
});
