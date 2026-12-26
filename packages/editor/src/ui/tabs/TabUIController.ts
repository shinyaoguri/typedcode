/**
 * TabUIController - タブUIのDOM操作を管理
 * タブの作成、更新、ファイル名編集、言語アイコン表示を制御
 */

import type { TabManager, TabState } from './TabManager.js';
import { escapeHtml, isCHeaderFilename } from '@typedcode/shared';
import { FILE_EXTENSIONS } from '../../config/SupportedLanguages.js';
import { t } from '../../i18n/index.js';
import { showStaticDialog } from '@typedcode/app-ui/dialog-a11y';
import { TabDragReorder } from '@typedcode/app-ui/tab-drag-reorder';
import { languageIcon } from './languageIcon.js';

/** C のヘッダのタブに見せる拡張子 (#713) */
const C_HEADER_EXTENSION = '.h';

/**
 * タブに描く名前の 2 つの部分 (`.tab-filename` と `.tab-extension`)。つなげると tabFullFilename と一致する。
 *
 * `tab.filename` は拡張子なし (`Untitled-1`) でも拡張子込み (class の starter・テンプレート・exam の
 * `p1.c`、改名で入れた `q.c`) でも入ってくるので、既にその言語の拡張子で終わっていれば name から外す
 * (外さずに拡張子を並べると `p1.c.c` と見える。#828)。別の拡張子 (`a.py` の c タブ) は name に残す。
 * C のヘッダ (言語 `c` で `.h` で終わる名前。shared の `isCHeaderFilename`) は拡張子を `.h` にする (`add.h` →
 * `add` + `.h`。#713)。export の ZIP の名前 (`withLanguageExtension`) と同じ規則で、`add.h.c` と見せない。
 */
export function tabDisplayParts(tab: Pick<TabState, 'filename' | 'language'>): { name: string; extension: string } {
  if (isCHeaderFilename(tab.filename, tab.language)) {
    return { name: tab.filename.slice(0, -C_HEADER_EXTENSION.length), extension: C_HEADER_EXTENSION };
  }
  const extension = `.${FILE_EXTENSIONS[tab.language] ?? 'txt'}`;
  const name = tab.filename.endsWith(extension) ? tab.filename.slice(0, -extension.length) : tab.filename;
  return { name, extension };
}

/**
 * タブの完全なファイル名 (拡張子込み)。状態契約の `data-filename` と dev フック `__tcTestSnapshot` の
 * filename はこの表現に揃える。タブに見える文字と出どころを 1 つにするため、tabDisplayParts をつなげて作る
 * (#828)。拡張子は 1 つだけ付く (`ProofExporter` の ZIP 内ファイル名の補正と同じ形。#441)。
 */
export function tabFullFilename(tab: Pick<TabState, 'filename' | 'language'>): string {
  const { name, extension } = tabDisplayParts(tab);
  return `${name}${extension}`;
}

export interface TabUIControllerOptions {
  container: HTMLElement;
  tabManager: TabManager;
  basePath: string;
  /** タブの列を描き直した後に呼ぶ。同じ並びを出す所 (エクスプローラー。#1394) が、列と食い違わないように追従する */
  onRender?: () => void;
}

export class TabUIController {
  private container: HTMLElement;
  private tabManager: TabManager;
  private basePath: string;
  private readonly onRender: (() => void) | undefined;

  /** ドラッグでの並べ替えとクリックの見分け (app-ui。#1339) */
  private readonly dragReorder: TabDragReorder;

  /** ダブルクリック検出用 */
  private lastClickTime = 0;
  private lastClickTabId: string | null = null;
  private static readonly DOUBLE_CLICK_DELAY = 300;

  constructor(options: TabUIControllerOptions) {
    this.container = options.container;
    this.tabManager = options.tabManager;
    this.basePath = options.basePath;
    this.onRender = options.onRender;
    this.dragReorder = new TabDragReorder({
      container: this.container,
      tabSelector: '.editor-tab',
      tabIdOf: (tabEl) => tabEl.dataset.tabId,
      // 閉じるボタンとファイル名の編集中は除外
      ignoreSelector: '.tab-close-btn, .tab-filename-input',
      ghost: { className: 'editor-tab-ghost', parts: ['.tab-icon', '.tab-filename', '.tab-extension'] },
      placeholderClassName: 'editor-tab-placeholder',
      trailingSelector: '.add-tab-btn',
      order: () => this.tabManager.getAllTabs().map((tab) => tab.id),
      reorder: (from, to) => this.tabManager.reorderTab(from, to),
      onClick: (tabId) => this.handleTabClick(tabId),
      render: () => this.updateUI(),
    });
  }

  /**
   * 次の Untitled 番号を取得
   */
  getNextUntitledNumber(): number {
    const tabs = this.tabManager.getAllTabs();
    const untitledNumbers: number[] = [];
    for (const tab of tabs) {
      const match = tab.filename.match(/^Untitled-(\d+)$/i);
      if (match) {
        untitledNumbers.push(parseInt(match[1]!, 10));
      }
    }
    if (untitledNumbers.length === 0) return 1;
    return Math.max(...untitledNumbers) + 1;
  }

  /**
   * タブUI要素を生成
   */
  createTabElement(tab: TabState): HTMLElement {
    const tabEl = document.createElement('div');
    tabEl.className = 'editor-tab';
    tabEl.dataset.tabId = tab.id;

    const isActive = this.tabManager.getActiveTab()?.id === tab.id;
    if (isActive) {
      tabEl.classList.add('active');
    }
    // 状態契約 (packages/editor/AGENTS.md「状態契約」)。E2E は class や翻訳テキストではなくこれを読む
    tabEl.dataset.active = String(isActive);
    tabEl.dataset.filename = tabFullFilename(tab);
    tabEl.dataset.language = tab.language;
    tabEl.dataset.verification = tab.verificationState;
    // 見える文字 (name + extension) と data-filename は同じ分け方から作る (#828)
    const parts = tabDisplayParts(tab);

    // SVGアイコンがあればimgタグ、なければFont Awesomeのデフォルトアイコン
    const icon = languageIcon(tab.language, this.basePath);
    const iconHtml =
      'src' in icon
        ? `<img src="${icon.src}" class="tab-icon" alt="${tab.language}" />`
        : `<i class="${icon.className} tab-icon"></i>`;

    // 認証状態のインジケーター
    const verificationIndicator = this.createVerificationIndicator(tab);

    tabEl.innerHTML = `
      ${iconHtml}
      <span class="tab-filename">${escapeHtml(parts.name)}</span>
      <span class="tab-extension">${escapeHtml(parts.extension)}</span>
      ${verificationIndicator}
      <button class="tab-close-btn" title="Close Tab"><i class="fas fa-times"></i></button>
    `;

    // 閉じるボタン
    const closeBtn = tabEl.querySelector('.tab-close-btn');
    closeBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const targetTab = this.tabManager.getTab(tab.id);
      const tabName = targetTab ? tabFullFilename(targetTab) : t('tabs.untitled');
      this.showTabCloseConfirmDialog(tab.id, tabName);
    });

    this.dragReorder.attach(tabEl, tab.id);

    return tabEl;
  }

  /**
   * 認証状態のインジケーターHTMLを生成
   */
  private createVerificationIndicator(tab: TabState): string {
    if (tab.verificationState === 'verified') {
      const timestamp = tab.verificationDetails?.timestamp
        ? new Date(tab.verificationDetails.timestamp).toLocaleString()
        : '';
      const tooltip = timestamp ? `✓ ${t('tabs.verifiedTooltip')}\n${timestamp}` : `✓ ${t('tabs.verifiedTooltip')}`;
      return `<span class="tab-verification verified" title="${tooltip}"></span>`;
    } else if (tab.verificationState === 'failed') {
      const timestamp = tab.verificationDetails?.timestamp
        ? new Date(tab.verificationDetails.timestamp).toLocaleString()
        : '';
      const reason = tab.verificationDetails?.failureReason;
      const reasonText =
        reason === 'timeout'
          ? t('tabs.failureTimeout')
          : reason === 'network_error'
            ? t('tabs.failureNetworkError')
            : reason === 'challenge_failed'
              ? t('tabs.failureChallengeFailed')
              : reason === 'token_acquisition_failed'
                ? t('tabs.failureTokenFailed')
                : t('tabs.failureUnknown');
      const tooltip = `✗ ${t('tabs.failedTooltip')}\n${reasonText}${timestamp ? `\n${timestamp}` : ''}`;
      return `<span class="tab-verification failed" title="${tooltip}"></span>`;
    }
    return '';
  }

  /**
   * タブUIを更新
   */
  updateUI(): void {
    // add-tab-btn を保持（Chrome-style: タブコンテナ内に配置）
    const addTabBtn = this.container.querySelector('.add-tab-btn');

    // タブ要素のみを削除（add-tab-btn は保持）
    const tabElements = this.container.querySelectorAll('.editor-tab');
    for (const el of tabElements) el.remove();

    // add-tab-btn の前にタブを挿入
    for (const tab of this.tabManager.getAllTabs()) {
      const tabEl = this.createTabElement(tab);
      if (addTabBtn) {
        this.container.insertBefore(tabEl, addTabBtn);
      } else {
        this.container.appendChild(tabEl);
      }
    }
    this.onRender?.();
  }

  /**
   * ファイル名編集モードを開始
   */
  startFilenameEdit(tabEl: HTMLElement, tabId: string): void {
    const filenameSpan = tabEl.querySelector('.tab-filename') as HTMLElement | null;
    if (!filenameSpan) return;
    const extensionSpan = tabEl.querySelector('.tab-extension') as HTMLElement | null;

    const tab = this.tabManager.getTab(tabId);
    if (!tab) return;

    // 入力欄には保存されている名前をそのまま出し、確定した入力もそのまま renameTab に渡す
    // (tab.filename の意味は変えない。問題の照合キー・document.title・export 名が読む)
    const currentName = tab.filename;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'tab-filename-input';
    input.value = currentName;

    const finishEdit = (): void => {
      const newName = input.value.trim() || 'untitled';
      this.tabManager.renameTab(tabId, newName);
      // renameTab の onTabUpdate が updateUI で描き直さない構成でも表示と契約が古い名前を指さないよう、
      // 見える文字と data-filename をここで同じ分け方から更新する (描き直す構成では tabEl は DOM から外れていて無害)
      const renamed = this.tabManager.getTab(tabId);
      if (renamed) this.applyTabName(tabEl, renamed);
      filenameSpan.style.display = '';
      if (extensionSpan) extensionSpan.style.display = '';
      input.remove();
    };

    input.addEventListener('blur', finishEdit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        input.blur();
      } else if (e.key === 'Escape') {
        input.value = currentName;
        input.blur();
      }
    });

    filenameSpan.style.display = 'none';
    // 保存されている名前が拡張子込み (p1.c) なら、入力欄の右に拡張子を並べると編集中だけ p1.c.c と見えるので隠す
    if (extensionSpan && tabDisplayParts(tab).name !== tab.filename) extensionSpan.style.display = 'none';
    filenameSpan.parentElement?.insertBefore(input, filenameSpan);
    input.focus();
    input.select();
  }

  /** タブ要素 1 つに、見える名前 (`.tab-filename` + `.tab-extension`) と `data-filename` を当てる */
  private applyTabName(tabEl: HTMLElement, tab: Pick<TabState, 'filename' | 'language'>): void {
    const { name, extension } = tabDisplayParts(tab);
    const filenameSpan = tabEl.querySelector('.tab-filename');
    const extensionSpan = tabEl.querySelector('.tab-extension');
    if (filenameSpan) filenameSpan.textContent = name;
    if (extensionSpan) extensionSpan.textContent = extension;
    tabEl.dataset.filename = tabFullFilename(tab);
  }

  /** タブを動かさずに押して離した。1 回目はタブを切り替え、続けて押せばファイル名の編集を始める */
  private handleTabClick(tabId: string): void {
    const now = Date.now();
    const isDoubleClick =
      tabId === this.lastClickTabId && now - this.lastClickTime < TabUIController.DOUBLE_CLICK_DELAY;

    if (isDoubleClick) {
      this.lastClickTime = 0;
      this.lastClickTabId = null;
      // 離したときに描き直しているので、いまの要素を取る
      const tabEl = this.container.querySelector<HTMLElement>(`[data-tab-id="${tabId}"]`);
      if (tabEl) this.startFilenameEdit(tabEl, tabId);
      return;
    }
    this.lastClickTime = now;
    this.lastClickTabId = tabId;
    this.tabManager.switchTab(tabId);
  }

  /**
   * タブを閉じる確認ダイアログを表示
   */
  private showTabCloseConfirmDialog(tabId: string, tabName: string): void {
    const dialog = document.getElementById('tab-close-dialog');
    const filenameEl = document.getElementById('tab-close-filename');
    const cancelBtn = document.getElementById('tab-close-cancel-btn');
    const confirmBtn = document.getElementById('tab-close-confirm-btn');

    if (!dialog || !cancelBtn || !confirmBtn) {
      // ダイアログが存在しない場合はフォールバック
      if (confirm(t('tabs.closeConfirm', { tabName }))) {
        this.tabManager.closeTab(tabId);
      }
      return;
    }

    // ファイル名を設定
    if (filenameEl) {
      filenameEl.textContent = `「${tabName}」`;
    }

    // a11y (#305): 名前付きの modal dialog にし、初期フォーカスは取り消し側 (破壊的な操作)。
    // キャンセル・overlay・Escape・確定のどれも同じ冪等な close を通り、リスナーはそこで解放される。
    // 復帰先は起点の × だが、タブ列は描き直しで要素が入れ替わり、確定ではタブごと消えるので、
    // 閉じた時点で同じタブの × → アクティブなタブの × → 「+」の順に引き直す
    const container = this.container;
    const a11y = showStaticDialog(dialog, {
      initialFocus: cancelBtn,
      fallbackFocus: () =>
        container.querySelector<HTMLElement>(`.editor-tab[data-tab-id="${CSS.escape(tabId)}"] .tab-close-btn`) ??
        container.querySelector<HTMLElement>('.editor-tab[data-active="true"] .tab-close-btn') ??
        container.querySelector<HTMLElement>('.add-tab-btn'),
      onRequestClose: () => close(false),
    });

    const handleOverlayClick = (e: MouseEvent): void => {
      if (e.target === dialog) close(false);
    };
    const handleCancel = (): void => close(false);
    const handleConfirm = (): void => close(true);

    let closed = false;
    const close = (confirmed: boolean): void => {
      if (closed) return;
      closed = true;
      cancelBtn.removeEventListener('click', handleCancel);
      confirmBtn.removeEventListener('click', handleConfirm);
      dialog.removeEventListener('click', handleOverlayClick);
      // 確定はタブを閉じて (タブ列が描き直されて) から、フォーカスを戻す
      if (confirmed) this.tabManager.closeTab(tabId);
      a11y.close();
    };

    cancelBtn.addEventListener('click', handleCancel);
    confirmBtn.addEventListener('click', handleConfirm);
    dialog.addEventListener('click', handleOverlayClick);
  }

  /**
   * リソースを解放
   */
  dispose(): void {
    this.dragReorder.cancel();
    this.container.innerHTML = '';
  }
}
