// @vitest-environment happy-dom
/**
 * ZIP・フォルダ・フォルダ内の ZIP の一括の読み込み (#1079) と、選ぶ・落とすで一度に投入した複数のファイル (#1089) で、
 * ファイルを 1 件足すたびに一覧全体を描き直さない。
 *
 * 旧実装は `Sidebar.addFile` が毎回ツリー全体を作り直していたので、200 ファイルの ZIP で行を延べ 20,100 行作っていた。
 * いまは読み込みの間の描き直しを `Sidebar.beginBatch` / `batch` で溜め、終わりに 1 回だけ描く。行・パスの表・状態は
 * その場で登録・更新するので、最後の一覧は 1 件ずつ描いたときと同じで、読み込みの途中に届いた検証の完了も残る。
 *
 * 行の生成数は Issue の計測と同じく、`#file-list` の childList を MutationObserver で見て数える (時間は測らない)。
 * 組み立ては `folderStack` (実物の FileController / FolderController / FileProcessor / Sidebar / VerificationController)。
 * フォルダは FSA のハンドルの fake (`FakeFolder`)。
 */

import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { importFilesInOrder } from '../fileInput.js';
import { Sidebar, type SidebarFile } from '../Sidebar.js';
import { FakeFolder } from './fakeFolder.js';
import { folderStack, stopAllWatching, VALID } from './folderStack.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

type Stack = ReturnType<typeof folderStack>;

const EMPTY_MANIFEST = JSON.stringify({ version: '1.0', totalScreenshots: 0, screenshots: [] });

/** `isProofFile` を満たす最小の proof (照合だけに使う。検証は走らせない) */
function proofJson(filename: string, language: string, content: string): string {
  return JSON.stringify({ proof: { events: [] }, typingProofHash: 'h', filename, language, content });
}

async function zipBytes(entries: Record<string, string | Uint8Array>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  return zip.generateAsync({ type: 'uint8array' });
}

async function zipFile(name: string, entries: Record<string, string | Uint8Array>): Promise<File> {
  return new File([(await zipBytes(entries)).slice()], name);
}

/** Issue の再現と同じ形の ZIP: ルート直下に `code0.ts` 〜 `code{n-1}.ts` (各 `let a = 1;`) だけ */
function codeEntries(count: number): Record<string, string> {
  return Object.fromEntries(Array.from({ length: count }, (_, i) => [`code${i}.ts`, 'let a = 1;']));
}

/**
 * `#file-list` の直下に足されたファイル行を数え始める (Issue の計測と同じく childList の addedNodes)。
 * 返した関数で止めて、それまでの数を返す
 */
function countAddedRows(): () => number {
  const list = document.getElementById('file-list')!;
  let added = 0;
  const count = (records: MutationRecord[]): void => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof HTMLElement && node.classList.contains('file-item')) added++;
      }
    }
  };
  const observer = new MutationObserver(count);
  observer.observe(list, { childList: true });
  return () => {
    count(observer.takeRecords());
    observer.disconnect();
    return added;
  };
}

/** 一覧のファイル行 (表示名と data-status) を上から順に */
function rows(): Array<[string, string | undefined]> {
  return [...document.querySelectorAll<HTMLElement>('#file-list .file-item')].map((el) => [
    el.dataset.filename ?? '',
    el.dataset.status,
  ]);
}

/** 表示名 `filename` の行の ID */
function rowId(filename: string): string {
  const id = document.querySelector<HTMLElement>(`#file-list .file-item[data-filename="${filename}"]`)?.dataset.id;
  if (!id) throw new Error(`no row for ${filename}`);
  return id;
}

/** 一括をやめ、行を足すたびに描く (#1079 より前の描き方)。一括で入れた結果と比べる基準にする */
function drawEachChange(sidebar: Sidebar): void {
  vi.spyOn(sidebar, 'beginBatch').mockReturnValue(() => {});
  vi.spyOn(sidebar, 'batch').mockImplementation(<T>(fn: () => T): T => fn());
}

/** 新しい画面で `load` を行い、できた一覧の HTML を返す (`eachChange` なら一括をやめて 1 件ずつ描く) */
async function listAfter(load: (s: Stack) => Promise<void>, eachChange: boolean): Promise<string> {
  mountVerifyIndexHtml();
  const s = folderStack();
  if (eachChange) drawEachChange(s.sidebar);
  await load(s);
  return document.getElementById('file-list')!.innerHTML;
}

/** `path` のファイルの読み込み (`call` 回目の getFile) を、返した `release` を呼ぶまで止める */
function holdRead(fake: FakeFolder, path: string, call: number) {
  let reached!: () => void;
  const reachedRead = new Promise<void>((resolve) => (reached = resolve));
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  fake.beforeGetFile = (p, c) => {
    if (p !== path || c !== call) return;
    reached();
    return released;
  };
  return { reachedRead, release };
}

beforeEach(() => {
  mountVerifyIndexHtml();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  stopAllWatching();
  vi.restoreAllMocks();
});

describe('ZIP opened directly (#1079)', () => {
  it('creates as many file rows as the ZIP has files, for 50 and 200 files', async () => {
    const rowsCreated = async (count: number): Promise<number> => {
      mountVerifyIndexHtml();
      const s = folderStack();
      const stop = countAddedRows();
      await s.importFile(await zipFile('codes.zip', codeEntries(count)));
      expect(rows()).toHaveLength(count);
      return stop();
    };

    // 1 件ずつ描き直すと 50 件で 1,275 行、200 件で 20,100 行になる
    expect(await rowsCreated(50)).toBe(50);
    expect(await rowsCreated(200)).toBe(200);
  });

  it('leaves the same list as drawing each added row, with the selected row, hierarchy and statuses', async () => {
    const entries = {
      'valid_proof.json': VALID,
      'valid.js': 'ok',
      'broken_proof.json': '{ not json',
      'src/other_proof.json': proofJson('other.c', 'c', 'int x;'),
      'src/other.c': 'DIFFERENT',
      'src/deep/notes.txt': 'notes',
      'screenshots/manifest.json': EMPTY_MANIFEST,
      'screenshots/a.png': new Uint8Array([1, 2, 3]),
      'README.md': 'readme',
    };
    const load = async (s: Stack): Promise<void> => {
      // 先に入れた単体の proof を選んでおく (ZIP を入れても選択中の行のまま)
      await s.importFile(new File([VALID], 'selected_proof.json'));
      s.sidebar.setActiveFile(rowId('selected_proof.json'));
      await s.importFile(await zipFile('submission.zip', entries));
    };

    const batched = await listAfter(load, false);
    expect(batched).toContain('data-active="true"');
    expect(batched).toContain('data-status="error"');
    expect(batched).toBe(await listAfter(load, true));
  });

  it('draws a single proof file as one row as soon as it is read', async () => {
    const s = folderStack();
    const stop = countAddedRows();

    await s.importFile(new File([VALID], 'valid_proof.json'));

    expect(rows()).toEqual([['valid_proof.json', 'pending']]);
    expect(stop()).toBe(1);
  });
});

describe('folder opened with File System Access (#1079)', () => {
  /** 平文・サブフォルダ・proof・フォルダ内の ZIP (同名の実フォルダと並ぶ)・スクショの画像を持つフォルダ */
  async function mixedFolder(): Promise<Record<string, string | Uint8Array>> {
    return {
      ...codeEntries(20),
      'valid_proof.json': VALID,
      'valid.js': 'ok',
      'notes/readme.txt': 'readme',
      'notes/deep/todo.txt': 'todo',
      'screenshots/manifest.json': EMPTY_MANIFEST,
      'screenshots/a.png': new Uint8Array([1, 2, 3]),
      'sub/real.txt': 'real folder',
      'sub.zip': await zipBytes({ ...codeEntries(10), 'a_proof.json': VALID, 'src/a.txt': 'a' }),
    };
  }

  it('creates each file row once while opening a folder with a ZIP in it', async () => {
    const s = folderStack();
    const stop = countAddedRows();

    await s.folder.openFolder(new FakeFolder('class', await mixedFolder()).handle());

    // 開いたフォルダの行は展開されたものだけ描かれる (screenshots/ と ZIP の深い行は閉じている)。描いた行がちょうど 1 回ずつ
    expect(stop()).toBe(rows().length);
    expect(rows().length).toBeGreaterThan(30);
  });

  it('creates each file row once more when the watcher picks up a ZIP added to the folder', async () => {
    const s = folderStack();
    const fake = new FakeFolder('class', codeEntries(5));
    await s.folder.openFolder(fake.handle());

    fake.write('late.zip', await zipBytes(codeEntries(40)));
    const stop = countAddedRows();
    await s.sync();
    await vi.waitFor(() => expect(s.zipFileIdAt('late.zip', 'late/code39.ts')).toBeDefined());

    // ZIP の 40 行と既にある 5 行を 1 回描くだけ (1 件ずつ描くと 45 回の描き直しになる)
    expect(stop()).toBe(45);
    expect(rows()).toHaveLength(45);
  });

  it('leaves the same list as drawing each added row', async () => {
    const files = await mixedFolder();
    const load = async (s: Stack): Promise<void> => {
      await s.folder.openFolder(new FakeFolder('class', files).handle());
    };

    const batched = await listAfter(load, false);
    // ZIP の行は同名の実フォルダ sub/ と並ぶので、ZIP のファイル名で描かれる (#836)
    expect(batched).toContain('>sub.zip<');
    expect(batched).toBe(await listAfter(load, true));
  });

  it('shows the result of a verification that finished while a slower file was still loading', async () => {
    const s = folderStack();
    const fake = new FakeFolder('class', { 'valid_proof.json': VALID, 'zz_notes.txt': 'notes' });
    // 名前の順で最後に読む平文の中身の読み込み (1 回目は一覧、2 回目が中身) を、proof の検証が終わるまで止める
    const slow = holdRead(fake, 'zz_notes.txt', 2);

    const opening = s.folder.openFolder(fake.handle());
    await slow.reachedRead;
    await s.drain();
    expect(s.tabAt('valid_proof.json').status).not.toBe('pending');
    slow.release();
    await opening;

    // 同梱ソースの有無は全ファイルを読み終えてから決まるので、行は最後の status と比べる
    expect(rows()).toEqual([
      ['valid_proof.json', s.tabAt('valid_proof.json').status],
      ['zz_notes.txt', s.tabAt('zz_notes.txt').status],
    ]);
  });

  it('keeps the rows that loaded when a ZIP in the folder fails to read, and adds it on the next watch round', async () => {
    const s = folderStack();
    const fake = new FakeFolder('class', {
      'a_proof.json': VALID,
      'b.zip': await zipBytes({ 'b.txt': 'b' }),
      'c.txt': 'c',
    });
    // ZIP の中身の読み込み (一覧の後の 2 回目) だけ読めない
    fake.beforeGetFile = (path, call) => {
      if (path === 'b.zip' && call === 2) throw new DOMException('busy', 'NotReadableError');
    };

    await s.folder.openFolder(fake.handle());
    await s.drain();
    const verified = s.tabAt('a_proof.json').status;
    const source = s.tabAt('c.txt').status;
    expect(rows()).toEqual([
      ['a_proof.json', verified],
      ['c.txt', source],
    ]);

    await s.sync();
    await vi.waitFor(() => expect(s.zipFileIdAt('b.zip', 'b/b.txt')).toBeDefined());
    expect(rows()).toEqual([
      ['b.txt', s.zipTabAt('b.zip', 'b/b.txt').status],
      ['a_proof.json', verified],
      ['c.txt', source],
    ]);
  });
});

describe('several files selected or dropped at once (#1089)', () => {
  /** AppController.handleFilesSelected と同じ取り込み (選択ダイアログ・2 か所のドロップの共通の入口) */
  function importAll(s: Stack, files: File[]): Promise<void> {
    return importFilesInOrder(s.sidebar, files, (file) => s.importFile(file));
  }

  function proofs(count: number): File[] {
    return Array.from({ length: count }, (_, i) => new File([VALID], `p${i}_proof.json`));
  }

  /** 中身の読み込みを、返した `release` を呼ぶまで止めるファイル */
  function heldFile(name: string, content: string) {
    let reached!: () => void;
    const reachedRead = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    class HeldFile extends File {
      override async text(): Promise<string> {
        reached();
        await released;
        return super.text();
      }
    }
    return { file: new HeldFile([content], name), reachedRead, release };
  }

  /** 表示名 `filename` のタブの状態 (一括の間は行がまだ描かれていないので、タブから引く) */
  function tabStatus(s: Stack, filename: string): string | undefined {
    return s.tabManager.getAllTabs().find((tab) => tab.filename === filename)?.status;
  }

  /** 中身を読もうとすると失敗するファイル (読み取り中にディスクから消えた・ロックされたなど) */
  class UnreadableFile extends File {
    override text(): Promise<string> {
      return Promise.reject(new DOMException('busy', 'NotReadableError'));
    }
  }

  it('creates as many file rows as proofs selected, for 50 and 200 proofs', async () => {
    const rowsCreated = async (count: number): Promise<number> => {
      mountVerifyIndexHtml();
      const s = folderStack();
      const stop = countAddedRows();
      await importAll(s, proofs(count));
      expect(rows()).toHaveLength(count);
      return stop();
    };

    // 1 件ずつ描き直すと 50 件で 1,275 行、200 件で 20,100 行になる
    expect(await rowsCreated(50)).toBe(50);
    expect(await rowsCreated(200)).toBe(200);
  });

  it('creates each file row once when ZIPs are selected together with single files', async () => {
    const s = folderStack();
    const stop = countAddedRows();

    await importAll(s, [
      await zipFile('first.zip', codeEntries(30)),
      new File([VALID], 'valid_proof.json'),
      await zipFile('second.zip', codeEntries(20)),
    ]);

    // ZIP ごとの一括の終わりで描くと 30 + 31 + 51 = 112 行になる
    expect(rows()).toHaveLength(51);
    expect(stop()).toBe(51);
  });

  it('draws a single selected file as one row', async () => {
    const s = folderStack();
    const stop = countAddedRows();

    await importAll(s, [new File([VALID], 'valid_proof.json')]);

    expect(rows()).toEqual([['valid_proof.json', 'pending']]);
    expect(stop()).toBe(1);
  });

  it('leaves the same list as drawing each added file, with the selected row, a ZIP and statuses', async () => {
    const load = async (s: Stack): Promise<void> => {
      // 先に入れた proof を選んでおく (続けて投入しても選択中の行のまま)
      await s.importFile(new File([VALID], 'selected_proof.json'));
      s.sidebar.setActiveFile(rowId('selected_proof.json'));
      await importAll(s, [
        new File([VALID], 'valid_proof.json'),
        new File(['{ not json'], 'broken_proof.json'),
        new File(['{"a":1}'], 'data.json'),
        await zipFile('submission.zip', {
          'other_proof.json': proofJson('other.c', 'c', 'int x;'),
          'other.c': 'DIFFERENT',
          'src/notes.txt': 'notes',
        }),
        new File(['let a = 1;'], 'code.ts'),
      ]);
    };

    const batched = await listAfter(load, false);
    expect(batched).toContain('data-active="true"');
    expect(batched).toContain('data-status="error"');
    expect(batched).toBe(await listAfter(load, true));
  });

  it('shows the result of a verification that finished while a later file was still being read', async () => {
    const s = folderStack();
    const slow = heldFile('zz_data.json', '{"a":1}');

    const importing = importAll(s, [new File([VALID], 'valid_proof.json'), slow.file]);
    await slow.reachedRead;
    await s.drain();
    const verified = tabStatus(s, 'valid_proof.json');
    expect(verified).not.toBe('pending');
    slow.release();
    await importing;

    expect(rows()).toEqual([
      ['valid_proof.json', verified],
      ['zz_data.json', 'success'],
    ]);
  });

  it('keeps the rows of the other files when one of them cannot be read', async () => {
    const s = folderStack();

    await importAll(s, [
      new File([VALID], 'a_proof.json'),
      new UnreadableFile(['{}'], 'b.json'),
      new File(['let c = 1;'], 'c.ts'),
    ]);
    await s.drain();

    const verified = tabStatus(s, 'a_proof.json');
    expect(verified).not.toBe('pending');
    expect(rows()).toEqual([
      ['a_proof.json', verified],
      ['c.ts', 'success'],
    ]);
  });

  it('draws the rows imported before a file whose import throws, and passes the error on', async () => {
    const s = folderStack();
    const fail = new File(['x'], 'fail.txt');

    await expect(
      importFilesInOrder(s.sidebar, [new File(['a'], 'a.txt'), fail], async (file) => {
        if (file === fail) throw new Error('boom');
        await s.importFile(file);
      })
    ).rejects.toThrow('boom');

    expect(rows()).toEqual([['a.txt', 'success']]);
  });
});

describe('Sidebar batch (#1079)', () => {
  const file = (id: string): SidebarFile => ({ id, filename: `${id}.txt`, status: 'success', isProof: false });
  const sidebar = (): Sidebar => new Sidebar({ onFileSelect: () => {}, onAddFile: () => {} });

  it('draws the rows added in a batch whose work throws, and draws later changes right away', () => {
    const s = sidebar();

    expect(() =>
      s.batch(() => {
        s.addFile(file('a'));
        throw new Error('boom');
      })
    ).toThrow('boom');
    expect(rows()).toEqual([['a.txt', 'success']]);

    s.addFile(file('b'));
    expect(rows()).toEqual([
      ['a.txt', 'success'],
      ['b.txt', 'success'],
    ]);
  });

  it('does not close another open batch when the same batch is closed twice', () => {
    const s = sidebar();
    const endOuter = s.beginBatch();
    const endInner = s.beginBatch();

    s.addFile(file('a'));
    endInner();
    endInner();
    expect(rows()).toEqual([]);

    endOuter();
    expect(rows()).toEqual([['a.txt', 'success']]);
  });

  it('draws a row selection made while a batch is open', () => {
    const s = sidebar();
    s.addFile(file('a'));
    const end = s.beginBatch();

    s.setActiveFile('a');

    expect(document.querySelector<HTMLElement>('#file-list .file-item[data-active="true"]')?.dataset.id).toBe('a');
    end();
  });

  it('draws a folder opened or closed while a batch is open', () => {
    const s = sidebar();
    s.addFolder({ id: 'f', name: 'folder', expanded: true });
    s.addFile({ ...file('a'), folderId: 'f' });
    const end = s.beginBatch();

    s.toggleFolder('f');

    expect(rows()).toEqual([]);
    end();
  });
});
