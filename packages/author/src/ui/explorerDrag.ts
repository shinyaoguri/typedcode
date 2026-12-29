/**
 * エクスプローラーのドラッグ (#1509)。行を別のフォルダへ移す操作と、OS のファイル・フォルダを落として取り込む操作。
 *
 * - 落とせるのはフォルダ: フォルダの行の上ならそのフォルダ、ほかの行の上ならその行のあるフォルダ、行の無い所なら根。落とす先の
 *   フォルダの行 (根なら一覧の全体) に `data-drop-target` を付けて示す
 * - 選んだ行の 1 つを動かすと、選んだ行をまとめて動かす (#1578)
 * - 閉じたフォルダの上でしばらく待つと開く (VS Code と同じ)
 * - 行を今あるフォルダへ落としても何も起きないので、落とせる印を出さない
 */

import { type DroppedFile, readDroppedFiles } from './droppedFiles.js';
import { parentPath } from '../workspace/paths.js';
import { type ExplorerTarget, folderOf } from './explorerTree.js';

export interface ExplorerDragHandlers {
  onMove(targets: readonly ExplorerTarget[], folder: string): void;
  onImport(files: Promise<DroppedFile[]>, folder: string): void;
}

export interface ExplorerDragHost extends ExplorerDragHandlers {
  targetAt(at: EventTarget | null): ExplorerTarget | null;
  /** この位置の行をドラッグすると動く行 */
  draggedAt(at: EventTarget | null): readonly ExplorerTarget[];
  folderRow(path: string): HTMLElement | null;
  expand(path: string): void;
}

const EXPAND_DELAY_MS = 500;

export function attachExplorerDrag(body: HTMLElement, host: ExplorerDragHost): void {
  let dragged: readonly ExplorerTarget[] = [];
  let over: { folder: string; element: HTMLElement; timer: ReturnType<typeof setTimeout> | null } | null = null;

  const leave = (): void => {
    if (!over) return;
    if (over.timer !== null) clearTimeout(over.timer);
    delete over.element.dataset.dropTarget;
    over = null;
  };
  const enter = (folder: string): void => {
    const element = folder === '' ? body : (host.folderRow(folder) ?? body);
    if (over?.folder === folder && over.element === element) return;
    leave();
    const closed = element.getAttribute('aria-expanded') === 'false';
    over = {
      folder,
      element,
      timer: closed ? setTimeout(() => host.expand(folder), EXPAND_DELAY_MS) : null,
    };
    element.dataset.dropTarget = 'true';
  };
  /** 今の位置で落とせるフォルダ。落とせなければ null */
  const dropFolder = (e: DragEvent): string | null => {
    const folder = folderOf(host.targetAt(e.target));
    if (dragged.length === 0) return e.dataTransfer?.types.includes('Files') ? folder : null;
    const inside = dragged.some(({ path, role }) => role === 'folder' && `${folder}/`.startsWith(`${path}/`));
    const moves = dragged.some(({ path }) => folder !== parentPath(path));
    return moves && !inside ? folder : null;
  };

  body.addEventListener('dragstart', (e) => {
    dragged = host.draggedAt(e.target);
    if (!dragged[0] || !e.dataTransfer) return;
    e.dataTransfer.effectAllowed = 'move';
    // 何か入れないと始まらないブラウザがある。エディタに落としたときに文字が入らないよう、独自の型にする
    e.dataTransfer.setData('application/x-typedcode-path', dragged[0].path);
  });
  body.addEventListener('dragend', () => {
    dragged = [];
    leave();
  });
  body.addEventListener('dragover', (e) => {
    const folder = dropFolder(e);
    if (folder === null) {
      leave();
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = dragged.length > 0 ? 'move' : 'copy';
    enter(folder);
  });
  body.addEventListener('dragleave', (e) => {
    if (!(e.relatedTarget instanceof Node && body.contains(e.relatedTarget))) leave();
  });
  body.addEventListener('drop', (e) => {
    const folder = dropFolder(e);
    const targets = dragged;
    dragged = [];
    leave();
    if (folder === null) return;
    e.preventDefault();
    if (targets.length > 0) host.onMove(targets, folder);
    else if (e.dataTransfer) host.onImport(readDroppedFiles(e.dataTransfer), folder);
  });
}
