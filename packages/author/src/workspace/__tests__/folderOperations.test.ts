/**
 * 教材フォルダの中でのフォルダの操作・移動・複製・取り込み (#1509)。fake のフォルダを本物の `MaterialFolder` と
 * `AuthorWorkspace` で包んで回し、残るファイルと、定義の参照の両方を見る。ファイル 1 つの改名と削除は fileOperations.test.ts。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { AuthorWorkspace, NotTextError, type WorkspaceOpResult } from '../authorWorkspace.js';
import { splitStem } from '../copyInto.js';
import { MaterialFolder } from '../materialFolder.js';
import { FakeFileSystem } from './fakeDirectoryHandle.js';

const PROBLEM = '1回/最大値.problem.yaml';
const FILES: Record<string, string> = {
  [PROBLEM]:
    'format: tc-problem/1\nid: 最大値\ntitle: 最大値\nstatement: 最大値.md\nstarter: ../util.h\nhints: [共用.md]\nsolutions: [最大値-解答.c]\n',
  '1回/最大値.md': '# 最大値\n',
  '1回/最大値-解答.c': 'int main(void) { return 0; }\n',
  '1回/共用.md': '共用\n',
  '1回/合計.problem.yaml': 'format: tc-problem/1\nid: goukei\nstatement: 共用.md\n',
  '2回/メモ.txt': 'memo\n',
  'util.h': '#define N 10\n',
  '中間.exam.yaml': `format: tc-exam/1\nexamId: 中間\nkind: exam\nlanguages: [c]\nproblems: [${PROBLEM}]\n`,
};

let fs: FakeFileSystem;
let workspace: AuthorWorkspace;

beforeEach(async () => {
  fs = new FakeFileSystem('教材', FILES);
  workspace = new AuthorWorkspace(new MaterialFolder(fs.root()));
  await workspace.refresh();
});

const errorOf = (result: WorkspaceOpResult) => (result.ok ? null : result.error);
const bytes = (text: string) => new TextEncoder().encode(text);
/** 失敗しても、フォルダの中身が始めのままなこと */
const expectUntouched = () => expect(fs.snapshot()).toEqual(new FakeFileSystem('教材', FILES).snapshot());

describe('moveInto', () => {
  it('moves a problem with the files only it uses, and rewrites its own references and the exam', async () => {
    expect(await workspace.moveInto([PROBLEM], '')).toEqual({ ok: true, path: '最大値.problem.yaml' });
    const text = fs.readFile('最大値.problem.yaml');
    expect(text).toContain('starter: util.h');
    expect(text).toContain('hints: [1回/共用.md]');
    expect(text).toContain('statement: 最大値.md');
    expect(fs.readFile('最大値-解答.c')).toBe(FILES['1回/最大値-解答.c']);
    expect(fs.readFile('1回/最大値.md')).toBeUndefined();
    expect(fs.readFile('中間.exam.yaml')).toContain('problems: [最大値.problem.yaml]');
  });

  it('undo puts everything back, byte for byte', async () => {
    await workspace.moveInto([PROBLEM], '2回');
    expect((await workspace.undo()).ok).toBe(true);
    expectUntouched();
    expect(workspace.canUndo).toBe(false);
  });

  it('moves a folder with its subfolders, and undo brings the empty ones back too', async () => {
    fs.createFolderExternally('1回/空');
    expect(await workspace.moveInto(['1回'], '2回')).toEqual({ ok: true, path: '2回/1回' });
    expect([fs.hasFolder('1回'), fs.hasFolder('2回/1回/空')]).toEqual([false, true]);
    expect(fs.readFile('2回/1回/最大値.problem.yaml')).toContain('starter: ../../util.h');
    await workspace.undo();
    expectUntouched();
    expect([fs.hasFolder('1回/空'), fs.hasFolder('2回/1回')]).toEqual([true, false]);
  });

  it('refuses a folder into itself or below itself', async () => {
    fs.createFolderExternally('1回/空');
    expect(errorOf(await workspace.moveInto(['1回'], '1回/空'))?.kind).toBe('move-into-itself');
    expect(errorOf(await workspace.moveInto(['1回'], '1回'))?.kind).toBe('move-into-itself');
    expectUntouched();
  });

  it('refuses when the name is taken there, also when only the case differs', async () => {
    fs.writeExternally('2回/UTIL.h', '');
    expect(errorOf(await workspace.moveInto(['util.h'], '2回'))).toEqual({ kind: 'exists', path: '2回/UTIL.h' });
  });

  it('removes what it made when a write fails halfway', async () => {
    fs.failWrites = (path) => (path === '2回/最大値-解答.c' ? new Error('disk full') : undefined);
    expect(errorOf(await workspace.moveInto([PROBLEM], '2回'))?.kind).toBe('write-failed');
    expectUntouched();
    fs.failWrites = (path) => (path === '2回/1回/共用.md' ? new Error('disk full') : undefined);
    expect(errorOf(await workspace.moveInto(['1回'], '2回'))?.kind).toBe('write-failed');
    expectUntouched();
    expect(fs.hasFolder('2回/1回')).toBe(false);
  });

  it('keeps the old folder and says so when a hidden file is left in it', async () => {
    fs.writeExternally('2回/.env', 'x');
    expect(errorOf(await workspace.moveInto(['2回'], '1回'))).toMatchObject({ kind: 'folder-remains', path: '2回' });
    expect([fs.readFile('1回/2回/メモ.txt'), fs.readFile('2回/.env')]).toEqual(['memo\n', 'x']);
    expect(workspace.canUndo).toBe(false);
  });

  it('carries the unsaved edits of a file in a renamed folder', async () => {
    await workspace.open('2回/メモ.txt');
    workspace.setText('2回/メモ.txt', '書きかけ');
    expect(await workspace.renameFolder('2回', '第2回')).toEqual({ ok: true, path: '第2回' });
    expect(workspace.document('第2回/メモ.txt')).toMatchObject({ text: '書きかけ', dirty: true });
  });
});

describe('copyInto', () => {
  it('copies a problem next to itself with new names, a new id and a title that tells them apart', async () => {
    expect(await workspace.copyInto([PROBLEM], '1回')).toEqual({ ok: true, path: '1回/最大値 copy.problem.yaml' });
    const text = fs.readFile('1回/最大値 copy.problem.yaml');
    expect(text).toContain('id: 最大値 copy');
    expect(text).toContain('title: 最大値 copy');
    expect(text).toContain('statement: 最大値 copy.md');
    expect(text).toContain('solutions: [最大値 copy-解答.c]');
    expect(text).toContain('hints: [共用.md]');
    expect(fs.readFile('1回/共用 copy.md')).toBeUndefined();
    expect(fs.readFile(PROBLEM)).toBe(FILES[PROBLEM]);
  });

  it('numbers the second copy', async () => {
    await workspace.copyInto([PROBLEM], '1回');
    expect(await workspace.copyInto([PROBLEM], '1回')).toMatchObject({ path: '1回/最大値 copy 2.problem.yaml' });
  });

  it('keeps the names in another folder but still gives an id nobody uses', async () => {
    await workspace.copyInto([PROBLEM], '2回');
    const text = fs.readFile('2回/最大値.problem.yaml');
    expect(text).toContain('id: 最大値-2');
    expect(text).toContain('title: 最大値\n');
    expect(text).toContain('hints: [../1回/共用.md]');
  });

  it('copies a folder whole: the references inside point to the copy, and the exam to the original', async () => {
    fs.createFolderExternally('1回/空');
    expect(await workspace.copyInto(['1回'], '')).toEqual({ ok: true, path: '1回 copy' });
    expect(fs.readFile('1回 copy/最大値.problem.yaml')).toContain('statement: 最大値.md');
    expect(fs.readFile('1回 copy/最大値.problem.yaml')).toContain('id: 最大値-2');
    expect(fs.readFile('1回 copy/合計.problem.yaml')).toContain('id: goukei-2');
    expect(fs.hasFolder('1回 copy/空')).toBe(true);
    expect(fs.readFile('中間.exam.yaml')).toBe(FILES['中間.exam.yaml']);
  });

  it('gives a copied exam its own examId', async () => {
    await workspace.copyInto(['中間.exam.yaml'], '2回');
    const text = fs.readFile('2回/中間.exam.yaml');
    expect(text).toContain('examId: 中間-2');
    expect(text).toContain('problems: [../1回/最大値.problem.yaml]');
  });

  it('removes what it made when a write fails halfway', async () => {
    fs.failWrites = (path) => (path === '1回 copy/共用.md' ? new Error('disk full') : undefined);
    expect(errorOf(await workspace.copyInto(['1回'], ''))?.kind).toBe('write-failed');
    expectUntouched();
    expect(fs.hasFolder('1回 copy')).toBe(false);
  });

  it.each([
    ['a.cases.yaml', ['a', '.cases.yaml']],
    ['a.b.md', ['a.b', '.md']],
    ['Makefile', ['Makefile', '']],
  ])('puts the mark of %s before the extension', (name, parts) => {
    expect(splitStem(name)).toEqual(parts);
  });
});

describe('createFileIn / createFolderIn', () => {
  it('makes a definition, not an empty file, for the name of a problem or an exam', async () => {
    await workspace.createFileIn('2回', '合計.problem.yaml');
    await workspace.createFileIn('2回', '小テスト.exam.yaml');
    await workspace.createFileIn('2回', 'a.txt');
    expect(fs.readFile('2回/合計.problem.yaml')).toContain('statement: 合計.md');
    expect(fs.readFile('2回/合計.md')).toBeDefined();
    expect(fs.readFile('2回/小テスト.exam.yaml')).toContain('format: tc-exam/1');
    expect(fs.readFile('2回/a.txt')).toBe('');
  });

  it('refuses the name of a folder that is already there', async () => {
    expect(errorOf(await workspace.createFolderIn('', '1回'))).toEqual({ kind: 'exists', path: '1回' });
    expect(errorOf(await workspace.createFileIn('', '1回'))).toEqual({ kind: 'exists', path: '1回' });
  });
});

describe('deleting a folder', () => {
  it('deletes the folder and what is in it, and undo brings all of it back', async () => {
    fs.createFolderExternally('1回/空');
    await workspace.deleteEntries([], [], ['1回']);
    expect(fs.hasFolder('1回')).toBe(false);
    await workspace.undo();
    expectUntouched();
    expect(fs.hasFolder('1回/空')).toBe(true);
  });

  it('undo brings back an empty folder', async () => {
    fs.createFolderExternally('空');
    await workspace.deleteEntries([], [], ['空']);
    expect(fs.hasFolder('空')).toBe(false);
    await workspace.undo();
    expect(fs.hasFolder('空')).toBe(true);
  });
});

describe('several entries at once', () => {
  const part = (reference: string, role: 'hint' | 'solution') => ({ problem: PROBLEM, role, reference });

  it('moves files, a problem and a folder together, and undoes them at once', async () => {
    const picked = ['1回', '1回/最大値.md', 'util.h', '2回/メモ.txt'];
    expect(await workspace.moveInto(picked, '2回')).toEqual({ ok: true, path: '2回/1回' });
    expect(fs.readFile('2回/1回/最大値.problem.yaml')).toBe(FILES[PROBLEM]);
    expect([fs.hasFolder('1回'), fs.readFile('util.h'), fs.readFile('2回/util.h')]).toEqual([
      false,
      undefined,
      FILES['util.h'],
    ]);
    expect(fs.readFile('中間.exam.yaml')).toContain('problems: [2回/1回/最大値.problem.yaml]');
    await workspace.undo();
    expectUntouched();
    expect(workspace.canUndo).toBe(false);
  });

  it('moves the file of a problem once when both are picked', async () => {
    expect((await workspace.moveInto([PROBLEM, '1回/最大値-解答.c'], '2回')).ok).toBe(true);
    expect(fs.readFile('2回/最大値-解答.c')).toBe(FILES['1回/最大値-解答.c']);
  });

  it('moves nothing when one name is taken, there or among the entries', async () => {
    fs.writeExternally('メモ.txt', 'x');
    expect(errorOf(await workspace.moveInto(['中間.exam.yaml', 'メモ.txt'], '2回'))).toEqual({
      kind: 'exists',
      path: '2回/メモ.txt',
    });
    fs.writeExternally('1回/メモ.TXT', 'y');
    fs.deleteExternally('メモ.txt');
    const before = fs.snapshot();
    expect(errorOf(await workspace.moveInto(['1回/メモ.TXT', '2回/メモ.txt'], ''))?.kind).toBe('exists');
    expect(fs.snapshot()).toEqual(before);
  });

  it('deletes a folder and a file inside it without failing, and undoes both', async () => {
    expect((await workspace.deleteEntries(['1回/最大値.md', 'util.h'], [], ['1回'])).ok).toBe(true);
    expect(Object.keys(fs.snapshot())).toEqual(['2回/メモ.txt', '中間.exam.yaml']);
    await workspace.undo();
    expectUntouched();
  });

  it('takes several parts out of one problem, unless the problem goes too', async () => {
    const parts = [part('共用.md', 'hint'), part('最大値-解答.c', 'solution')];
    await workspace.deleteEntries(['1回/最大値-解答.c'], parts);
    expect(workspace.problem(PROBLEM)).toMatchObject({ definition: { hints: [], solutions: [] } });
    await workspace.undo();
    expectUntouched();
    expect((await workspace.deleteEntries([PROBLEM, '1回/最大値-解答.c'], parts)).ok).toBe(true);
    await workspace.undo();
    expectUntouched();
  });

  it('copies each entry once', async () => {
    const result = await workspace.copyInto([PROBLEM, '1回/最大値.md', '2回', '2回/メモ.txt'], '');
    expect(result).toEqual({ ok: true, path: '最大値.problem.yaml' });
    const made = Object.keys(fs.snapshot()).filter((path) => !(path in FILES));
    expect(made).toEqual(['2回 copy/メモ.txt', '最大値-解答.c', '最大値.md', '最大値.problem.yaml'].sort());
  });
});

describe('importFiles', () => {
  it('tells which files it would replace', () => {
    expect(workspace.importConflicts('2回', ['メモ.txt', 'x.txt'])).toEqual(['2回/メモ.txt']);
  });

  it('copies bytes as they are, with their folders', async () => {
    const image = new Uint8Array([0x89, 0x50, 0, 0xff]);
    await workspace.importFiles('2回', [{ path: '図/a.png', content: image }]);
    expect(fs.readBytes('2回/図/a.png')).toEqual(image);
  });

  it('refreshes an open document that it replaced, but not one with unsaved edits', async () => {
    await workspace.open('2回/メモ.txt');
    await workspace.open('util.h');
    workspace.setText('util.h', 'mine');
    await workspace.importFiles('2回', [{ path: 'メモ.txt', content: bytes('new') }]);
    await workspace.importFiles('', [{ path: 'util.h', content: bytes('new') }]);
    expect(workspace.document('2回/メモ.txt')).toMatchObject({ text: 'new', dirty: false });
    expect(workspace.document('util.h')).toMatchObject({ text: 'mine', dirty: true });
    expect((await workspace.save('util.h')).status).toBe('conflict');
  });

  it('writes nothing when one of the names cannot be used', async () => {
    const files = [
      { path: 'ok.txt', content: bytes('') },
      { path: 'CON.md', content: bytes('') },
    ];
    expect(errorOf(await workspace.importFiles('', files))?.kind).toBe('invalid-name');
    expectUntouched();
  });
});

describe('open', () => {
  it.each([
    ['an image', new Uint8Array([0x89, 0x50, 0, 0x01])],
    ['Shift_JIS text', new Uint8Array([0x8d, 0xc5, 0x91, 0xe5])],
  ])('does not open %s as text, because saving it would destroy it', async (_, content) => {
    fs.writeExternally('x.bin', content);
    await workspace.refresh();
    expect(await workspace.open('x.bin')).toMatchObject({ ok: false, cause: expect.any(NotTextError) });
    expect(workspace.document('x.bin')).toBeUndefined();
  });

  it('opens a UTF-8 file that really contains the replacement character', async () => {
    fs.writeExternally('x.txt', '文字化けの例: \uFFFD\n');
    await workspace.refresh();
    expect((await workspace.open('x.txt')).ok).toBe(true);
  });
});

describe('searchableText', () => {
  it('gives the unsaved text of an open file and null for a file that is not text', async () => {
    fs.writeExternally('x.png', new Uint8Array([0x89, 0]));
    await workspace.refresh();
    await workspace.open('util.h');
    workspace.setText('util.h', 'mine');
    expect(await workspace.searchableText('util.h')).toBe('mine');
    expect(await workspace.searchableText('x.png')).toBeNull();
  });

  it('does not count as reading, so a later save still notices a change from outside', async () => {
    await workspace.open('2回/メモ.txt');
    fs.writeExternally('2回/メモ.txt', 'outside');
    await workspace.searchableText('2回/メモ.txt');
    workspace.setText('2回/メモ.txt', 'mine');
    expect((await workspace.save('2回/メモ.txt')).status).toBe('conflict');
  });
});
