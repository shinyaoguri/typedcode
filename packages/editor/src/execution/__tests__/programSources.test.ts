/**
 * 入口のタブと選んだタブの ID から、実行に渡す C のプログラム (`ExecutionTarget.program`) を作る関数のテスト (#713)。
 *
 * 集合はタブの ID で持ち、実行の開始時に今あるタブを引き直す。閉じたタブ・C でなくなったタブは外れ、改名した
 * タブは新しい名前で渡り、名前の検査に引っかかれば run を始めずに理由を返す。各ファイルにはそのタブの proof の
 * チェーンの根を添え (start の `sources` に載る)、入口が C のヘッダなら選択を無視して単一ファイルで実行する。
 */

import { describe, expect, it } from 'vitest';
import { MAX_PROGRAM_SOURCES } from '@typedcode/code-runtime/program-sources';
import {
  isProgramSourceEntry,
  type ProgramSourceTab,
  resolveProgramSources,
  selectedProgramSourceTabs,
} from '../programSources.js';

interface FakeTab extends ProgramSourceTab {
  content: string;
  /** タブの proof のチェーンの根 (null は得られない) */
  root: string | null;
}

/** チェーンの根は既定で `root-of-<id>` */
function tab(id: string, filename: string, language = 'c', content = `/* ${id} */`): FakeTab {
  const fake: FakeTab = {
    id,
    filename,
    language,
    content,
    root: `root-of-${id}`,
    model: { getValue: () => fake.content },
    typingProof: { getInitialEventChainHash: () => fake.root },
  };
  return fake;
}

function lookup(...tabs: FakeTab[]) {
  const byId = new Map(tabs.map((t) => [t.id, t]));
  return (id: string) => byId.get(id) ?? null;
}

const main = tab('main', 'main.c', 'c', 'int main(void) { return add(2, 3); }');
const addC = tab('add-c', 'add.c', 'c', 'int add(int a, int b) { return a + b; }');
const addH = tab('add-h', 'add.h', 'c', 'int add(int a, int b);');

describe('resolveProgramSources (#713)', () => {
  it('builds a program of the entry name and the selected tabs, with their names, contents, tab ids and chain roots in the saved order', () => {
    const result = resolveProgramSources(main, ['add-c', 'add-h'], lookup(main, addC, addH));

    expect(result).toEqual({
      kind: 'program',
      program: {
        entryPath: 'main.c',
        entryChainRoot: 'root-of-main',
        files: [
          {
            path: 'add.c',
            code: 'int add(int a, int b) { return a + b; }',
            tabId: 'add-c',
            chainRoot: 'root-of-add-c',
          },
          { path: 'add.h', code: 'int add(int a, int b);', tabId: 'add-h', chainRoot: 'root-of-add-h' },
        ],
      },
    });
  });

  it('leaves out the chain root of a tab whose proof has none yet, without a chainRoot key', () => {
    const entry = tab('main', 'main.c');
    entry.root = null;
    const rootless = tab('add-c', 'add.c');
    rootless.root = null;

    const result = resolveProgramSources(entry, ['add-c', 'add-h'], lookup(entry, rootless, addH));

    const program = result.kind === 'program' ? result.program : null;
    expect([
      program && 'entryChainRoot' in program,
      program?.files.map((file) => ('chainRoot' in file ? file.chainRoot : null)),
    ]).toEqual([false, [null, 'root-of-add-h']]);
  });

  it('runs a single file when nothing is selected', () => {
    expect(resolveProgramSources(main, [], lookup(main, addC))).toEqual({ kind: 'single' });
  });

  it('leaves out a closed tab, and runs a single file when no selected tab is left', () => {
    expect(resolveProgramSources(main, ['add-c', 'add-h'], lookup(main, addH))).toMatchObject({
      kind: 'program',
      program: { files: [{ path: 'add.h', tabId: 'add-h' }] },
    });
    expect(resolveProgramSources(main, ['add-c'], lookup(main))).toEqual({ kind: 'single' });
  });

  it('leaves out a selected tab whose language is no longer C', () => {
    const python = tab('add-c', 'add', 'python');
    expect(resolveProgramSources(main, ['add-c'], lookup(main, python))).toEqual({ kind: 'single' });
  });

  it('leaves out the entry tab itself and duplicate ids', () => {
    const result = resolveProgramSources(main, ['main', 'add-c', 'add-c'], lookup(main, addC));
    expect(result.kind === 'program' && result.program.files.map((f) => f.tabId)).toEqual(['add-c']);
  });

  it('uses the current name of a renamed tab and the full name of a tab saved without its extension', () => {
    const renamed = tab('add-c', 'plus.c');
    const entry = tab('main', 'Untitled-1');
    const result = resolveProgramSources(entry, ['add-c'], lookup(entry, renamed));
    expect(result).toMatchObject({
      kind: 'program',
      program: { entryPath: 'Untitled-1.c', files: [{ path: 'plus.c' }] },
    });
  });

  it('copies the contents at the time of the call', () => {
    const source = tab('add-c', 'add.c', 'c', 'before');
    const result = resolveProgramSources(main, ['add-c'], lookup(main, source));
    source.content = 'after';
    expect(result.kind === 'program' && result.program.files[0]?.code).toBe('before');
  });

  it('runs a single file when the entry tab is not C, whatever is selected', () => {
    const python = tab('main', 'main', 'python');
    expect(resolveProgramSources(python, ['add-c'], lookup(python, addC))).toEqual({ kind: 'single' });
  });

  it('refuses a selected name that collides with an input file, saying which name', () => {
    const result = resolveProgramSources(main, ['add-c'], lookup(main, addC), ['add.c']);
    expect(result).toEqual({ kind: 'rejected', issues: [{ code: 'input-conflict', path: 'add.c' }] });
  });

  it('refuses two selected tabs with the same name', () => {
    const other = tab('other', 'ADD.c');
    const result = resolveProgramSources(main, ['add-c', 'other'], lookup(main, addC, other));
    expect(result).toEqual({ kind: 'rejected', issues: [{ code: 'duplicate-path', path: 'ADD.c' }] });
  });

  it('runs a C header entry as a single file, ignoring the tabs still selected for it', () => {
    const header = tab('main', 'main.h');
    const result = resolveProgramSources(header, ['add-c'], lookup(header, addC));
    expect(result).toEqual({ kind: 'single' });
  });

  it('refuses more tabs than the limit', () => {
    const many = Array.from({ length: MAX_PROGRAM_SOURCES }, (_, i) => tab(`t${i}`, `f${i}.c`));
    const result = resolveProgramSources(
      main,
      many.map((t) => t.id),
      lookup(main, ...many)
    );
    expect(result).toEqual({ kind: 'rejected', issues: [{ code: 'too-many-files' }] });
  });
});

describe('selectedProgramSourceTabs (#713)', () => {
  it('returns the open C tabs of the saved ids in the saved order, without the entry tab', () => {
    const python = tab('py', 'x', 'python');
    const tabs = selectedProgramSourceTabs(
      'main',
      ['add-h', 'gone', 'py', 'main', 'add-c'],
      lookup(main, addC, addH, python)
    );
    expect(tabs.map((t) => t.id)).toEqual(['add-h', 'add-c']);
  });
});

describe('isProgramSourceEntry (#713)', () => {
  it('lets only a C tab that is not a header be the entry', () => {
    expect(
      [
        tab('a', 'main.c'),
        tab('b', 'Untitled-1'),
        tab('c', 'add.h'),
        tab('d', 'main.h', 'cpp'),
        tab('e', 'x', 'python'),
      ].map(isProgramSourceEntry)
    ).toEqual([true, true, false, false, false]);
  });
});
