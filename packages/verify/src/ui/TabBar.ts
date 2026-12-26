/**
 * TabBar - VSCode-like tab management with drag & drop
 */
import { TabDragReorder } from '@typedcode/app-ui/tab-drag-reorder';
import { t } from '../i18n/index.js';

export type TabStatus = 'pending' | 'verifying' | 'success' | 'noted' | 'warning' | 'error' | 'cancelled';

export interface Tab {
  id: string;
  filename: string;
  status: TabStatus;
  progress?: number; // 0-100 for verifying status
  /** proof のタブか。false (同梱ソース・画像) の success には緑の点を出さない (何も確かめていない。#1441) */
  isProof?: boolean;
}

export class TabBar {
  private container: HTMLElement;
  private tabbar: HTMLElement;

  private tabs: Map<string, Tab> = new Map();
  private tabOrder: string[] = [];
  private activeTabId: string | null = null;

  private onTabSelect: (id: string) => void;
  private onTabClose: (id: string) => void;

  /** ドラッグでの並べ替えとクリックでの選択 (app-ui。#1339) */
  private readonly dragReorder: TabDragReorder;

  constructor(callbacks: {
    onTabSelect: (id: string) => void;
    onTabClose: (id: string) => void;
  }) {
    this.onTabSelect = callbacks.onTabSelect;
    this.onTabClose = callbacks.onTabClose;

    this.container = document.getElementById('tabbar-container')!;
    this.tabbar = document.getElementById('tabbar')!;
    this.dragReorder = new TabDragReorder({
      container: this.tabbar,
      tabSelector: '.tab',
      tabIdOf: (tabEl) => tabEl.dataset.id,
      ignoreSelector: '.tab-close',
      ghost: { className: 'tab-ghost', parts: ['.tab-icon', '.tab-title'] },
      placeholderClassName: 'tab-placeholder',
      order: () => this.tabOrder,
      reorder: (from, to) => this.reorderTab(from, to),
      onClick: (id) => {
        this.setActiveTab(id);
        this.onTabSelect(id);
      },
      render: () => this.render(),
    });
  }

  addTab(tab: Tab): void {
    this.tabs.set(tab.id, tab);
    this.tabOrder.push(tab.id);
    this.show();
    this.render();
  }

  removeTab(id: string): void {
    this.tabs.delete(id);
    const orderIndex = this.tabOrder.indexOf(id);
    if (orderIndex !== -1) {
      this.tabOrder.splice(orderIndex, 1);
    }
    if (this.activeTabId === id) {
      // Select first remaining tab or hide
      this.activeTabId = this.tabOrder[0] || null;
    }
    if (this.tabs.size === 0) {
      this.hide();
    }
    this.render();
  }

  updateTabStatus(id: string, status: TabStatus, progress?: number): void {
    const tab = this.tabs.get(id);
    if (tab) {
      const statusChanged = tab.status !== status;
      tab.status = status;
      if (progress !== undefined) {
        tab.progress = progress;
      }

      // ステータスが変わった場合のみ再レンダリング
      if (statusChanged) {
        this.render();
      } else if (progress !== undefined) {
        // 進捗のみの更新は部分更新
        this.updateTabProgress(id, progress);
      }
    }
  }

  updateTabProgress(id: string, progress: number): void {
    const tab = this.tabs.get(id);
    if (tab) {
      tab.progress = progress;
      // Only update progress bar, not entire tab bar
      const progressEl = this.tabbar.querySelector(`[data-id="${id}"] .tab-progress-bar`) as HTMLElement;
      if (progressEl) {
        progressEl.style.width = `${progress}%`;
      }
    }
  }

  setActiveTab(id: string): void {
    if (this.activeTabId === id) return;
    this.activeTabId = id;
    this.render();
  }

  getActiveTabId(): string | null {
    return this.activeTabId;
  }

  hasTab(id: string): boolean {
    return this.tabs.has(id);
  }

  show(): void {
    this.container.style.display = 'block';
  }

  hide(): void {
    this.container.style.display = 'none';
  }

  /**
   * タブの順序を変更
   */
  reorderTab(fromIndex: number, toIndex: number): boolean {
    if (
      fromIndex < 0 ||
      fromIndex >= this.tabOrder.length ||
      toIndex < 0 ||
      toIndex >= this.tabOrder.length ||
      fromIndex === toIndex
    ) {
      return false;
    }

    const [movedId] = this.tabOrder.splice(fromIndex, 1);
    if (!movedId) return false;

    this.tabOrder.splice(toIndex, 0, movedId);
    return true;
  }

  private render(): void {
    const fragment = document.createDocumentFragment();

    // tabOrderに従って描画
    for (const tabId of this.tabOrder) {
      const tab = this.tabs.get(tabId);
      if (tab) {
        const tabEl = this.createTabElement(tab);
        fragment.appendChild(tabEl);
      }
    }

    this.tabbar.innerHTML = '';
    this.tabbar.appendChild(fragment);
  }

  private createTabElement(tab: Tab): HTMLElement {
    const tabEl = document.createElement('div');
    const isActive = tab.id === this.activeTabId;
    tabEl.className = `tab${isActive ? ' active' : ''}`;
    tabEl.dataset.id = tab.id;
    // 状態契約: アクティブなタブにだけ data-active="true" を付ける (それ以外は属性なし)。
    if (isActive) tabEl.dataset.active = 'true';
    // 状態契約 (verify/AGENTS.md): status は VerificationController が決めた値をそのまま出す。
    tabEl.dataset.status = tab.status;
    tabEl.dataset.filename = tab.filename;

    const icon = document.createElement('div');
    icon.className = 'tab-icon';
    icon.innerHTML = '<i class="fas fa-file-code"></i>';

    const title = document.createElement('div');
    title.className = 'tab-title';
    title.textContent = tab.filename;
    title.title = tab.filename;

    const status = document.createElement('div');
    const unmarked = tab.isProof === false && tab.status === 'success';
    status.className = unmarked ? 'tab-status' : `tab-status ${tab.status}`;

    const closeBtn = document.createElement('button');
    closeBtn.className = 'tab-close';
    closeBtn.innerHTML = '<i class="fas fa-times"></i>';
    closeBtn.title = t('common.close');

    tabEl.appendChild(icon);
    tabEl.appendChild(title);
    tabEl.appendChild(status);
    tabEl.appendChild(closeBtn);

    // Progress bar for verifying status
    if (tab.status === 'verifying') {
      const progressContainer = document.createElement('div');
      progressContainer.className = 'tab-progress';
      const progressBar = document.createElement('div');
      progressBar.className = 'tab-progress-bar';
      progressBar.style.width = `${tab.progress || 0}%`;
      progressContainer.appendChild(progressBar);
      tabEl.appendChild(progressContainer);
    }

    // Close button click
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onTabClose(tab.id);
    });

    this.dragReorder.attach(tabEl, tab.id);

    return tabEl;
  }
}
