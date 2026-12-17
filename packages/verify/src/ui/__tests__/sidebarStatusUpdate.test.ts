// @vitest-environment happy-dom
/**
 * 検証の状態 (待ち・検証中・進み・判定・キャンセル) が変わっても、サイドバーの一覧全体を作り直さない (#1090)。
 *
 * 旧実装は `Sidebar.updateFileStatus` が状態の変わるたびに一覧全体を描き直していたので、proof が N 個の ZIP では
 * 検証中と判定の 2 回ずつで、行を延べ約 2N² 行作っていた。いまは状態が変わった行の状態の部分 (`data-status`・状態の
 * アイコン・進みのバー) だけをその場で書き換える。フォルダの行は子の状態を出さない (件数だけ) ので追従させない。
 *
 * 部分更新の結果は、同じ状態から一覧全体を描き直した結果 (行の選択と同じ描き方) と HTML で突き合わせる。行の生成数は
 * #1079 の計測と同じく `#file-list` の childList を MutationObserver で数える (時間は測らない)。組み立ては
 * `folderStack` (実物の FileController / VerificationController / Sidebar)。検証の進みは検証キューの代わりに
 * `VerificationController.handleProgress` へ直接渡す。
 */

import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runProofVerification } from '../../services/proofVerification.js';
import { Sidebar, type SidebarFile } from '../Sidebar.js';
import { folderStack, stopAllWatching, VALID } from './folderStack.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

type Stack = ReturnType<typeof folderStack>;

async function zipFile(name: string, entries: Record<string, string>): Promise<File> {
  const zip = new JSZip();
  for (const [path, content] of Object.entries(entries)) zip.file(path, content);
  return new File([(await zip.generateAsync({ type: 'uint8array' })).slice()], name);
}

/** `p0_proof.json` 〜 `p{n-1}_proof.json` (中身はどれも同じ有効な proof) */
function proofEntries(count: number): Record<string, string> {
  return Object.fromEntries(Array.from({ length: count }, (_, i) => [`p${i}_proof.json`, VALID]));
}

/** `#file-list` の直下に足されたファイル行を数え始める。返した関数で止めて、それまでの数を返す (sidebarBatch と同じ数え方) */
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

function row(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#file-list .file-item[data-id="${id}"]`);
}

/** 表示名 `filename` のタブの ID */
function tabId(s: Stack, filename: string): string {
  const id = s.tabManager.getAllTabs().find((tab) => tab.filename === filename)?.id;
  if (!id) throw new Error(`no tab for ${filename}`);
  return id;
}

/** 名前 `name` のフォルダ行の ID */
function folderId(s: Stack, name: string): string {
  const id = s.sidebar.getAllFolders().find((folder) => folder.name === name)?.id;
  if (!id) throw new Error(`no folder ${name}`);
  return id;
}

/** フォルダ `name` の開閉を `expanded` にそろえる (利用者がフォルダ行を押すのと同じ `toggleFolder`) */
function setExpanded(s: Stack, name: string, expanded: boolean): void {
  const id = folderId(s, name);
  if (s.sidebar.getAllFolders().find((folder) => folder.id === id)?.expanded !== expanded) s.sidebar.toggleFolder(id);
}

/**
 * サイドバーの状態の更新 (`updateFileStatus` / `updateFileProgress`) のたびに、更新した一覧の HTML を、同じ状態から
 * 全体を描き直した HTML (`setActiveFile` で選択中の行を選び直すと全体を描く) と比べる。食い違いを集めて返す
 */
function compareEachUpdateWithRedraw(sidebar: Sidebar): { compared: () => number; mismatches: string[] } {
  const list = document.getElementById('file-list')!;
  const mismatches: string[] = [];
  let compared = 0;
  const check = (call: string): void => {
    const updated = list.innerHTML;
    sidebar.setActiveFile(sidebar.getActiveFileId());
    compared++;
    if (updated !== list.innerHTML) mismatches.push(`${call}\n  updated: ${updated}\n  redrawn: ${list.innerHTML}`);
  };
  const updateStatus = sidebar.updateFileStatus.bind(sidebar);
  const updateProgress = sidebar.updateFileProgress.bind(sidebar);
  vi.spyOn(sidebar, 'updateFileStatus').mockImplementation((id, status, progress) => {
    updateStatus(id, status, progress);
    check(`updateFileStatus(${id}, ${status}, ${progress})`);
  });
  vi.spyOn(sidebar, 'updateFileProgress').mockImplementation((id, progress) => {
    updateProgress(id, progress);
    check(`updateFileProgress(${id}, ${progress})`);
  });
  return { compared: () => compared, mismatches };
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

describe('status updates while the proofs of a ZIP are verified (#1090)', () => {
  it('creates each file row once from opening a ZIP to the end of verification, for 50 and 200 proofs', async () => {
    const result = await runProofVerification(JSON.parse(VALID), { mode: 'fast' });
    const rowsCreated = async (count: number): Promise<number> => {
      mountVerifyIndexHtml();
      const s = folderStack();
      const stop = countAddedRows();
      await s.importFile(await zipFile('proofs.zip', proofEntries(count)));
      const ids = [...s.waiting.keys()];
      expect(ids).toHaveLength(count);

      // 検証キューと同じ順: 検証中 (状態が変わる) → 進みだけ → 判定
      for (const id of ids) s.verification.handleProgress(id, 40);
      for (const id of ids) s.verification.handleProgress(id, 80);
      for (const id of ids) s.verification.handleComplete(id, result);

      expect(rows()).toHaveLength(count);
      expect(rows().every(([, status]) => status === s.tabManager.getAllTabs()[0]!.status)).toBe(true);
      expect(rows()[0]![1]).not.toBe('pending');
      return stop();
    };

    // 状態が変わるたびに描き直すと、50 件で 50 + 2 × 50 × 50 = 5,050 行、200 件で 80,200 行になる
    expect(await rowsCreated(50)).toBe(50);
    expect(await rowsCreated(200)).toBe(200);
  });

  it('leaves the list after each status update the same as redrawing the whole list', async () => {
    const s = folderStack();
    await s.importFile(new File([VALID], 'single_proof.json'));
    await s.importFile(
      await zipFile('submission.zip', {
        'a_proof.json': VALID,
        'b_proof.json': VALID,
        'broken_proof.json': '{ not json',
        'src/c_proof.json': VALID,
        'src/deep/d_proof.json': VALID,
        'src/notes.txt': 'notes',
        'README.md': 'readme',
      })
    );
    // 選択中の行・開いたフォルダ・閉じたフォルダ (中の行は描かれていない) を作っておく
    s.sidebar.setActiveFile(tabId(s, 'a_proof.json'));
    setExpanded(s, 'src', true);
    setExpanded(s, 'deep', false);
    const [single, a, b, c, d] = [
      'single_proof.json',
      'a_proof.json',
      'b_proof.json',
      'c_proof.json',
      'd_proof.json',
    ].map((name) => tabId(s, name)) as [string, string, string, string, string];
    expect(row(c)?.style.paddingLeft).toBe('44px'); // 入れ子 (submission/src/) の行も描かれている
    expect(row(d)).toBeNull();
    const { compared, mismatches } = compareEachUpdateWithRedraw(s.sidebar);

    for (const id of [single, a, b, c, d]) s.verification.handleProgress(id, 30);
    expect(row(a)?.querySelector<HTMLElement>('.file-item-progress-bar')?.style.width).toBe('30%');
    s.verification.handleProgress(a, 60);
    s.verification.handleCancelled(b);
    s.verification.markRequeued(b);
    s.verification.handleProgress(b, 10);
    s.verification.handleError(d, 'boom');
    s.waiting.delete(d); // 検証に失敗した項目は検証キューから外れる
    await s.drain();
    // 検証の後で提出物の照合の結果が変わると、status を付け直す (#293。照合のやり直しと同じ入口)
    s.tabManager.updateTab(c, {
      associatedSourceMismatch: { filename: 'valid', additions: 1, deletions: 1, kind: 'mismatch', severity: 'error' },
    });
    s.verification.recomputeStatus(c);
    expect(row(c)?.dataset.status).toBe('error');

    expect(mismatches).toEqual([]);
    expect(compared()).toBeGreaterThanOrEqual(10);
    // 選択中の行は判定のまま残り、閉じたフォルダの中の行は開いたときに最後の状態で描かれる
    expect(row(a)?.dataset.active).toBe('true');
    expect(row(a)?.dataset.status).toBe(s.tabManager.getTab(a)?.status);
    expect(rows()).toContainEqual(['broken_proof.json', 'error']);
    setExpanded(s, 'deep', true);
    expect(row(d)?.dataset.status).toBe('error');
  });
});

describe('Sidebar status update (#1090)', () => {
  const file = (id: string, status: SidebarFile['status'] = 'pending'): SidebarFile => ({
    id,
    filename: `${id}_proof.json`,
    status,
  });
  const sidebar = (): Sidebar => new Sidebar({ onFileSelect: () => {}, onAddFile: () => {} });

  it('draws the status of a row inside a closed folder when the folder is opened', () => {
    const s = sidebar();
    s.addFolder({ id: 'f', name: 'folder', expanded: true });
    s.addFile({ ...file('a'), folderId: 'f' });
    s.toggleFolder('f');

    s.updateFileStatus('a', 'error');
    expect(rows()).toEqual([]);

    s.toggleFolder('f');
    expect(rows()).toEqual([['a_proof.json', 'error']]);
  });

  it('draws at the end of a batch a status change made during it to a row drawn before it (#1079)', () => {
    const s = sidebar();
    s.addFile(file('a'));
    const end = s.beginBatch();

    s.updateFileStatus('a', 'warning');
    end();

    expect(rows()).toEqual([['a_proof.json', 'warning']]);
  });

  it('draws at the end of a batch the status and progress of a row added and updated during it (#1079)', () => {
    const s = sidebar();
    const end = s.beginBatch();

    s.addFile(file('a'));
    s.updateFileStatus('a', 'verifying', 40);
    end();

    expect(rows()).toEqual([['a_proof.json', 'verifying']]);
    expect(row('a')?.querySelector<HTMLElement>('.file-item-progress-bar')?.style.width).toBe('40%');
  });
});
