// @vitest-environment happy-dom
/** OS から落とされたファイルとフォルダの読み込み (`droppedFiles.ts`。#1509) */

import { expect, it } from 'vitest';
import { readDroppedFiles } from '../droppedFiles.js';

const fileEntry = (name: string, text: string) => ({
  name,
  isFile: true,
  file: (resolve: (file: File) => void) => resolve(new File([text], name)),
});
/** 本物と同じく、1 回の `readEntries` では一部しか返さないフォルダ */
const folderEntry = (name: string, children: readonly { name: string }[], batch = 2) => ({
  name,
  isFile: false,
  createReader: () => {
    let at = 0;
    return {
      readEntries: (resolve: (entries: unknown[]) => void) => {
        resolve(children.slice(at, at + batch));
        at += batch;
      },
    };
  },
});
const transfer = (entries: readonly unknown[], files: File[] = []) =>
  ({
    items: entries.map((entry) => ({ kind: 'file', webkitGetAsEntry: () => entry })),
    files,
  }) as unknown as DataTransfer;

it('reads a folder to the end, below it too, and skips hidden files', async () => {
  const names = ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt'];
  const folder = folderEntry('第1回', [
    ...names.map((name) => fileEntry(name, name)),
    folderEntry('図', [fileEntry('.DS_Store', ''), fileEntry('x.svg', '<svg/>')]),
    folderEntry('.git', [fileEntry('config', '')]),
  ]);
  const files = await readDroppedFiles(transfer([folder, fileEntry('util.h', '#define N')]));
  expect(files.map(({ path }) => path)).toEqual([...names.map((name) => `第1回/${name}`), '第1回/図/x.svg', 'util.h']);
  expect(new TextDecoder().decode(files.at(-1)?.content)).toBe('#define N');
});

it('reads the plain files when the browser gives no entries', async () => {
  const files = await readDroppedFiles(transfer([null], [new File(['x'], 'a.txt')]));
  expect(files.map(({ path }) => path)).toEqual(['a.txt']);
});
