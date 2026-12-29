/**
 * タブの右クリックのメニューと、タブを閉じる・動かす・開き直す操作 (#1576)。
 *
 * 並びと名前は VS Code のタブのメニューに合わせる。VS Code に無いのは「左へ移動」「右へ移動」で、ドラッグを使えないときの手段。
 * 当てはまらない項目は出さない (右に何も無いときの「右側を閉じる」など)。まとめて閉じるときも、確認は 1 度だけ出す。
 */

import { type MenuItem, showContextMenu } from '@typedcode/app-ui/context-menu';
import { t } from '../i18n/index.js';
import type { AuthorWorkspace } from '../workspace/authorWorkspace.js';
import { confirmDiscard } from './authorDialogs.js';
import type { EditorArea } from './EditorArea.js';
import type { GroupIndex } from './editorLayout.js';

export interface TabCommandsHost {
  readonly area: () => EditorArea | null;
  readonly workspace: () => AuthorWorkspace | null;
  revealInExplorer(path: string): void;
  notify(text: string, kind: 'info' | 'error', id: string): void;
}

export class TabCommands {
  constructor(private readonly host: TabCommandsHost) {}

  /** タブのメニュー (`path` が null なら、タブの無い所のメニュー) を出す */
  showMenu(path: string | null, group: GroupIndex, x: number, y: number): void {
    showContextMenu({
      name: 'tab',
      label: t('author.tabMenu.menu'),
      groups: [...(path === null ? this.groupItems(group) : this.tabItems(path, group)), this.reopenItems()],
      x,
      y,
    });
  }

  private tabItems(path: string, group: GroupIndex): MenuItem[][] {
    const area = this.host.area();
    const tabs = area?.layout.group(group)?.tabs ?? [];
    const at = tabs.indexOf(path);
    if (!area || at === -1) return [];
    const others = tabs.filter((tab) => tab !== path);
    const right = tabs.slice(at + 1);
    const move = (action: string, label: string, to: GroupIndex, index: number): MenuItem => ({
      action,
      label,
      run: () => area.moveTab(path, group, to, index),
    });
    return [
      [
        this.closeItem('close', t('author.editor.closeTab'), [path], group),
        ...(others.length > 0 ? [this.closeItem('close-others', t('author.tabMenu.closeOthers'), others, group)] : []),
        ...(right.length > 0 ? [this.closeItem('close-right', t('author.tabMenu.closeRight'), right, group)] : []),
        ...this.closeManyItems(tabs, group),
      ],
      [
        ...(at > 0 ? [move('move-left', t('author.tabMenu.moveLeft'), group, at - 1)] : []),
        ...(right.length > 0 ? [move('move-right', t('author.tabMenu.moveRight'), group, at + 1)] : []),
        ...(area.layout.groupCount > 1
          ? [move('move-group', t('author.tabMenu.moveGroup'), group === 0 ? 1 : 0, Number.POSITIVE_INFINITY)]
          : []),
      ],
      [
        { action: 'copy-path', label: t('author.tabMenu.copyPath'), run: () => void this.copyPath(path) },
        { action: 'reveal', label: t('author.tabMenu.reveal'), run: () => this.host.revealInExplorer(path) },
      ],
    ];
  }

  private groupItems(group: GroupIndex): MenuItem[][] {
    const tabs = this.host.area()?.layout.group(group)?.tabs ?? [];
    return tabs.length > 0 ? [this.closeManyItems(tabs, group)] : [];
  }

  private closeManyItems(tabs: readonly string[], group: GroupIndex): MenuItem[] {
    const saved = tabs.filter((path) => this.host.workspace()?.document(path)?.dirty !== true);
    return [
      ...(saved.length > 0 ? [this.closeItem('close-saved', t('author.tabMenu.closeSaved'), saved, group)] : []),
      this.closeItem('close-all', t('author.tabMenu.closeAll'), tabs, group),
    ];
  }

  private closeItem(action: string, label: string, paths: readonly string[], group: GroupIndex): MenuItem {
    return { action, label, run: () => void this.close(paths, group, true) };
  }

  private reopenItems(): MenuItem[] {
    const area = this.host.area();
    if (!area?.layout.lastClosed()) return [];
    return [{ action: 'reopen-closed', label: t('author.tabMenu.reopen'), run: () => void area.reopenClosed() }];
  }

  /** 群のタブを閉じる。もう片方の群で開いていない未保存の文書があれば、まとめて 1 度確かめる */
  async close(paths: readonly string[], group: GroupIndex, keepFocus: boolean): Promise<void> {
    const area = this.host.area();
    if (!area) return;
    const dirty = area
      .pathsOnlyIn(group)
      .filter((path) => paths.includes(path) && this.host.workspace()?.document(path)?.dirty === true);
    if (dirty.length > 0) {
      const body =
        dirty.length === 1
          ? t('author.dialogs.closeDirtyBody', { path: dirty[0]! })
          : t('author.dialogs.unsavedBody', { n: dirty.length });
      if (!(await confirmDiscard(body, t('author.dialogs.closeDiscard')))) return;
    }
    area.close(paths, group, keepFocus);
  }

  private async copyPath(path: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(path);
    } catch {
      this.host.notify(t('author.tabMenu.copyFailed', { path }), 'error', 'op-failed');
    }
  }
}
