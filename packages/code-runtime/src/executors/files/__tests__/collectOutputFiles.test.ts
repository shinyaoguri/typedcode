/**
 * 生成物の回収 (#992)。SDK のファイルの口をメモリ上の木に差し替えて、何を読み、何を断るかを見る。
 * 実 Wasmer での symlink・消された `output/` などの見え方は `packages/e2e/tests/code-execution-c-files.spec.ts` (`@nightly`)
 */

import { describe, expect, it } from 'vitest';
import { type CollectInputs, collectOutputFiles, type OutputFileSystem } from '../collectOutputFiles.js';
import { INTERNAL_WORKSPACE_FILES } from '../../c/workspaceLayout.js';
import { MAX_EXECUTION_FILE_BYTES, MAX_OUTPUT_DEPTH, MAX_OUTPUT_ENTRIES, MAX_OUTPUT_FILES } from '../executionFiles.js';

/** 木の節。文字列 = ファイルの中身、`sizeOnly` = 大きさだけのファイル (読まれたら困るもの)、`symlinkTo` = symlink */
type Node = string | { [name: string]: Node } | { sizeOnly: number } | { symlinkTo: string; followed?: string };
const isLink = (node: Node): node is { symlinkTo: string; followed?: string } =>
  typeof node === 'object' && 'symlinkTo' in node;
const isSized = (node: Node): node is { sizeOnly: number } => typeof node === 'object' && 'sizeOnly' in node;
const kindOf = (node: Node) =>
  typeof node === 'string' || isLink(node) || isSized(node) ? ('file' as const) : ('directory' as const);

/** `/workspace` の下を木で持つ口。SDK と同じく、symlink は大きさがリンク先のパスの長さの `file` に見える */
function treeFs(workspace: { [name: string]: Node }) {
  const reads: string[] = [];
  const find = (path: string): Node => {
    if (path === '/workspace') return workspace;
    if (!path.startsWith('/workspace/')) throw new Error(`outside of the workspace: ${path}`);
    let node: Node = workspace;
    for (const segment of path.slice('/workspace/'.length).split('/')) {
      if (kindOf(node) !== 'directory') throw new Error('fd not a directory');
      const next: Node | undefined = (node as { [name: string]: Node })[segment];
      if (next === undefined) throw new Error('entry not found');
      node = next;
    }
    return node;
  };
  const fs: OutputFileSystem = {
    stat: async (path) => {
      const node = find(path);
      const size = isLink(node)
        ? node.symlinkTo.length
        : isSized(node)
          ? node.sizeOnly
          : typeof node === 'string'
            ? new TextEncoder().encode(node).length
            : 0;
      return { kind: kindOf(node), size };
    },
    readDir: async (path) => {
      const node = find(path);
      if (kindOf(node) !== 'directory') throw new Error('invalid input');
      return Object.entries(node as { [name: string]: Node }).map(([name, child]) => ({ name, kind: kindOf(child) }));
    },
    readFile: async (path) => {
      reads.push(path);
      const node = find(path);
      if (isLink(node) && node.followed !== undefined) return new TextEncoder().encode(node.followed);
      if (typeof node !== 'string') throw new Error('fd not a file');
      return new TextEncoder().encode(node);
    },
  };
  return { fs, reads };
}

const file = (path: string, content: string) => ({ path, bytes: new TextEncoder().encode(content) });

const collect = async (fs: OutputFileSystem, given: CollectInputs = { inputFiles: [] }) => {
  const collected = await collectOutputFiles(fs, given, () => false);
  if (!collected) throw new Error('the collection was aborted');
  return {
    files: Object.fromEntries(collected.outputFiles.map((f) => [f.path, new TextDecoder().decode(f.bytes)])),
    paths: collected.outputFiles.map((f) => f.path),
    issues: collected.outputIssues,
    removed: collected.removedInputs,
  };
};

describe('collectOutputFiles (#992)', () => {
  it('returns the regular files in the working directory and its folders with their bytes, without the source', async () => {
    const { fs } = treeFs({
      'main.c': 'int main(void){}',
      'result.txt': '直下\n',
      data: { 'x.csv': '1,2' },
      output: { 'result.txt': 'sum=60\n', empty: '', '日本語.txt': '結果\n', sub: { 'x.txt': 'x' }, emptydir: {} },
    });

    expect(await collect(fs)).toEqual({
      files: {
        'result.txt': '直下\n',
        'data/x.csv': '1,2',
        'output/result.txt': 'sum=60\n',
        'output/empty': '',
        'output/日本語.txt': '結果\n',
        'output/sub/x.txt': 'x',
      },
      paths: expect.any(Array),
      issues: [],
      removed: [],
    });
  });

  it('leaves out everything the runtime puts in the working directory, but not the same names in a folder', async () => {
    const internal = Object.fromEntries(INTERNAL_WORKSPACE_FILES.map((name) => [name, 'x']));
    const { fs, reads } = treeFs({
      ...internal,
      '.typedcode-clang': { 'a.o': 'x' },
      'entry.c': 'x',
      'add.h': 'x',
      output: { 'main.c': 'mine', 'entry.c': 'mine' },
    });

    const collected = await collect(fs, { inputFiles: [], sourcePaths: ['entry.c', 'add.h'] });

    expect(collected.paths).toEqual(['output/entry.c', 'output/main.c']);
    expect(reads).toEqual(['/workspace/output/entry.c', '/workspace/output/main.c']);
  });

  it('returns an input only when the program changed it, and names the inputs it removed', async () => {
    const inputFiles = ['same.txt', 'resized.txt', 'rewritten.txt', 'data/same.bin', 'gone.txt', 'output/old.txt'].map(
      (path) => file(path, 'abc')
    );
    const { fs } = treeFs({
      'same.txt': 'abc',
      'resized.txt': 'abcd',
      'rewritten.txt': 'xyz',
      data: { 'same.bin': 'abc', 'new.bin': 'abc' },
      output: {},
    });

    const collected = await collect(fs, { inputFiles });

    expect(collected.files).toEqual({ 'resized.txt': 'abcd', 'rewritten.txt': 'xyz', 'data/new.bin': 'abc' });
    expect(collected.removed).toEqual(['gone.txt', 'output/old.txt']);
  });

  it('visits shallow folders first and names in order, so that what a limit cuts off is always the same', async () => {
    const { fs } = treeFs({ output: { b: { z: '1', a: '2' }, z: '3', a: { y: '4' }, c: '5' } });

    expect((await collect(fs)).paths).toEqual(['output/c', 'output/z', 'output/a/y', 'output/b/a', 'output/b/z']);
  });

  it.each([
    ['was removed', {}],
    ['was replaced by a file', { output: 'i am a file' }],
    ['was replaced by a symlink to a folder', { output: { symlinkTo: '/workspace' } }],
  ])('reports output-dir-unavailable when output/ %s, and still returns the other files', async (_what, workspace) => {
    const { fs } = treeFs({ 'main.c': 'secret', 'r.txt': 'r', ...workspace });

    expect(await collect(fs)).toMatchObject({
      files: { 'r.txt': 'r' },
      paths: ['r.txt'],
      issues: [{ code: 'output-dir-unavailable' }],
    });
  });

  it('reports a symlink as unreadable and keeps collecting the other files', async () => {
    const { fs } = treeFs({ 'main.c': 'secret', output: { link: { symlinkTo: '../main.c' }, ok: 'ok' } });

    expect(await collect(fs)).toMatchObject({
      files: { 'output/ok': 'ok' },
      issues: [{ code: 'unreadable', path: 'output/link' }],
    });
  });

  it('discards the target of a symlink even if the SDK followed it when reading', async () => {
    const { fs } = treeFs({ output: { link: { symlinkTo: '../main.c', followed: 'the source of the user' } } });

    expect(await collect(fs)).toEqual({
      files: {},
      paths: [],
      removed: [],
      issues: [{ code: 'unreadable', path: 'output/link' }],
    });
  });

  it('checks the size before reading, and reports a file over the limit without reading it', async () => {
    const { fs, reads } = treeFs({ output: { big: { sizeOnly: MAX_EXECUTION_FILE_BYTES + 1 }, ok: 'ok' } });

    expect(await collect(fs)).toMatchObject({
      files: { 'output/ok': 'ok' },
      issues: [{ code: 'file-too-large', path: 'output/big' }],
    });
    expect(reads).toEqual(['/workspace/output/ok']);
  });

  it('reports a file that would exceed the total without reading it, and still collects smaller ones after it', async () => {
    const full = new Uint8Array(MAX_EXECUTION_FILE_BYTES);
    const sizes: Record<string, number> = { a: full.length, b: full.length - 1, c: 2, d: 1 };
    const reads: string[] = [];
    const fs: OutputFileSystem = {
      stat: async (path) =>
        path === '/workspace/output'
          ? { kind: 'directory', size: 0 }
          : { kind: 'file', size: sizes[path.at(-1) as string] as number },
      readDir: async (path) =>
        path === '/workspace'
          ? [{ name: 'output', kind: 'directory' }]
          : Object.keys(sizes).map((name) => ({ name, kind: 'file' })),
      readFile: async (path) => {
        reads.push(path.at(-1) as string);
        return full.subarray(0, sizes[path.at(-1) as string]);
      },
    };

    const collected = await collectOutputFiles(fs, { inputFiles: [] }, () => false);

    expect(collected?.outputIssues).toEqual([{ code: 'total-too-large', path: 'output/c' }]);
    expect(reads).toEqual(['a', 'b', 'd']);
  });

  it('collects exactly the maximum number of files and stops with one issue when there are more', async () => {
    const files = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, i) => [`f${String(i).padStart(4, '0')}`, 'x']));

    const atLimit = await collect(treeFs({ output: files(MAX_OUTPUT_FILES) }).fs);
    expect([atLimit.paths.length, atLimit.issues]).toEqual([MAX_OUTPUT_FILES, []]);
    const over = await collect(treeFs({ output: files(MAX_OUTPUT_FILES + 2) }).fs);
    expect([over.paths.length, over.issues]).toEqual([MAX_OUTPUT_FILES, [{ code: 'too-many-files' }]]);
  });

  it('stops looking after the maximum number of entries, so that countless empty folders cannot keep it busy', async () => {
    const folders = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`d${i}`, {}]));

    // `output` 自身も 1 つに数える
    expect((await collect(treeFs({ output: folders(MAX_OUTPUT_ENTRIES - 1) }).fs)).issues).toEqual([]);
    expect((await collect(treeFs({ output: folders(MAX_OUTPUT_ENTRIES) }).fs)).issues).toEqual([
      { code: 'too-many-entries' },
    ]);
  });

  it('reads down to the maximum depth and reports a deeper folder without entering it', async () => {
    const nest = (depth: number): { [name: string]: Node } =>
      depth === 0 ? { f: 'x' } : { f: 'x', d: nest(depth - 1) };
    const deepest = `output${'/d'.repeat(MAX_OUTPUT_DEPTH)}`;

    const collected = await collect(treeFs({ output: nest(MAX_OUTPUT_DEPTH + 2) }).fs);

    expect(collected.paths.at(-1)).toBe(`${deepest}/f`);
    expect(collected.issues).toEqual([{ code: 'too-deep', path: `${deepest}/d` }]);
  });

  it('reports a file or folder whose name is unsafe instead of returning it', async () => {
    const { fs } = treeFs({ output: { 'a\\b': 'x', 'c\nd': { f: 'x' }, ok: 'ok' } });

    expect(await collect(fs)).toMatchObject({
      paths: ['output/ok'],
      issues: [
        { code: 'unsafe-name', path: 'output/a\\b' },
        { code: 'unsafe-name', path: 'output/c\nd' },
      ],
    });
  });

  it('reports a folder that cannot be listed and a file that cannot be read, and returns the rest', async () => {
    const { fs } = treeFs({ output: { bad: { f: 'x' }, gone: 'x', ok: 'ok' } });
    const broken: OutputFileSystem = {
      stat: async (path) => (path.endsWith('gone') ? Promise.reject(new Error('io')) : fs.stat(path)),
      readDir: async (path) => (path.endsWith('bad') ? Promise.reject(new Error('io')) : fs.readDir(path)),
      readFile: fs.readFile,
    };

    expect(await collect(broken)).toMatchObject({
      paths: ['output/ok'],
      issues: [
        { code: 'unreadable', path: 'output/gone' },
        { code: 'unreadable', path: 'output/bad' },
      ],
    });
  });

  it.each([
    'stat /workspace/output',
    'readDir /workspace/output',
    'stat /workspace/output/a',
    'readFile /workspace/output/a',
  ])('hands over nothing, and touches nothing more, when the run is stopped during %s', async (stopAt) => {
    const { fs } = treeFs({ output: { a: '1', b: '2' } });
    const calls: string[] = [];
    let aborted = false;
    const stopping =
      <T>(name: string, op: (path: string) => Promise<T>) =>
      async (path: string): Promise<T> => {
        const call = `${name} ${path}`;
        calls.push(call);
        if (call === stopAt) aborted = true;
        return op(path);
      };

    const collected = await collectOutputFiles(
      {
        stat: stopping('stat', fs.stat),
        readDir: stopping('readDir', fs.readDir),
        readFile: stopping('readFile', fs.readFile),
      },
      { inputFiles: [] },
      () => aborted
    );

    expect(collected).toBeNull();
    expect(calls.at(-1)).toBe(stopAt);
  });
});
