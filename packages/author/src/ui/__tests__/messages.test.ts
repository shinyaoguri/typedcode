import { afterEach, describe, expect, it } from 'vitest';
import { getI18n } from '../../i18n/index.js';
import type { WorkspaceOpError } from '../../workspace/authorWorkspace.js';
import type { WorkspaceIssue } from '../../workspace/examBundle.js';
import {
  describeOpError,
  describeRunMaterialsBlock,
  describeVerificationBlock,
  describeWorkspaceIssue,
} from '../messages.js';

/** 失敗の種類ごとに 1 つ。どれも文の中に名指しのパスか名前を持つ */
const OP_ERRORS: Array<[WorkspaceOpError, string]> = [
  [{ kind: 'invalid-name', name: 'a:b', rejection: { reason: 'character', detail: ':' } }, ':'],
  [{ kind: 'exists', path: 'a.md' }, 'a.md'],
  [{ kind: 'unknown-problem', path: 'a.problem.yaml' }, 'a.problem.yaml'],
  [{ kind: 'definition-dirty', path: 'a.problem.yaml' }, 'a.problem.yaml'],
  [{ kind: 'definition-invalid', path: 'a.problem.yaml', issues: [] }, 'a.problem.yaml'],
  [{ kind: 'missing-file', path: 'x.c' }, 'x.c'],
  [{ kind: 'read-failed', path: 'x.c', cause: new Error('boom') }, 'x.c'],
  [
    {
      kind: 'write-failed',
      result: { status: 'conflict', path: 'x.c', reason: 'modified', knownLastModified: 1, currentLastModified: 2 },
    },
    'x.c',
  ],
  [{ kind: 'write-failed', result: { status: 'failed', path: 'x.c', cause: new Error('disk full') } }, 'disk full'],
];

const ISSUES: Array<[WorkspaceIssue, string]> = [
  [{ kind: 'missing-file', problem: 'a.problem.yaml', path: 'a.md' }, 'a.md'],
  [
    {
      kind: 'invalid-reference',
      problem: 'a.problem.yaml',
      source: 'a.problem.yaml',
      reference: '../x',
      reason: 'outside-root',
    },
    '../x',
  ],
  [
    {
      kind: 'invalid-definition',
      problem: 'a.problem.yaml',
      path: 'a.problem.yaml',
      issues: [{ kind: 'missing-key', key: 'statement' }],
    },
    'statement',
  ],
  [{ kind: 'unreadable-file', problem: null, path: 'b.md', message: 'denied' }, 'b.md'],
  [{ kind: 'duplicate-problem-id', id: 'p1', problems: ['a.problem.yaml', 'b.problem.yaml'] }, 'b.problem.yaml'],
  [{ kind: 'duplicate-filename', filename: 'main.c', problems: ['a.problem.yaml', 'b.problem.yaml'] }, 'main.c'],
  [{ kind: 'materials-in-exam', problem: 'a.problem.yaml', references: ['input.txt'] }, 'input.txt'],
  [{ kind: 'materials-language', problem: 'a.problem.yaml', language: 'python' }, 'python'],
  [{ kind: 'invalid-material', problem: 'a.problem.yaml', reason: 'reserved-name', path: 'x/main.c' }, 'x/main.c'],
  [{ kind: 'invalid-material', problem: 'a.problem.yaml', reason: 'duplicate-path', path: 'b/A.txt' }, 'b/A.txt'],
  [{ kind: 'invalid-material', problem: 'a.problem.yaml', reason: 'materials-too-large', path: 'big.bin' }, '5 MiB'],
  [{ kind: 'invalid-material', problem: 'a.problem.yaml', reason: 'too-many-files' }, '32'],
  [{ kind: 'invalid-material', problem: 'a.problem.yaml', reason: 'invalid-character', path: 'a\u0007' }, 'a\u0007'],
];

/** 検証を始めなかった理由ごとに 1 つ (#799)。パスを持つものは文の中に名指しする */
const VERIFY_BLOCKS: Array<[Parameters<typeof describeVerificationBlock>[0], string]> = [
  [{ kind: 'problem-invalid', path: 'a.problem.yaml' }, 'a.problem.yaml'],
  [{ kind: 'no-solutions' }, ''],
  [{ kind: 'no-cases' }, ''],
  [{ kind: 'missing-file', path: 'x.c' }, 'x.c'],
  [{ kind: 'read-failed', path: 'x.c', cause: new Error('locked') }, 'x.c'],
  [{ kind: 'cases-invalid', path: 'a.cases.yaml', issues: [] }, 'a.cases.yaml'],
  [{ kind: 'empty-cases', path: 'a.cases.yaml' }, 'a.cases.yaml'],
  [{ kind: 'terminal-busy' }, ''],
  [{ kind: 'material-invalid', reason: 'output-conflict', path: 'output' }, 'output'],
];

/** ターミナルの実行で教材を渡せなかった理由 (#1256) */
const RUN_BLOCKS: Array<[Parameters<typeof describeRunMaterialsBlock>[0], string]> = [
  [{ kind: 'missing-file', path: 'input.txt' }, 'input.txt'],
  [{ kind: 'read-failed', path: 'input.txt', cause: new Error('locked') }, 'input.txt'],
  [{ kind: 'material-invalid', reason: 'reserved-name', path: 'main.c' }, 'main.c'],
];

afterEach(() => {
  getI18n().setLocale('ja');
});

describe.each(['ja', 'en'] as const)('author messages (%s)', (locale) => {
  it.each(OP_ERRORS)('describes the operation error %j with a translated sentence naming it', (error, named) => {
    getI18n().setLocale(locale);
    const text = describeOpError(error);
    expect([text.startsWith('author.'), text.includes(named)]).toEqual([false, true]);
  });

  it.each(ISSUES)('describes the export issue %j with a translated sentence naming it', (issue, named) => {
    getI18n().setLocale(locale);
    const text = describeWorkspaceIssue(issue);
    expect([text.startsWith('author.'), text.includes(named)]).toEqual([false, true]);
  });

  it.each(RUN_BLOCKS)('describes the run block %j with a translated sentence naming it', (reason, named) => {
    getI18n().setLocale(locale);
    const text = describeRunMaterialsBlock(reason);
    expect([text.startsWith('author.'), text.includes('author.'), text.includes(named)]).toEqual([false, false, true]);
  });

  it.each(VERIFY_BLOCKS)(
    'describes the verification block %j with a translated sentence naming it',
    (reason, named) => {
      getI18n().setLocale(locale);
      const text = describeVerificationBlock(reason);
      expect([text.startsWith('author.'), text.includes(named)]).toEqual([false, true]);
    }
  );
});
