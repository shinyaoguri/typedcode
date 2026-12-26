/**
 * サイドバーの木から提出物 1 件ずつをまとめる規則 (#1443)。提出物の一覧の行の数は、ここで決まる。
 */

import { describe, expect, it } from 'vitest';
import { groupSubmissions } from '../submissionGroups.js';

type Folder = Parameters<typeof groupSubmissions>[1] extends ReadonlyMap<string, infer Row> ? Row : never;

/** `path` のフォルダ。ID はパスで、親はその 1 つ上。ルートは `root` で、`path` は空 */
const opened = (path: string): Folder => ({
  id: path || 'root',
  name: path.split('/').at(-1) || 'class-3',
  parentId: path === '' ? undefined : path.split('/').slice(0, -1).join('/') || 'root',
  path,
  sourceType: 'fsaccess',
});
const proof = (id: string, folderId?: string) => ({ id, filename: `${id}_proof.json`, folderId });
const grouped = (proofs: Array<ReturnType<typeof proof>>, folders: Folder[]) =>
  groupSubmissions(proofs, new Map(folders.map((folder) => [folder.id, folder]))).map(({ name, proofIds }) => [
    name,
    ...proofIds,
  ]);

describe('groupSubmissions', () => {
  it('makes one submission of each folder of a student, also when the student has subfolders', () => {
    const folders = ['', 'A/S01', 'A/S01/ex2', 'A/S02', 'A'].map(opened);

    expect(grouped([proof('a', 'A/S01'), proof('b', 'A/S01/ex2'), proof('c', 'A/S02')], folders)).toEqual([
      ['A/S01', 'a', 'b'],
      ['A/S02', 'c'],
    ]);
  });

  it('makes one submission of the proofs that are directly in the opened folder', () => {
    const folders = ['', 'S01'].map(opened);

    expect(grouped([proof('a', 'root'), proof('b', 'root'), proof('c', 'S01')], folders)).toEqual([
      ['class-3', 'a', 'b'],
      ['S01', 'c'],
    ]);
  });

  it('makes one submission of each ZIP, also inside the folder of a student that has proofs of its own', () => {
    const folders: Folder[] = [
      opened(''),
      opened('S01'),
      { id: 'zip', name: 'ex1', parentId: 'S01', path: 'S01/ex1', sourceType: 'fsaccess', zipPath: 'S01/ex1.zip' },
      { id: 'zip-sub', name: 'src', parentId: 'zip', path: 'S01/ex1/src', sourceType: 'fsaccess' },
      { id: 'dropped', name: 'S02', path: '', sourceType: 'zip' },
      { id: 'dropped-sub', name: 'src', parentId: 'dropped', path: 'src', sourceType: 'zip' },
    ];

    expect(
      grouped(
        [
          proof('own', 'S01'),
          proof('a', 'zip'),
          proof('b', 'zip-sub'),
          proof('c', 'dropped'),
          proof('d', 'dropped-sub'),
        ],
        folders
      )
    ).toEqual([
      ['S01', 'own'],
      ['S01/ex1', 'a', 'b'],
      ['S02', 'c', 'd'],
    ]);
  });

  it('makes one submission of each proof that was added on its own', () => {
    expect(grouped([proof('a'), proof('b')], [])).toEqual([
      ['a_proof.json', 'a'],
      ['b_proof.json', 'b'],
    ]);
  });

  it('tells a ZIP from a folder of the same name by the file name of the ZIP', () => {
    const zip: Folder = {
      id: 'zip',
      name: 'S01',
      parentId: 'root',
      path: 'S01',
      sourceType: 'fsaccess',
      zipPath: 'S01.zip',
    };

    expect(grouped([proof('a', 'S01'), proof('b', 'zip')], [opened(''), opened('S01'), zip])).toEqual([
      ['S01', 'a'],
      ['S01.zip', 'b'],
    ]);
  });
});
