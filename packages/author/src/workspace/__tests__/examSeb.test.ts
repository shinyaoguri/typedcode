// @vitest-environment happy-dom
/**
 * 試験定義が指す Safe Exam Browser の設定ファイル (`seb`。ADR-1605): 書き出しの Config Key と書き出さない理由、索引と
 * 画面に出す状態、改名・移動・複製での参照。`.seb` の中身の読み方は `seb/__tests__` が見る。
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { MOODLE_SETTINGS, sebText } from '../../seb/__tests__/sebText.js';
import { WorkspaceChecks } from '../../verification/workspaceChecks.js';
import { AuthorWorkspace } from '../authorWorkspace.js';
import { type ExamDefinition, parseExamDefinition } from '../definitions.js';
import { buildExamBundleProblems } from '../examBundle.js';
import { applyExamFormOp } from '../examForm.js';
import { examSeb } from '../examSeb.js';
import { MaterialFolder } from '../materialFolder.js';
import { usersOf } from '../references.js';
import { FakeFileSystem } from './fakeDirectoryHandle.js';
import { memoryReader } from './memoryReader.js';

const FIXTURE = new Uint8Array(
  readFileSync(join(import.meta.dirname, '../../seb/__tests__/fixtures/local-exam-capture.seb'))
);
const FIXTURE_KEY = 'ca3ea64236ffac923f664f6fd971c0d4680ca5571a152072d6b8e296d8fed97f';
const EDITOR = 'https://typedcode.example';

const EXAM = '試験/中間.exam.yaml';
const exam = (seb: string | null, kind = 'exam') =>
  `format: tc-exam/3\nexamId: m\nkind: ${kind}\nlanguages: [c]\nproblems: [../最大値.problem.yaml]\n${seb === null ? '' : `seb: ${seb} # 小テストから\n`}`;
const files = (seb: string | null, rest: Record<string, string | Uint8Array> = {}, kind = 'exam') => ({
  '最大値.problem.yaml': 'format: tc-problem/1\nid: 最大値\nstatement: 最大値.md\n',
  '最大値.md': '# 最大値\n',
  [EXAM]: exam(seb, kind),
  '設定/quiz.seb': FIXTURE,
  ...rest,
});
const REFERENCE = '../設定/quiz.seb';

async function open(content: Record<string, string | Uint8Array>) {
  const fs = new FakeFileSystem('教材', content);
  const workspace = new AuthorWorkspace(new MaterialFolder(fs.root()));
  await workspace.refresh();
  const seb = (path = EXAM) => {
    const parsed = parseExamDefinition(fs.readFile(path) ?? '');
    return parsed.ok ? parsed.value.seb : parsed.issues;
  };
  const state = (path = EXAM) => {
    const found = workspace.currentExam(path);
    if (found?.status !== 'ok') throw new Error('unreadable exam');
    return examSeb(path, found.definition, workspace.index, EDITOR);
  };
  return { fs, workspace, seb, state };
}

describe('building an exam that names a .seb file', () => {
  const build = (content: Record<string, string | Uint8Array>, unreadable: readonly string[] = []) =>
    buildExamBundleProblems(EXAM, memoryReader(content, unreadable));
  const issuesOf = async (content: Record<string, string | Uint8Array>, unreadable: readonly string[] = []) => {
    const result = await build(content, unreadable);
    return result.ok ? [] : result.issues;
  };
  const base = { problem: null, setting: 'seb' };
  const path = '設定/quiz.seb';

  it.each([
    ['the Config Key of the file', REFERENCE, FIXTURE_KEY],
    ['no key when none is named', null, null],
  ])('returns %s', async (_name, reference, expected) => {
    const result = await build(files(reference));
    expect(result.ok && result.sebConfigKey).toBe(expected);
  });

  it('reads the file named by a class the same way (#1051)', async () => {
    const result = await build(files(REFERENCE, {}, 'class'));
    expect(result.ok && result.sebConfigKey).toBe(FIXTURE_KEY);
    const missing = files('../無い.seb', {}, 'class');
    expect(await issuesOf(missing)).toEqual([{ ...base, kind: 'missing-file', path: '無い.seb' }]);
  });

  it('stops at a missing file', async () => {
    expect(await issuesOf(files('../無い.seb'))).toEqual([{ ...base, kind: 'missing-file', path: '無い.seb' }]);
  });

  it('stops at a reference that leaves the folder', async () => {
    const reference = '../../外.seb';
    expect(await issuesOf(files(reference))).toEqual([
      { ...base, kind: 'invalid-reference', source: EXAM, reference, reason: 'outside-root' },
    ]);
  });

  it.each([
    ['encrypted', 'pswd…', { kind: 'encrypted', scheme: 'password' }],
    ['broken', new Uint8Array(gzipSync(FIXTURE)).slice(0, 40), { kind: 'broken', part: 'gzip' }],
    ['not a .seb file', 'hello', { kind: 'not-seb' }],
  ])('stops at a file that is %s', async (_name, content, reason) => {
    expect(await issuesOf(files(REFERENCE, { [path]: content }))).toEqual([
      { ...base, kind: 'invalid-seb', path, reason },
    ]);
  });

  it('stops at a file that cannot be read', async () => {
    expect(await issuesOf(files(REFERENCE), [path])).toEqual([
      { ...base, kind: 'unreadable-file', path, message: `cannot read ${path}` },
    ]);
  });
});

describe('the .seb file of an exam in the opened folder', () => {
  it('passes the Config Key on to the export', async () => {
    const { workspace } = await open(files(REFERENCE));
    expect(await workspace.buildExamBundle(EXAM)).toMatchObject({ status: 'ok', sebConfigKey: FIXTURE_KEY });
  });

  it('gives the key, the start URL host and the warnings of the chosen file', async () => {
    const { state } = await open(files(REFERENCE));
    expect(state()).toEqual({
      state: 'ok',
      path: '設定/quiz.seb',
      configKey: FIXTURE_KEY,
      startHost: 'localhost:8090',
      warnings: [{ kind: 'screen-capture' }],
    });
  });

  it.each<[string, Pick<ExamDefinition, 'kind' | 'seb'>, unknown]>([
    ['nothing is named', { kind: 'exam' }, { state: 'none' }],
    ['the file is missing', { kind: 'exam', seb: '../無い.seb' }, { state: 'missing', reference: '../無い.seb' }],
    ['the reference cannot be used', { kind: 'exam', seb: '/x.seb' }, { state: 'missing', reference: '/x.seb' }],
    [
      'the file is not a .seb file',
      { kind: 'exam', seb: '../最大値.md' },
      { state: 'invalid', path: '最大値.md', error: { kind: 'not-seb' } },
    ],
    [
      'the file is encrypted',
      { kind: 'exam', seb: '暗号.seb' },
      { state: 'invalid', path: '試験/暗号.seb', error: { kind: 'encrypted', scheme: 'password' } },
    ],
  ])('says what is chosen when %s', async (_name, definition, expected) => {
    const { workspace } = await open(files(null, { '試験/暗号.seb': 'pswd…' }));
    expect(examSeb(EXAM, { languages: ['c'], ...definition }, workspace.index, EDITOR)).toEqual(expected);
  });

  it('finds .seb files whatever the case of the extension', async () => {
    const { workspace } = await open(files(null, { 'QUIZ.SEB': FIXTURE }));
    expect(workspace.index.sebFiles.map(({ path, status }) => [path, status])).toEqual([
      ['QUIZ.SEB', 'ok'],
      ['設定/quiz.seb', 'ok'],
    ]);
  });

  it('notifies the index when a .seb file was replaced under the same name', async () => {
    const { fs, workspace, state } = await open(files(REFERENCE));
    const changes: string[] = [];
    workspace.onChange(({ kind }) => changes.push(kind));
    await workspace.refresh();
    fs.writeExternally('設定/quiz.seb', sebText(MOODLE_SETTINGS));
    await workspace.refresh();
    expect([changes, state()]).toMatchObject([['index'], { state: 'ok', startHost: 'moodle.example.ac.jp' }]);
  });

  it('drops the reason not to export once the .seb file is replaced with one that works', async () => {
    const { fs, workspace } = await open(files(REFERENCE, { '設定/quiz.seb': 'pswd…' }));
    const checks = new WorkspaceChecks(workspace);
    await checks.sync();
    const before = checks.examFindings(EXAM).map(({ issue }) => issue.kind);
    fs.writeExternally('設定/quiz.seb', FIXTURE);
    await workspace.refresh();
    await vi.waitFor(() => expect(checks.examFindings(EXAM)).toEqual([]));
    expect(before).toEqual(['invalid-seb']);
  });
});

describe('references to a .seb file', () => {
  it('follows a renamed file and keeps the comment of the line', async () => {
    const { fs, workspace, seb } = await open(files(REFERENCE));
    await workspace.renameFile('設定/quiz.seb', '期末.seb');
    expect([seb(), fs.readFile(EXAM)?.includes('期末.seb # 小テストから')]).toEqual(['../設定/期末.seb', true]);
  });

  it('follows a moved file', async () => {
    const { workspace, seb } = await open(files(REFERENCE));
    await workspace.moveInto(['設定/quiz.seb'], '試験');
    expect(seb()).toBe('quiz.seb');
  });

  it('still reaches the file after the exam itself moved', async () => {
    const { workspace, seb } = await open(files(REFERENCE));
    await workspace.moveInto([EXAM], '');
    expect(seb('中間.exam.yaml')).toBe('設定/quiz.seb');
  });

  it('a copied exam names the original file from its new folder', async () => {
    const { workspace, seb } = await open(files(REFERENCE));
    await workspace.copyInto([EXAM], '');
    expect(seb('中間.exam.yaml')).toBe('設定/quiz.seb');
  });

  it('a copied folder names the copied file', async () => {
    const { workspace, seb } = await open(files('quiz.seb', { '試験/quiz.seb': FIXTURE }));
    await workspace.copyInto(['試験'], '');
    expect(seb('試験 copy/中間.exam.yaml')).toBe('quiz.seb');
  });

  it('lists the exam as a user of the file', async () => {
    const { workspace } = await open(files(REFERENCE));
    expect(usersOf(workspace.index, '設定/quiz.seb')).toEqual([{ kind: 'exam', path: EXAM, name: '中間.exam.yaml' }]);
  });

  it('writes the chosen file relative to the exam and removes the key when none is chosen', () => {
    const chosen = applyExamFormOp(EXAM, exam(null), { kind: 'set-seb', path: '設定/quiz.seb' });
    if (!chosen.ok) throw new Error(JSON.stringify(chosen.error));
    const removed = applyExamFormOp(EXAM, chosen.text, { kind: 'set-seb', path: null });
    expect([chosen.text, removed.ok && removed.text]).toEqual([`${exam(null)}seb: ${REFERENCE}\n`, exam(null)]);
  });
});
