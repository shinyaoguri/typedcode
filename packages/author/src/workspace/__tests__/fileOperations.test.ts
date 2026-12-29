/**
 * 教材フォルダのファイルの改名・削除・要素の取り外しと、その取り消し (#1508)。fake のフォルダを本物の `MaterialFolder` と
 * `AuthorWorkspace` で包んで回し、フォルダに残るファイルと、定義の参照の両方を見る。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { AuthorWorkspace, type WorkspaceChange, type WorkspaceOpResult } from '../authorWorkspace.js';
import { parseExamDefinition, parseProblemDefinition } from '../definitions.js';
import { MaterialFolder } from '../materialFolder.js';
import { usersOf } from '../references.js';
import { FakeFileSystem } from './fakeDirectoryHandle.js';

const FILES: Record<string, string> = {
  '最大値.problem.yaml':
    'format: tc-problem/1\nid: 最大値\nstatement: 最大値.md\nhints:\n  - 共通.md # 使い回す\nsolutions: [最大値-解答.c]\n',
  '最大値.md': '# 最大値\n',
  '最大値-解答.c': 'int main(void) { return 0; }\n',
  '過去問/探索.problem.yaml':
    'format: tc-problem/1\nid: 探索\ntitle: 線形探索\nstatement: ../共通.md\nstarter: 探索.py\n',
  '共通.md': '# 共通\n',
  '中間.exam.yaml':
    'format: tc-exam/1\nexamId: m\nkind: exam\nlanguages: [c]\nproblems:\n  - 最大値.problem.yaml # 1 問目\n  - 過去問/探索.problem.yaml\n',
};

let fs: FakeFileSystem;
let workspace: AuthorWorkspace;
let changes: WorkspaceChange[];

beforeEach(async () => {
  fs = new FakeFileSystem('教材', FILES);
  workspace = new AuthorWorkspace(new MaterialFolder(fs.root()));
  await workspace.refresh();
  changes = [];
  workspace.onChange((change) => changes.push(change));
});

function problem(path: string) {
  const parsed = parseProblemDefinition(fs.readFile(path) ?? '');
  if (!parsed.ok) throw new Error(`unreadable definition: ${path}`);
  return parsed.value;
}

function examProblems(path = '中間.exam.yaml'): string[] {
  const parsed = parseExamDefinition(fs.readFile(path) ?? '');
  if (!parsed.ok) throw new Error(`unreadable exam: ${path}`);
  return parsed.value.problems;
}

function errorOf(result: WorkspaceOpResult) {
  return result.ok ? null : result.error;
}

describe('setTitle', () => {
  it('writes only the title and keeps the id', async () => {
    await workspace.setTitle('最大値.problem.yaml', ' 配列の最大値 ');
    expect(problem('最大値.problem.yaml')).toMatchObject({ id: '最大値', title: '配列の最大値' });
  });

  it('removes the title when it is cleared', async () => {
    await workspace.setTitle('過去問/探索.problem.yaml', '  ');
    expect(problem('過去問/探索.problem.yaml').title).toBeUndefined();
  });

  it('refuses while the definition has unsaved edits', async () => {
    await workspace.open('最大値.problem.yaml');
    workspace.setText('最大値.problem.yaml', `${FILES['最大値.problem.yaml']}# memo\n`);
    expect(errorOf(await workspace.setTitle('最大値.problem.yaml', 'x'))?.kind).toBe('definition-dirty');
  });
});

describe('renameFile', () => {
  it('renames a problem definition and follows it in the exam, keeping the comment of that line', async () => {
    const result = await workspace.renameFile('最大値.problem.yaml', '配列の最大値.problem.yaml');
    expect(result).toEqual({ ok: true, path: '配列の最大値.problem.yaml' });
    expect(examProblems()).toEqual(['配列の最大値.problem.yaml', '過去問/探索.problem.yaml']);
    expect(fs.readFile('中間.exam.yaml')).toContain('配列の最大値.problem.yaml # 1 問目');
    expect(fs.readFile('配列の最大値.problem.yaml')).toBe(FILES['最大値.problem.yaml']);
    expect(fs.readFile('最大値.problem.yaml')).toBeUndefined();
  });

  it('follows a file shared by problems in different folders', async () => {
    await workspace.renameFile('共通.md', '共通の説明.md');
    expect(problem('最大値.problem.yaml').hints).toEqual(['共通の説明.md']);
    expect(problem('過去問/探索.problem.yaml').statement).toBe('../共通の説明.md');
  });

  it('puts the definition suffix back when it was typed away', async () => {
    expect(await workspace.renameFile('中間.exam.yaml', '期末')).toEqual({ ok: true, path: '期末.exam.yaml' });
  });

  it.each([
    ['共通.md', 'exists'],
    ['a/b.md', 'invalid-name'],
    ['', 'invalid-name'],
    ['.hidden.md', 'invalid-name'],
  ])('refuses %j (%s) and writes nothing', async (name, kind) => {
    const before = fs.snapshot();
    expect(errorOf(await workspace.renameFile('最大値.md', name))?.kind).toBe(kind);
    expect(fs.snapshot()).toEqual(before);
  });

  it('carries the unsaved edits of an open file to its new name', async () => {
    await workspace.open('最大値.md');
    workspace.setText('最大値.md', '# 手元\n');
    await workspace.renameFile('最大値.md', '本文.md');
    expect(workspace.document('本文.md')).toMatchObject({ text: '# 手元\n', savedText: '# 最大値\n', dirty: true });
    expect(workspace.document('最大値.md')).toBeUndefined();
    expect(changes).toContainEqual({ kind: 'moved', from: '最大値.md', to: '本文.md' });
    expect((await workspace.save('本文.md')).status).toBe('saved');
  });

  it('refuses when an unsaved file was also changed outside', async () => {
    await workspace.open('最大値.md');
    workspace.setText('最大値.md', '# 手元\n');
    fs.writeExternally('最大値.md', '# 外\n');
    expect(errorOf(await workspace.renameFile('最大値.md', '本文.md'))?.kind).toBe('changed-outside');
    expect(fs.readFile('最大値.md')).toBe('# 外\n');
  });

  it('refuses when a definition to rewrite has unsaved edits', async () => {
    await workspace.open('中間.exam.yaml');
    workspace.setText('中間.exam.yaml', `${FILES['中間.exam.yaml']}# memo\n`);
    const before = fs.snapshot();
    expect(errorOf(await workspace.renameFile('最大値.problem.yaml', 'x'))).toEqual({
      kind: 'definition-dirty',
      path: '中間.exam.yaml',
    });
    expect(fs.snapshot()).toEqual(before);
  });

  it('refuses when only the unsaved text of a definition uses the file', async () => {
    fs.writeExternally('メモ.md', '');
    await workspace.open('最大値.problem.yaml');
    workspace.setText('最大値.problem.yaml', `${FILES['最大値.problem.yaml']}starter: メモ.md\n`);
    expect(errorOf(await workspace.renameFile('メモ.md', 'x.md'))?.kind).toBe('definition-dirty');
  });

  it('updates an open, unedited definition in place', async () => {
    await workspace.open('中間.exam.yaml');
    await workspace.renameFile('最大値.problem.yaml', 'x');
    expect(workspace.document('中間.exam.yaml')).toMatchObject({ dirty: false, text: fs.readFile('中間.exam.yaml') });
  });

  it.each([
    ['the new file', '共通の説明.md'],
    ['the first definition', '最大値.problem.yaml'],
    ['the second definition', '過去問/探索.problem.yaml'],
  ])('leaves every file as it was when writing %s fails', async (_label, failing) => {
    const before = fs.snapshot();
    fs.failWrites = (path, stage) => (path === failing && stage === 'close' ? new Error('disk full') : undefined);
    expect(errorOf(await workspace.renameFile('共通.md', '共通の説明.md'))?.kind).toBe('write-failed');
    expect(fs.snapshot()).toEqual(before);
    expect(workspace.index.files).toContain('共通.md');
  });

  it('keeps both files and says so when the old one cannot be removed', async () => {
    fs.failRemoves = () => new Error('locked');
    expect(errorOf(await workspace.renameFile('最大値.md', '本文.md'))).toMatchObject({
      kind: 'old-remains',
      path: '最大値.md',
      to: '本文.md',
    });
    expect(problem('最大値.problem.yaml').statement).toBe('本文.md');
    expect(fs.readFile('本文.md')).toBe(fs.readFile('最大値.md'));
  });

  it('copies bytes that are not text as they are', async () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0x00, 0x80]);
    fs.writeExternally('data.bin', bytes);
    await workspace.renameFile('data.bin', 'data2.bin');
    expect(fs.readBytes('data2.bin')).toEqual(bytes);
  });
});

describe('moveFiles', () => {
  it('rewrites the references of a definition moved to another folder', async () => {
    await workspace.moveFiles([{ from: '最大値.problem.yaml', to: '過去問/最大値.problem.yaml' }]);
    expect(problem('過去問/最大値.problem.yaml')).toMatchObject({
      statement: '../最大値.md',
      hints: ['../共通.md'],
      solutions: ['../最大値-解答.c'],
    });
    expect(examProblems()).toEqual(['過去問/最大値.problem.yaml', '過去問/探索.problem.yaml']);
  });

  it('keeps references between files moved together', async () => {
    await workspace.moveFiles(
      ['最大値.problem.yaml', '最大値.md', '最大値-解答.c'].map((from) => ({ from, to: `新/${from}` }))
    );
    expect(problem('新/最大値.problem.yaml')).toMatchObject({ statement: '最大値.md', solutions: ['最大値-解答.c'] });
  });
});

describe('deleting', () => {
  it('names the other definitions that use a file', () => {
    expect(usersOf(workspace.index, '共通.md').map(({ kind, name }) => [kind, name])).toEqual([
      ['problem', '最大値'],
      ['problem', '線形探索'],
    ]);
    expect(usersOf(workspace.index, '過去問/探索.problem.yaml')).toEqual([
      { kind: 'exam', path: '中間.exam.yaml', name: '中間.exam.yaml' },
    ]);
  });

  it('deletes files, reports the open ones, and puts them back', async () => {
    const before = fs.snapshot();
    await workspace.open('最大値.md');
    expect((await workspace.deleteEntries(['最大値.problem.yaml', '最大値.md'])).ok).toBe(true);
    expect(workspace.index.files).not.toContain('最大値.md');
    expect(workspace.document('最大値.md')).toBeUndefined();
    expect(changes).toContainEqual({ kind: 'removed', path: '最大値.md' });

    expect((await workspace.undo()).ok).toBe(true);
    expect(fs.snapshot()).toEqual(before);
    expect(workspace.canUndo).toBe(false);
  });

  it('takes a part out of its own problem when its file is deleted, and undoes both', async () => {
    const before = fs.snapshot();
    const part = { problem: '最大値.problem.yaml', role: 'solution', reference: '最大値-解答.c' } as const;
    await workspace.deleteEntries(['最大値-解答.c'], [part]);
    expect(problem('最大値.problem.yaml').solutions).toEqual([]);
    expect(fs.readFile('最大値-解答.c')).toBeUndefined();
    await workspace.undo();
    expect(fs.snapshot()).toEqual(before);
  });

  it('keeps the rest and what was deleted when a later file cannot be removed', async () => {
    const before = fs.snapshot();
    fs.failRemoves = (path) => (path === '最大値.md' ? new Error('locked') : undefined);
    expect(errorOf(await workspace.deleteEntries(['最大値.problem.yaml', '最大値.md']))?.kind).toBe('delete-failed');
    await workspace.undo();
    expect(fs.snapshot()).toEqual(before);
  });

  it('does not overwrite a file made since, and can be undone later', async () => {
    await workspace.deleteEntries(['共通.md']);
    fs.writeExternally('共通.md', '# 新しい\n');
    expect(errorOf(await workspace.undo())?.kind).toBe('exists');
    expect(fs.readFile('共通.md')).toBe('# 新しい\n');
    fs.deleteExternally('共通.md');
    expect((await workspace.undo()).ok).toBe(true);
    expect(fs.readFile('共通.md')).toBe('# 共通\n');
  });

  it('restores the file but not the reference when the definition was changed since', async () => {
    const part = { problem: '最大値.problem.yaml', role: 'solution', reference: '最大値-解答.c' } as const;
    await workspace.deleteEntries(['最大値-解答.c'], [part]);
    await workspace.setTitle('最大値.problem.yaml', '後から');
    expect(errorOf(await workspace.undo())?.kind).toBe('undo-reference');
    expect(fs.readFile('最大値-解答.c')).toBe(FILES['最大値-解答.c']);
    expect(problem('最大値.problem.yaml').title).toBe('後から');
  });

  it('says there is nothing to undo', async () => {
    expect(errorOf(await workspace.undo())?.kind).toBe('nothing-to-undo');
  });
});

describe('replacing text', () => {
  const toMax = (text: string) => ({ text: text.replaceAll('最大値', 'MAX'), count: text.split('最大値').length - 1 });
  const NAMES = ['最大値.md', '最大値-解答.c', '最大値.problem.yaml'];

  it('saves closed files and unedited documents, reloads the definitions, and undoes all of it at once', async () => {
    await workspace.open('最大値.md');
    const before = fs.snapshot();
    expect(await workspace.replaceText(NAMES, toMax)).toEqual({ files: 2, count: 4, unsaved: 0, error: null });
    expect(fs.readFile('最大値.md')).toBe('# MAX\n');
    expect(workspace.document('最大値.md')).toMatchObject({ text: '# MAX\n', dirty: false });
    expect(workspace.problem('最大値.problem.yaml')).toMatchObject({ definition: { id: 'MAX' } });

    expect(await workspace.undo()).toMatchObject({ ok: true, edited: 2 });
    expect(fs.snapshot()).toEqual(before);
    expect(workspace.document('最大値.md')).toMatchObject({ text: '# 最大値\n', dirty: false });
    expect(workspace.canUndo).toBe(false);
  });

  it('changes a document with unsaved edits only in the document', async () => {
    await workspace.open('最大値.md');
    workspace.setText('最大値.md', '最大値 編集中');
    expect(await workspace.replaceText(['最大値.md'], toMax)).toMatchObject({ files: 1, unsaved: 1 });
    expect(workspace.document('最大値.md')).toMatchObject({ text: 'MAX 編集中', dirty: true });
    expect(fs.readFile('最大値.md')).toBe(FILES['最大値.md']);
    await workspace.undo();
    expect(workspace.document('最大値.md')).toMatchObject({ text: '最大値 編集中', dirty: true });
    expect(fs.readFile('最大値.md')).toBe(FILES['最大値.md']);
  });

  it('works on what is in the file now, not on what was searched', async () => {
    await workspace.open('最大値.md');
    fs.writeExternally('最大値.md', '外で直した 最大値\n');
    fs.writeExternally('共通.md', '最大値 も\n');
    fs.deleteExternally('最大値-解答.c');
    expect(await workspace.replaceText(['最大値.md', '共通.md', '最大値-解答.c'], toMax)).toMatchObject({
      files: 2,
      error: null,
    });
    expect([fs.readFile('最大値.md'), fs.readFile('共通.md')]).toEqual(['外で直した MAX\n', 'MAX も\n']);
  });

  it('keeps the byte order mark of a closed file', async () => {
    fs.writeExternally('共通.md', '\uFEFF最大値\n');
    await workspace.replaceText(['共通.md'], toMax);
    expect(new TextDecoder('utf-8', { ignoreBOM: true }).decode(fs.readBytes('共通.md'))).toBe('\uFEFFMAX\n');
  });

  it('undoes the rest and names the files changed since', async () => {
    fs.writeExternally('共通.md', '最大値\n');
    await workspace.replaceText(['最大値.md', '共通.md'], toMax);
    fs.writeExternally('最大値.md', 'MAX と追記\n');
    expect(errorOf(await workspace.undo())).toEqual({ kind: 'undo-changed', paths: ['最大値.md'] });
    expect([fs.readFile('最大値.md'), fs.readFile('共通.md')]).toEqual(['MAX と追記\n', '最大値\n']);
  });

  it('stops at a file that cannot be written, and undoes what was written', async () => {
    fs.failWrites = (path) => (path === '最大値.problem.yaml' ? new Error('disk') : undefined);
    const result = await workspace.replaceText(NAMES, toMax);
    expect(result).toMatchObject({ files: 1, count: 1, error: { kind: 'write-failed' } });
    expect((await workspace.undo()).ok).toBe(true);
    expect(fs.readFile('最大値.md')).toBe(FILES['最大値.md']);
  });

  it('leaves nothing to undo when nothing matched', async () => {
    expect(await workspace.replaceText(['共通.md'], toMax)).toMatchObject({ files: 0, count: 0, error: null });
    expect(workspace.canUndo).toBe(false);
  });
});

describe('parts whose file is missing', () => {
  const starter = { problem: '過去問/探索.problem.yaml', role: 'starter', reference: '探索.py' } as const;

  it('detaches the reference', async () => {
    expect((await workspace.deleteEntries([], [starter])).ok).toBe(true);
    expect(problem(starter.problem).starter).toBeUndefined();
  });

  it('creates the file under the written name', async () => {
    expect(await workspace.createMissingPart(starter)).toEqual({ ok: true, path: '過去問/探索.py' });
    expect(fs.readFile('過去問/探索.py')).toBe('');
  });

  it('points the reference to another file', async () => {
    await workspace.replacePart(starter, '最大値-解答.c');
    expect(problem(starter.problem).starter).toBe('../最大値-解答.c');
  });

  it('can replace the statement but not detach it', async () => {
    const statement = { problem: starter.problem, role: 'statement', reference: '../共通.md' } as const;
    expect(errorOf(await workspace.deleteEntries([], [statement]))?.kind).toBe('unknown-part');
    await workspace.replacePart(statement, '最大値.md');
    expect(problem(starter.problem).statement).toBe('../最大値.md');
  });

  it('keeps the other entries of a list in order when one is replaced', async () => {
    const hint = { problem: '最大値.problem.yaml', role: 'hint', reference: '共通.md' } as const;
    await workspace.replacePart(hint, '最大値.md');
    expect(problem(hint.problem).hints).toEqual(['最大値.md']);
  });
});
