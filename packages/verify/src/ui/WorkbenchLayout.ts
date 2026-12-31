/**
 * 検証 1 件の画面の枠 (#1442): 下のパネル (`#result-panel`) とその 4 つのタブ、右のサイドバー (`#result-side`) の開閉と大きさ。
 *
 * - 開閉はタイトルバーの右端のボタンと、VS Code と同じ鍵 (Ctrl/Cmd+J・Ctrl/Cmd+Alt+B)。結果を出していない間はどちらも効かない
 *   (ボタンは隠さずに押せなくし、並びの位置を変えない。#1636)
 * - 閉じるときにフォーカスが中にあれば、開閉のボタンへ戻す (隠れた要素にあると body へ落ちる)
 * - 開閉は localStorage に覚える。右は、自分で開閉するまでは画面の幅で決める
 * - 中身は知らない。タブが見えたことを `onViewShown` で知らせ、隠れている間に描けないもの (canvas) は受け手が描く
 *
 * 状態契約 (`data-open`・`data-view`・`aria-selected`) は `docs/state-contract.md`。
 */

import { t } from '../i18n/index.js';
import { LayoutPreferencesService, type LayoutPreferences } from '../services/LayoutPreferencesService.js';

/** 下のパネルのタブ */
export type PanelView = 'process' | 'operations' | 'evidence' | 'screens';

/** これより狭い画面では、右のサイドバーを既定で閉じる */
const NARROW = '(max-width: 1099px)';

/** これより狭い画面では、右のサイドバーがコードと下のパネルの上に重なる (`_result-side.css` と同じ幅) */
const OVERLAID = '(max-width: 699px)';

export class WorkbenchLayout {
  /** パネルのタブの中身が見えるようになったとき (タブを選んだ・閉じていたパネルを開いた) */
  onViewShown?: (view: PanelView) => void;

  private readonly preferences: LayoutPreferences = LayoutPreferencesService.load();
  private readonly narrow = window.matchMedia(NARROW);
  private resultShown = false;

  private readonly panel = byId('result-panel');
  private readonly panelToggle = byId('result-panel-toggle') as HTMLButtonElement;
  private readonly panelHandle = byId('result-panel-resize-handle');
  private readonly side = byId('result-side');
  private readonly sideToggle = byId('result-side-toggle') as HTMLButtonElement;
  private readonly sideHandle = byId('result-resize-handle');
  private readonly tabs = [...this.panel.querySelectorAll<HTMLElement>('.panel-tab')];

  constructor() {
    const command = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Cmd' : 'Ctrl';
    label(this.panelToggle, t('layout.togglePanel', { key: `${command}+J` }));
    label(this.sideToggle, t('layout.toggleSide', { key: `${command}+Alt+B` }));
    this.panelToggle.addEventListener('click', () => this.togglePanel());
    this.sideToggle.addEventListener('click', () => this.toggleSide());
    document.addEventListener('keydown', (e) => this.onShortcut(e));
    this.narrow.addEventListener('change', () => this.applySide());

    for (const tab of this.tabs) {
      tab.addEventListener('click', () => this.selectView(viewOf(tab)));
      tab.addEventListener('keydown', (e) => this.onTabKey(e, tab));
    }
    // 押せるものが中に無くても、キーボードでスクロールできるようにする
    for (const area of [byId('code-preview'), ...this.tabs.slice(1).map(viewElement)]) area.tabIndex = 0;
    resizeByDragging(this.panelHandle, this.panel, 'height');
    resizeByDragging(this.sideHandle, this.side, 'width');

    this.applyPanel();
    this.applySide();
  }

  /** 結果を出している間だけ、開閉のボタンと鍵を使えるようにする */
  setResultShown(shown: boolean): void {
    this.resultShown = shown;
    this.panelToggle.disabled = !shown;
    this.sideToggle.disabled = !shown;
  }

  /** 見えているタブ。パネルを閉じていれば null */
  visibleView(): PanelView | null {
    return isOpen(this.panel) ? (this.panel.dataset.view as PanelView) : null;
  }

  /** パネルを (閉じていれば開いて) `view` のタブにし、タブへフォーカスを移す。重なっている右のサイドバーは既定に戻して閉じる */
  openView(view: PanelView): void {
    if (window.matchMedia(OVERLAID).matches) this.setSideOpen(null);
    this.setPanelOpen(true, false);
    this.selectView(view);
    this.tabOf(view).focus();
  }

  private selectView(view: PanelView): void {
    this.panel.dataset.view = view;
    for (const tab of this.tabs) {
      const selected = viewOf(tab) === view;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      viewElement(tab).hidden = !selected;
    }
    this.onViewShown?.(view);
  }

  /** タブの並びの中の移動 (WAI-ARIA の tabs。移った先をそのまま選ぶ) */
  private onTabKey(e: KeyboardEvent, tab: HTMLElement): void {
    const at = this.tabs.indexOf(tab);
    const last = this.tabs.length - 1;
    const next = { ArrowRight: at === last ? 0 : at + 1, ArrowLeft: at === 0 ? last : at - 1, Home: 0, End: last }[
      e.key
    ];
    if (next === undefined) return;
    e.preventDefault();
    this.tabs[next]!.focus();
    this.selectView(viewOf(this.tabs[next]!));
  }

  private onShortcut(e: KeyboardEvent): void {
    if (!this.resultShown || e.defaultPrevented || e.repeat || e.isComposing) return;
    // AltGr は Ctrl+Alt として届く。文字の入力なので横取りしない
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.getModifierState('AltGraph')) return;
    const letter = letterOf(e);
    const toggle =
      letter === 'j' && !e.altKey
        ? () => this.togglePanel()
        : letter === 'b' && e.altKey
          ? () => this.toggleSide()
          : null;
    if (!toggle) return;
    // ブラウザの同じ鍵 (ダウンロードの一覧など) を出さない
    e.preventDefault();
    // 開いているダイアログ (フォーカスを中に閉じ込めている) の後ろの枠は動かさない
    if (!document.activeElement?.closest('[aria-modal="true"]')) toggle();
  }

  private togglePanel(): void {
    this.setPanelOpen(!isOpen(this.panel), true);
  }

  private setPanelOpen(open: boolean, notify: boolean): void {
    if (open === this.preferences.panelOpen) return;
    this.preferences.panelOpen = open;
    LayoutPreferencesService.save(this.preferences);
    this.applyPanel();
    if (open && notify) this.onViewShown?.(this.panel.dataset.view as PanelView);
  }

  private applyPanel(): void {
    setOpen(this.panel, this.panelHandle, this.panelToggle, this.preferences.panelOpen);
  }

  private toggleSide(): void {
    this.setSideOpen(!isOpen(this.side));
  }

  private setSideOpen(open: boolean | null): void {
    this.preferences.sideOpen = open;
    LayoutPreferencesService.save(this.preferences);
    this.applySide();
  }

  private applySide(): void {
    setOpen(this.side, this.sideHandle, this.sideToggle, this.preferences.sideOpen ?? !this.narrow.matches);
  }

  private tabOf(view: PanelView): HTMLElement {
    return this.tabs.find((tab) => viewOf(tab) === view)!;
  }
}

const byId = (id: string): HTMLElement => document.getElementById(id)!;

const isOpen = (area: HTMLElement): boolean => area.dataset.open === 'true';

const viewOf = (tab: HTMLElement): PanelView => tab.dataset.view as PanelView;

/** タブが見せる中身 */
const viewElement = (tab: HTMLElement): HTMLElement => byId(tab.getAttribute('aria-controls')!);

function label(button: HTMLElement, text: string): void {
  button.title = text;
  button.setAttribute('aria-label', text);
}

/** 押した鍵の文字。Mac の Option は `key` を別の記号に変えるので、英字でなければ鍵の位置で読む */
function letterOf({ key, code }: KeyboardEvent): string {
  return (/^[a-z]$/i.test(key) ? key : code.replace(/^Key/, '')).toLowerCase();
}

function setOpen(area: HTMLElement, handle: HTMLElement, toggle: HTMLElement, open: boolean): void {
  if (!open && area.contains(document.activeElement)) toggle.focus();
  area.dataset.open = String(open);
  area.hidden = !open;
  handle.hidden = !open;
  toggle.setAttribute('aria-pressed', String(open));
}

/** 境目 `handle` をドラッグして `area` の大きさを変える。上限と下限は CSS (min-* / max-*) が決める */
function resizeByDragging(handle: HTMLElement, area: HTMLElement, dimension: 'width' | 'height'): void {
  const pointer = (e: MouseEvent): number => (dimension === 'width' ? e.clientX : e.clientY);
  handle.addEventListener('mousedown', (down) => {
    down.preventDefault();
    const size = dimension === 'width' ? area.offsetWidth : area.offsetHeight;
    const cursor = dimension === 'width' ? 'col-resize' : 'row-resize';
    handle.classList.add('dragging');
    document.body.style.cursor = cursor;
    document.body.style.userSelect = 'none';

    // 境目は area の左か上にあるので、戻す向きに動かすと広がる
    const move = (e: MouseEvent): void => {
      area.style[dimension] = `${size + pointer(down) - pointer(e)}px`;
    };
    const end = (): void => {
      handle.classList.remove('dragging');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', end);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', end);
  });
}
