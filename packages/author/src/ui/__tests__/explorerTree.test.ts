/** エクスプローラーのツリーの中身 (`explorerTree.ts`。#1509): 並び・入れ子・行の対象。DOM には触れない */

import { describe, expect, it } from 'vitest';
import type { FileTreeNode } from '@typedcode/app-ui/file-tree';
import { AuthorWorkspace } from '../../workspace/authorWorkspace.js';
import { MaterialFolder } from '../../workspace/materialFolder.js';
import { FakeFileSystem } from '../../workspace/__tests__/fakeDirectoryHandle.js';
import { buildExplorerTree, folderOf } from '../explorerTree.js';

async function build(files: Record<string, string>, folders: string[] = [], activePath: string | null = null) {
  const fs = new FakeFileSystem('教材', files);
  for (const folder of folders) fs.createFolderExternally(folder);
  const workspace = new AuthorWorkspace(new MaterialFolder(fs.root()));
  await workspace.refresh();
  return buildExplorerTree({ index: workspace.index, checks: [], activePath });
}

/** 行を「深さぶんの字下げ + 役割 + パス」で並べる */
function outline(nodes: readonly FileTreeNode[], level = 0): string[] {
  return nodes.flatMap(({ dataset = {}, children = [] }) => [
    `${'  '.repeat(level)}${dataset.role} ${dataset.explorerPath}`,
    ...outline(children, level + 1),
  ]);
}

const problem = (extra = '') => `format: tc-problem/1\nid: a\nstatement: a.md\n${extra}`;

describe('buildExplorerTree', () => {
  it('puts folders first and orders numbers by size', async () => {
    const { nodes } = await build({ '10回/x': '', '2回/x': '', 'b.txt': '', 'A.txt': '' }, ['空']);
    expect(outline(nodes)).toEqual([
      'folder 2回',
      '  file 2回/x',
      'folder 10回',
      '  file 10回/x',
      'folder 空',
      'file A.txt',
      'file b.txt',
    ]);
  });

  it('nests the files of a problem under it, and shows a file from another folder in both places', async () => {
    const { nodes } = await build({
      '1/a.problem.yaml': problem('starter: ../util.h\nhints: [gone.md]\n'),
      '1/a.md': '',
      '1/other.txt': '',
      'util.h': '',
    });
    expect(outline(nodes)).toEqual([
      'folder 1',
      '  problem 1/a.problem.yaml',
      '    statement 1/a.md',
      '    starter util.h',
      '    hint 1/gone.md',
      '  file 1/other.txt',
      'file util.h',
    ]);
  });

  it('shows every file somewhere, also when definitions are broken or point at each other', async () => {
    const files = {
      'a.problem.yaml': problem('materials: [b.problem.yaml, a.problem.yaml]\n'),
      'a.md': '',
      'b.problem.yaml': ':::',
      'c.exam.yaml': ':::',
    };
    const { targets } = await build(files);
    const shown = new Set([...targets.values()].map(({ path }) => path));
    expect(Object.keys(files).filter((path) => !shown.has(path))).toEqual([]);
  });

  it('marks what is missing, and does not let it be dragged', async () => {
    const { nodes } = await build({ 'a.problem.yaml': problem() });
    expect(nodes[0]?.children?.[0]).toMatchObject({
      draggable: false,
      dataset: { missing: 'true', owner: 'a.problem.yaml' },
    });
  });

  it('selects every row of the file in the active tab', async () => {
    const files = { '1/a.problem.yaml': problem('starter: ../util.h\n'), '1/a.md': '', 'util.h': '' };
    const { nodes } = await build(files, [], 'util.h');
    expect([nodes[1]?.selected, nodes[0]?.children?.[0]?.children?.[1]?.selected]).toEqual([true, true]);
  });
});

describe('folderOf', () => {
  it('is the folder of the problem for a part that lives elsewhere, and the root for no row', async () => {
    const { targets } = await build({
      '1/a.problem.yaml': problem('starter: ../util.h\n'),
      '1/a.md': '',
      'util.h': '',
    });
    const rows = [...targets.values()].map((target) => [target.role, folderOf(target)]);
    expect(Object.fromEntries(rows)).toEqual({ folder: '1', problem: '1', statement: '1', starter: '1', file: '' });
    expect(folderOf(null)).toBe('');
  });
});
