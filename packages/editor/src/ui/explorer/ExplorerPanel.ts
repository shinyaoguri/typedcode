/**
 * ExplorerPanel - 左のバーの隣に出すファイルの一覧 (#1394 / #1395)
 *
 * 開いているソースと、実行で使うファイル (`setRunFiles` で渡されたとき) を並べる。並べ方は `explorerNodes.ts`、一覧の下の
 * 案内と理由は `RunFilesNotes.ts`。実行で使うファイルは 2 種類で、試験ではどちらも渡さない:
 * - 自由利用 (`RunFiles`。`inputKind: 'editable'`): 利用者が足したファイル (追加・削除) と最後の実行の生成物
 * - 授業・課題の作業スペース (`ClassRunFiles`。`inputKind: 'materials'`): 配られた教材 (読み取り専用) とタブごとの生成物
 *
 * 置き場は `.workbench` の外 (`index.html` の `#explorer`)。コードへのドロップを拾う範囲 (`.workbench`。不変条件 4) に
 * 入らないので、ここへ落としたものはコードに入らず、記録もされない。自由利用では落としたファイルを入力に足す。それ以外では、
 * ブラウザがそのファイルを開いてページを離れないように、既定の動作だけを止める。
 *
 * 開閉と幅は `localStorage` に残す (テーマと同じく、どの入口でも共通の設定)。書けない環境では、その場の開閉と幅だけが効く。
 * 幅は右の境目 (`#explorer-sash`) を引いて変える (#1608。app-ui の `PaneSash`)。
 *
 * 状態契約 (packages/editor/docs/state-contract.md): `#explorer` の `data-open` などと、一覧の行の `data-explorer-item` など。
 */

import { FileTree } from '@typedcode/app-ui/file-tree';
import { PaneSash } from '@typedcode/app-ui/pane-sash';
import { supportsInputFiles } from '@typedcode/code-runtime/execution';
import type { ClassRunFiles } from '../../execution/ClassRunFiles.js';
import type { RunFiles } from '../../execution/RunFiles.js';
import { t } from '../../i18n/index.js';
import { type ExplorerFiles, type ExplorerItem, explorerTree, type SourceEntry } from './explorerNodes.js';
import { RunFilesNotes } from './RunFilesNotes.js';

const OPEN_STORAGE_KEY = 'typedcode-explorer-open';
const WIDTH_STORAGE_KEY = 'typedcode-explorer-width';

export interface ExplorerPanelDeps {
  /** 並べるソース (タブの列と同じ順) */
  getSources: () => readonly SourceEntry[];
  /** ソースの項目が選ばれた */
  onOpenSource: (tabId: string) => void;
  /** ソースの「削除」が押された。null なら「削除」を出さない */
  onDeleteSource: ((tabId: string, filename: string) => void | Promise<void>) | null;
  /** Blob をファイルとして保存させる */
  download: (blob: Blob, filename: string) => void;
  basePath: string;
}

export class ExplorerPanel {
  private readonly tree: FileTree;
  private readonly empty: HTMLElement;
  private readonly picker: HTMLInputElement;
  private readonly sash: PaneSash;
  private items: ReadonlyMap<string, ExplorerItem> = new Map();
  private files: RunFiles | ClassRunFiles | null = null;
  private notes: RunFilesNotes | null = null;

  /** `index.html` の要素から作る。要素が無ければ null */
  static fromDocument(deps: ExplorerPanelDeps): ExplorerPanel | null {
    const panel = document.getElementById('explorer');
    const toggleButton = document.getElementById('toggle-explorer-btn');
    const titlebarToggle = document.getElementById('toggle-sidebar-btn');
    const sash = document.getElementById('explorer-sash');
    const workbench = document.querySelector<HTMLElement>('.workbench');
    return panel && toggleButton && titlebarToggle && sash && workbench
      ? new ExplorerPanel(panel, toggleButton, titlebarToggle, { sash, rest: workbench }, deps)
      : null;
  }

  private constructor(
    private readonly panel: HTMLElement,
    /** 左のバーのボタン */
    private readonly toggleButton: HTMLElement,
    /** タイトルバーの開閉 (#1636) */
    private readonly titlebarToggle: HTMLElement,
    border: { sash: HTMLElement; rest: HTMLElement },
    private readonly deps: ExplorerPanelDeps
  ) {
    this.empty = panel.querySelector<HTMLElement>('[data-role="empty"]')!;
    this.picker = panel.querySelector<HTMLInputElement>('[data-role="picker"]')!;
    this.tree = new FileTree({
      container: panel.querySelector<HTMLElement>('[data-role="tree"]')!,
      label: t('explorer.title'),
      onSelect: (id) => {
        const item = this.items.get(id);
        if (item?.kind === 'source') deps.onOpenSource(item.tabId);
      },
      onAction: (id, action) => this.act(this.items.get(id), action),
    });

    for (const button of [toggleButton, titlebarToggle]) {
      button.addEventListener('click', () => this.setOpen(!this.isOpen));
    }
    panel.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      this.setOpen(false);
      toggleButton.focus();
    });
    this.picker.addEventListener('change', () => {
      const selected = [...(this.picker.files ?? [])];
      this.picker.value = ''; // 同じファイルを選び直しても change が来るように
      this.addInputs(selected);
    });
    for (const type of ['dragenter', 'dragover'] as const) panel.addEventListener(type, (e) => this.onDrag(e));
    panel.addEventListener('dragleave', (e) => {
      if (!(e.relatedTarget instanceof Node && panel.contains(e.relatedTarget))) delete panel.dataset.dropTarget;
    });
    panel.addEventListener('drop', (e) => {
      if (this.onDrag(e)) this.addInputs([...(e.dataTransfer?.files ?? [])]);
      delete panel.dataset.dropTarget;
    });

    this.sash = new PaneSash({
      ...border,
      pane: panel,
      storageKey: WIDTH_STORAGE_KEY,
      isOpen: () => this.isOpen,
      setOpen: (open) => this.setOpen(open),
    });
    this.applyOpen(readStoredOpen());
    this.refresh();
  }

  get isOpen(): boolean {
    return this.panel.dataset.open === 'true';
  }

  /** 開いて、一覧の先頭の項目へフォーカスを移す */
  reveal(): void {
    this.setOpen(true);
    this.panel.querySelector<HTMLElement>('[role="treeitem"]')?.focus();
  }

  /** 実行で使うファイルを並べ始める (実行の配線が 1 回だけ呼ぶ) */
  setRunFiles(files: RunFiles | ClassRunFiles): void {
    this.files = files;
    this.notes = new RunFilesNotes(files.inputKind);
    this.panel.querySelector('.explorer-body')?.append(this.notes.element);
    this.panel.dataset.runFilesInputs = files.inputKind;
    files.subscribe(() => this.refresh());
    this.refresh();
  }

  /** ソースかファイルが変わった (追加・改名・言語の変更・並べ替え・閉じる・切り替え・実行) */
  refresh(): void {
    const sources = this.deps.getSources();
    const files = this.currentFiles();
    const { nodes, items } = explorerTree(sources, files, {
      basePath: this.deps.basePath,
      canDeleteSources: this.deps.onDeleteSource !== null,
    });
    this.items = items;
    this.tree.render(nodes);
    this.empty.hidden = nodes.length > 0;
    if (files) this.renderNotes(files, sources.find(({ active }) => active) ?? null);
  }

  private currentFiles(): ExplorerFiles | null {
    const { files } = this;
    if (!files) return null;
    if (files.inputKind === 'editable') return { kind: 'editable', inputs: files.inputs, written: files.written };
    return {
      kind: 'materials',
      problems: files.problems(),
      problemIdOf: (tabId) => files.problemIdOf(tabId),
      outputOf: (tabId) => files.outputOf(tabId),
    };
  }

  private renderNotes(files: ExplorerFiles, active: SourceEntry | null): void {
    if (!this.notes) return;
    const supported = active !== null && supportsInputFiles(active.language);
    this.panel.dataset.runFilesSupported = String(supported);
    if (this.files?.inputKind === 'editable') {
      const { inputs, written, outputIssues, notCarried } = this.files;
      const hasFiles = inputs.length + written.length > 0;
      this.notes.render({ unsupported: !supported && hasFiles, hasFiles, outputIssues, notCarried });
      return;
    }
    if (files.kind !== 'materials') return;
    // 教材の無い配布物では、使い方の案内ごと出さない
    const hasMaterials = files.problems.some(({ materials }) => materials.length > 0);
    this.notes.element.hidden = !hasMaterials;
    const problemId = active && files.problemIdOf(active.tabId);
    const own = files.problems.find((problem) => problem.problemId === problemId);
    this.notes.render({
      unsupported: !supported && (own?.materials.length ?? 0) > 0,
      hasFiles: hasMaterials,
      outputIssues: (active && files.outputOf(active.tabId)?.issues) ?? [],
      notCarried: [],
    });
  }

  private act(item: ExplorerItem | undefined, action: string): void {
    const { files, notes } = this;
    if (item?.kind === 'source' && action === 'delete') void this.deps.onDeleteSource?.(item.tabId, item.filename);
    if (!item || !files || !notes) return;
    if (files.inputKind === 'editable') {
      if (action === 'add') this.picker.click();
      else if ((item.kind === 'input' || item.kind === 'output') && action === 'remove') {
        notes.showError([]);
        files.remove(item.path);
        return;
      }
    } else if (item.kind === 'material') {
      // 教材は押したときに IndexedDB から読み、SHA-256 を確かめてから保存させる
      notes.showError([]);
      void files.readMaterial(item.problemId, item.path).then((read) => {
        if ('bytes' in read) this.save(item.path, read.bytes);
        else notes.showError([{ code: read.reason, path: item.path }]);
      });
    }
    if (item.kind === 'output') this.save(item.path, item.bytes);
  }

  private save(path: string, bytes: Uint8Array): void {
    // 中身は渡された範囲だけを写す (大きなバッファの一部でもよいように)
    this.deps.download(new Blob([bytes.slice()]), path.split('/').at(-1)!);
  }

  private addInputs(selected: readonly File[]): void {
    const { files, notes } = this;
    if (files?.inputKind !== 'editable' || !notes || selected.length === 0) return;
    notes.showError([]);
    void files.addInputs(selected).then((issues) => notes.showError(issues));
  }

  /** ブラウザの既定の動作を止める。入力に足せるファイルを運んでいれば true */
  private onDrag(e: DragEvent): boolean {
    e.preventDefault();
    const accepts = this.files?.inputKind === 'editable' && (e.dataTransfer?.types.includes('Files') ?? false);
    if (e.dataTransfer) e.dataTransfer.dropEffect = accepts ? 'copy' : 'none';
    if (accepts) this.panel.dataset.dropTarget = 'true';
    return accepts;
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
    this.titlebarToggle.setAttribute('aria-pressed', String(open));
    this.sash.refresh();
  }
}

function readStoredOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}
