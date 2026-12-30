/** ファイル名で開くの絞り込みと並び (`fileFilter.ts`。#1512) */

import { expect, it } from 'vitest';
import { filterFiles, RecentFiles } from '../fileFilter.js';

const CHOICES = [
  { path: '探索/readme.md' },
  { path: '1回/最大値.problem.yaml', title: '数列の最大値を探索する' },
  { path: '1回/util.h' },
  { path: '2回/Ｕｔｉｌｓ.c' },
];
const find = (query: string) => filterFiles(CHOICES, query).map(({ path }) => path);

it('keeps the given order when nothing is typed', () => {
  expect(find('')).toEqual(CHOICES.map(({ path }) => path));
});

it('finds letters in order, whatever their case or width', () => {
  expect(find('UTL')).toEqual(['1回/util.h', '2回/Ｕｔｉｌｓ.c']);
});

it('puts a match in the title before one in the folder name only', () => {
  expect(find('探索')).toEqual(['1回/最大値.problem.yaml', '探索/readme.md']);
});

it('puts a match in one piece before scattered letters', () => {
  const choices = [{ path: 'a-b-c.md' }, { path: 'xabc.md' }, { path: 'abc.md' }];
  expect(filterFiles(choices, 'abc').map(({ path }) => path)).toEqual(['abc.md', 'xabc.md', 'a-b-c.md']);
});

it('needs every word to match', () => {
  expect(find('util 1回')).toEqual(['1回/util.h']);
});

it('lists the files in the order they were opened, the current one after them, then the rest', () => {
  const recent = new RecentFiles();
  for (const path of ['old', 'gone', 'mid', 'now']) recent.touch(path);
  recent.touch('old');
  recent.rename('mid', 'renamed');
  const files = ['a', 'now', 'old', 'b', 'renamed'];
  expect(recent.sort(files, String, 'now')).toEqual(['old', 'renamed', 'now', 'a', 'b']);
  recent.clear();
  expect(recent.sort(files, String, null)).toEqual(files);
});
