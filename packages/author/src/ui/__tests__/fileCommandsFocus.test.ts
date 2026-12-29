// @vitest-environment happy-dom
/** 名前を決めた後のフォーカスの行き先。保存を待つ間に別の行へ移った人を、名前を決めた行へ引き戻さない (#1597) */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthorWorkspace, WorkspaceIndex } from '../../workspace/authorWorkspace.js';
import { type ExplorerHandlers, ExplorerView } from '../ExplorerView.js';
import { FileCommands, type FileCommandsHost } from '../FileCommands.js';

vi.mock('monaco-editor', () => ({}));

const indexOf = (files: string[], folders: string[] = []): WorkspaceIndex =>
  ({ problems: [], exams: [], examDefinitions: [], sebFiles: [], files, folders }) as unknown as WorkspaceIndex;
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));
const row = (path: string): HTMLElement => document.querySelector<HTMLElement>(`[data-explorer-path="${path}"]`)!;
const focusedPath = (): string | undefined => (document.activeElement as HTMLElement | null)?.dataset.explorerPath;

let view: ExplorerView;
let commands: FileCommands;
let finishSave: () => Promise<void>;

/** 保存が終わると、一覧を `after` で描き直してから `path` を返す */
function saving(after: WorkspaceIndex, path: string): () => Promise<{ ok: true; path: string }> {
  return () =>
    new Promise((resolve) => {
      finishSave = async () => {
        view.render(after, '教材', null);
        resolve({ ok: true, path });
        await settle();
      };
    });
}

/** 入力欄に名前を打って Enter を押す。保存はまだ終わらない */
function enterName(name: string): void {
  const input = document.querySelector<HTMLInputElement>('[data-inline-edit]')!;
  input.value = name;
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
}

beforeEach(() => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  document.body.replaceChildren();
  view = new ExplorerView(new Proxy({} as ExplorerHandlers, { get: () => () => undefined }));
  document.body.append(view.element);
  view.render(indexOf(['a.txt', 'b.txt']), '教材', null);
  const workspace = {
    renamedPath: () => ({ ok: true }),
    newEntryPath: () => ({ ok: true }),
    renameFile: saving(indexOf(['a.txt', 'z.txt']), 'z.txt'),
    createFolderIn: saving(indexOf(['a.txt', 'b.txt'], ['new']), 'new'),
  } as unknown as AuthorWorkspace;
  commands = new FileCommands({
    explorer: () => view,
    workspace: () => workspace,
    clearFailure: () => undefined,
  } as unknown as FileCommandsHost);
});

describe.each([
  {
    name: 'rename',
    start: () => commands.rename({ path: 'b.txt', role: 'file', missing: false }),
    value: 'z.txt',
  },
  { name: 'new folder', start: () => void commands.create('', 'new-folder'), value: 'new' },
])('focus after $name', ({ start, value }) => {
  it('moves to the named row when the person stayed in the input', async () => {
    start();
    enterName(value);
    await finishSave();
    expect(row(value)).not.toBeNull();
    expect(focusedPath()).toBe(value);
  });

  it('stays on the row the person moved to while it was being saved', async () => {
    start();
    enterName(value);
    row('a.txt').focus();
    await finishSave();
    expect(row(value)).not.toBeNull();
    expect(focusedPath()).toBe('a.txt');
  });
});
