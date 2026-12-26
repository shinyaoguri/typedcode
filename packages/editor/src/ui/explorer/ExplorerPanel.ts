/**
 * ExplorerPanel - 左のバーの隣に出すファイルの一覧 (#1394)
 *
 * 置き場は `.workbench` の外 (`index.html` の `#explorer`)。コードへのドロップを拾う範囲 (`.workbench`。不変条件 4) に
 * 入らないので、ここへ落としたものはコードに入らず、記録もされない。落とされたときは、ブラウザがそのファイルを開いてページを
 * 離れないように、既定の動作だけを止める。
 *
 * 開閉は `localStorage` に残す (テーマと同じく、どの入口でも共通の設定)。書けない環境では、その場の開閉だけが効く。
 *
 * 状態契約 (packages/editor/docs/state-contract.md): `#explorer` の `data-open` と、一覧の行の `data-explorer-item` など。
 */

import { FileTree } from '@typedcode/app-ui/file-tree';
import { t } from '../../i18n/index.js';
import { explorerNodes, type SourceEntry, sourceTabIdOf } from './explorerNodes.js';

const OPEN_STORAGE_KEY = 'typedcode-explorer-open';

export interface ExplorerPanelDeps {
  /** 並べるソース (タブの列と同じ順) */
  getSources: () => readonly SourceEntry[];
  /** ソースの項目が選ばれた */
  onOpenSource: (tabId: string) => void;
  basePath: string;
}

export class ExplorerPanel {
  private readonly tree: FileTree;
  private readonly empty: HTMLElement;

  /** `index.html` の要素から作る。要素が無ければ null */
  static fromDocument(deps: ExplorerPanelDeps): ExplorerPanel | null {
    const panel = document.getElementById('explorer');
    const toggleButton = document.getElementById('toggle-explorer-btn');
    return panel && toggleButton ? new ExplorerPanel(panel, toggleButton, deps) : null;
  }

  private constructor(
    private readonly panel: HTMLElement,
    private readonly toggleButton: HTMLElement,
    private readonly deps: ExplorerPanelDeps
  ) {
    this.empty = panel.querySelector<HTMLElement>('[data-role="empty"]')!;
    this.tree = new FileTree({
      container: panel.querySelector<HTMLElement>('[data-role="tree"]')!,
      label: t('explorer.title'),
      onSelect: (id) => {
        const tabId = sourceTabIdOf(id);
        if (tabId) deps.onOpenSource(tabId);
      },
    });

    toggleButton.addEventListener('click', () => this.setOpen(!this.isOpen));
    panel.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      this.setOpen(false);
      toggleButton.focus();
    });
    for (const type of ['dragover', 'drop'] as const) {
      panel.addEventListener(type, (e) => {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
      });
    }

    this.applyOpen(readStoredOpen());
    this.refresh();
  }

  get isOpen(): boolean {
    return this.panel.dataset.open === 'true';
  }

  /** ソースが変わった (追加・改名・言語の変更・並べ替え・閉じる・切り替え) */
  refresh(): void {
    const nodes = explorerNodes(this.deps.getSources(), this.deps.basePath);
    this.tree.render(nodes);
    this.empty.hidden = nodes.length > 0;
  }

  private setOpen(open: boolean): void {
    this.applyOpen(open);
    try {
      localStorage.setItem(OPEN_STORAGE_KEY, String(open));
    } catch (error) {
      console.warn('[TypedCode] Failed to save the explorer state:', error);
    }
  }

  private applyOpen(open: boolean): void {
    this.panel.dataset.open = String(open);
    this.toggleButton.classList.toggle('active', open);
    this.toggleButton.setAttribute('aria-expanded', String(open));
  }
}

function readStoredOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}
