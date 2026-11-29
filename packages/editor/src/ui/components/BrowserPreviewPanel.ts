/**
 * BrowserPreviewPanel - ブラウザプレビューパネルの表示・リサイズ制御
 * HTML/CSS/JSタブを統合してiframeでプレビュー表示
 *
 * 隔離 (#291): プレビュー iframe は index.html で
 * `sandbox="allow-scripts allow-modals allow-forms"` (allow-same-origin なし) を持つため、
 * 中身は opaque origin で動き親 DOM・localStorage・IndexedDB (proof の保存先) に届かない。
 * 親からも contentWindow の中身には触れないので、スクロール位置の保存/復帰は
 * postMessage ブリッジ (PREVIEW_BRIDGE_SCRIPT) で行う。内容の投入は srcdoc に一本化する
 * (#299: src と srcdoc を混在させると残った srcdoc が優先されて再表示が空になる)。
 *
 * 試験ではプレビューを無効にする (#723): srcdoc に meta CSP を入れても WebRTC (STUN の UDP) は
 * Chromium で止まらないので、外部への通信を確実に止める手段として描くこと自体をしない。
 */

import type { TabManager, TabState } from '../tabs/TabManager.js';
import type * as monaco from 'monaco-editor';
import { escapeHtml } from '@typedcode/shared';
import { tabFullFilename } from '../tabs/TabUIController.js';
import { t } from '../../i18n/index.js';

/** プレースホルダーの文言の i18n キー (通常 / 試験で無効)。`data-i18n` に入れて言語切替に追従させる */
const PLACEHOLDER_KEY_NO_HTML = 'preview.noHtml';
const PLACEHOLDER_KEY_DISABLED = 'preview.disabledInExam';

/** プレビュー → 親: 現在のスクロール位置 */
const MSG_SCROLL = 'tc-preview-scroll';
/** 親 → プレビュー: 再描画後に復帰させるスクロール位置 */
const MSG_RESTORE = 'tc-preview-restore';

/**
 * プレビュー HTML の末尾に注入するブリッジ。スクロールのたびに位置を親へ送り、
 * 親からの復帰要求 (送信元が親 window のものだけ) で scrollTo する。
 * 先頭に入れると `<!DOCTYPE html>` より前になり quirks mode に落ちるので必ず末尾に付ける。
 * opaque origin からは親の origin を指定できないため targetOrigin は '*' (送るのは座標だけ)。
 */
const PREVIEW_BRIDGE_SCRIPT = `<script data-typedcode-preview-bridge>(function () {
  addEventListener('scroll', function () {
    parent.postMessage({ type: '${MSG_SCROLL}', x: scrollX, y: scrollY }, '*');
  }, { passive: true });
  addEventListener('message', function (e) {
    var d = e.data;
    if (e.source !== parent || !d || d.type !== '${MSG_RESTORE}') return;
    if (typeof d.x === 'number' && typeof d.y === 'number') scrollTo(d.x, d.y);
  });
})();</script>`;

export interface BrowserPreviewPanelOptions {
  /** パネルID */
  panelId: string;
  /** トグルボタンID */
  toggleButtonId: string;
  /** 閉じるボタンID */
  closeButtonId: string;
  /** 更新ボタンID */
  refreshButtonId: string;
  /** リサイズハンドルID */
  resizeHandleId: string;
  /** エディタコンテナ要素 */
  editorContainer: HTMLElement;
  /** TabManagerを取得するゲッター */
  getTabManager: () => TabManager | null;
  /**
   * タブの言語でプレビューを始めてよいか (#727。試験の許可言語)。省略時は制限なし。
   * 許可されない HTML タブは描かない (保存状態の復元や直接の状態変更で html になったタブを含む)
   */
  isTabLanguageAllowed?: (tab: TabState) => boolean;
  /**
   * プレビューそのものを無効にするか (#723。試験)。省略時は無効にしない。
   * 真の間は HTML タブの有無・許可言語より先に判定し、srcdoc を一切入れない
   */
  isPreviewDisabled?: () => boolean;
}

/**
 * `#browser-preview[data-preview-state]` の値 (状態契約。#727)。
 * - rendered: HTML タブを描いた
 * - empty: HTML タブが無い (プレースホルダー)
 * - not-allowed: HTML タブはあるが、どれも許可されない言語なので描かない (プレースホルダー)
 * - disabled: プレビュー自体が無効 (試験。#723)。HTML タブの有無を問わず描かない (専用の文言のプレースホルダー)
 */
export type PreviewState = 'rendered' | 'empty' | 'not-allowed' | 'disabled';

export class BrowserPreviewPanel {
  private options: BrowserPreviewPanelOptions | null = null;
  private panelEl: HTMLElement | null = null;
  private toggleBtn: HTMLElement | null = null;
  private closeBtn: HTMLElement | null = null;
  private refreshBtn: HTMLElement | null = null;
  private resizeHandle: HTMLElement | null = null;
  private iframe: HTMLIFrameElement | null = null;
  private placeholder: HTMLElement | null = null;
  private filenameEl: HTMLElement | null = null;
  private editorContainer: HTMLElement | null = null;

  // 表示状態
  private _isVisible = false;

  // リサイズ状態
  private isResizing = false;
  private startX = 0;
  private startWidth = 0;

  // バインドされたイベントハンドラ
  private boundMouseMove: ((e: MouseEvent) => void) | null = null;
  private boundMouseUp: (() => void) | null = null;

  // デバウンス
  private updateDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly DEBOUNCE_MS = 300;

  // スクロール位置保存 (プレビューから postMessage で受け取った最新値)
  private lastScrollPosition = { x: 0, y: 0 };
  private boundMessage: ((e: MessageEvent) => void) | null = null;

  // Monacoモデル変更リスナーのdispose関数
  private modelChangeDisposables: monaco.IDisposable[] = [];

  /**
   * パネルを初期化
   */
  initialize(options: BrowserPreviewPanelOptions): boolean {
    this.options = options;
    this.editorContainer = options.editorContainer;

    // DOM要素を取得
    this.panelEl = document.getElementById(options.panelId);
    this.toggleBtn = document.getElementById(options.toggleButtonId);
    this.closeBtn = document.getElementById(options.closeButtonId);
    this.refreshBtn = document.getElementById(options.refreshButtonId);
    this.resizeHandle = document.getElementById(options.resizeHandleId);
    this.iframe = document.getElementById('preview-iframe') as HTMLIFrameElement;
    this.placeholder = document.getElementById('preview-placeholder');
    this.filenameEl = document.getElementById('preview-filename');

    if (!this.panelEl) {
      console.error('[BrowserPreviewPanel] Panel element not found');
      return false;
    }

    // イベントリスナーを設定
    this.setupToggleButton();
    this.setupCloseButton();
    this.setupRefreshButton();
    this.setupResizeHandle();
    this.setupContentObserver();
    this.setupScrollBridge();

    console.log('[BrowserPreviewPanel] Initialized');
    return true;
  }

  /**
   * 表示状態を取得
   */
  get isVisible(): boolean {
    return this._isVisible;
  }

  /**
   * トグルボタンのセットアップ
   */
  private setupToggleButton(): void {
    if (this.toggleBtn) {
      this.toggleBtn.addEventListener('click', () => {
        this.toggle();
      });
    }
  }

  /**
   * 閉じるボタンのセットアップ
   */
  private setupCloseButton(): void {
    if (this.closeBtn) {
      this.closeBtn.addEventListener('click', () => {
        this.hide();
      });
    }
  }

  /**
   * 更新ボタンのセットアップ
   */
  private setupRefreshButton(): void {
    if (this.refreshBtn) {
      this.refreshBtn.addEventListener('click', () => {
        this.refresh();
      });
    }
  }

  /**
   * トグルボタンの状態を更新
   */
  private updateToggleButtonState(): void {
    if (this._isVisible) {
      this.toggleBtn?.classList.add('active');
    } else {
      this.toggleBtn?.classList.remove('active');
    }
  }

  /**
   * パネルを表示
   */
  show(): void {
    if (!this.panelEl) return;

    this._isVisible = true;
    this.panelEl.classList.add('visible');
    this.editorContainer?.classList.add('with-preview');
    this.updateToggleButtonState();
    this.refresh();
  }

  /**
   * パネルを非表示
   */
  hide(): void {
    if (!this.panelEl) return;

    this._isVisible = false;
    this.panelEl.classList.remove('visible');
    this.editorContainer?.classList.remove('with-preview');

    // リサイズで設定されたインラインスタイルをクリア
    this.panelEl.style.flex = '';
    this.panelEl.style.minWidth = '';

    this.updateToggleButtonState();
  }

  /**
   * パネルをトグル
   */
  toggle(): void {
    if (this._isVisible) {
      this.hide();
    } else {
      this.show();
    }
  }

  /**
   * プレビューを更新
   */
  refresh(): void {
    if (!this._isVisible) return;

    const result = this.generatePreviewContent();

    if ('state' in result) {
      // HTMLファイルがない (許可されない・プレビューが無効) 場合はプレースホルダーを表示
      this.showPlaceholder(result.state === 'disabled' ? PLACEHOLDER_KEY_DISABLED : PLACEHOLDER_KEY_NO_HTML);
      this.updateFilename('');
      this.panelEl?.setAttribute('data-preview-state', result.state);
      return;
    }

    this.panelEl?.setAttribute('data-preview-state', 'rendered');
    this.hidePlaceholder();
    this.updateFilename(result.filename);
    this.setIframeContent(result.html);
  }

  /**
   * ヘッダーのファイル名を更新
   */
  private updateFilename(filename: string): void {
    if (this.filenameEl) {
      this.filenameEl.textContent = filename;
    }
  }

  /**
   * プレースホルダーを表示
   */
  private showPlaceholder(messageKey: string): void {
    if (this.iframe) {
      // srcdoc = '' では属性が残り、後の投入と混在しうる (#299)。属性ごと外して
      // about:blank に戻す (前の内容のスクリプトもここで止まる)。
      this.iframe.removeAttribute('srcdoc');
      this.iframe.src = 'about:blank';
      this.iframe.style.display = 'none';
    }
    // 次に表示する HTML は別物なので位置は持ち越さない
    this.lastScrollPosition = { x: 0, y: 0 };
    if (this.placeholder) {
      this.placeholder.style.display = 'flex';
      // 文言は data-i18n ごと差し替える (言語切替の updateDOMTranslations でも同じ文言が出る)
      const message = this.placeholder.querySelector('p');
      if (message && message.getAttribute('data-i18n') !== messageKey) {
        message.setAttribute('data-i18n', messageKey);
        message.textContent = t(messageKey);
      }
    }
  }

  /**
   * プレースホルダーを非表示
   */
  private hidePlaceholder(): void {
    if (this.iframe) {
      this.iframe.style.display = 'block';
    }
    if (this.placeholder) {
      this.placeholder.style.display = 'none';
    }
  }

  /**
   * iframeにコンテンツを設定
   * srcdoc だけを使う (Blob URL / src は使わない)。srcdoc の再代入で毎回再読込される。
   */
  private setIframeContent(content: string): void {
    if (!this.iframe) return;

    this.iframe.srcdoc = content + PREVIEW_BRIDGE_SCRIPT;

    // ロード後にスクロール位置を復元
    this.iframe.onload = () => {
      this.restoreScrollPosition();
    };
  }

  /**
   * プレビューからのスクロール位置通知を受け取るリスナーを登録
   */
  private setupScrollBridge(): void {
    this.boundMessage = this.handlePreviewMessage.bind(this);
    window.addEventListener('message', this.boundMessage);
  }

  /**
   * プレビューからのメッセージを処理 (スクロール位置の保存)
   * 送信元がプレビュー iframe の window であることと型・値を検査してから採用する
   * (opaque origin なので e.origin は 'null'。識別は e.source で行う)。
   */
  private handlePreviewMessage(e: MessageEvent): void {
    if (!this.iframe?.contentWindow || e.source !== this.iframe.contentWindow) return;

    const data: unknown = e.data;
    if (typeof data !== 'object' || data === null) return;
    const { type, x, y } = data as { type?: unknown; x?: unknown; y?: unknown };
    if (type !== MSG_SCROLL) return;
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return;

    this.lastScrollPosition = { x: Math.max(0, x), y: Math.max(0, y) };
  }

  /**
   * スクロール位置を復元 (プレビュー側のブリッジに復帰を依頼する)
   */
  private restoreScrollPosition(): void {
    if (!this.iframe?.contentWindow) return;

    // opaque origin の相手には '*' でしか送れない (中身は座標だけ)
    this.iframe.contentWindow.postMessage(
      { type: MSG_RESTORE, x: this.lastScrollPosition.x, y: this.lastScrollPosition.y },
      '*'
    );
  }

  /**
   * プレビューコンテンツを生成
   * @returns HTMLコンテンツとファイル名、または描かない理由 (`disabled` / `empty` / `not-allowed`)
   */
  private generatePreviewContent(): { html: string; filename: string } | { state: Exclude<PreviewState, 'rendered'> } {
    // 試験では何よりも先に止める (#723)。タブの内容も読まない
    if (this.options?.isPreviewDisabled?.()) return { state: 'disabled' };

    const tabManager = this.options?.getTabManager();
    if (!tabManager) return { state: 'empty' };

    const tabs = tabManager.getAllTabs();
    const isAllowed = this.options?.isTabLanguageAllowed ?? (() => true);
    const isPreviewable = (t: TabState): boolean => t.language === 'html' && isAllowed(t);

    // HTMLタブを探す（アクティブタブ優先）。許可されない言語のタブは描かない (#727)
    const activeTab = tabManager.getActiveTab();
    let htmlTab: TabState | undefined;

    if (activeTab && isPreviewable(activeTab)) {
      htmlTab = activeTab;
    } else {
      htmlTab = tabs.find(isPreviewable);
    }

    if (!htmlTab) {
      return { state: tabs.some((t) => t.language === 'html') ? 'not-allowed' : 'empty' };
    }

    // HTMLを取得
    let html = htmlTab.model.getValue();

    // HTMLから参照されているCSS/JSファイルを解析
    const referencedCss = this.parseLinkedStylesheets(html);
    const referencedJs = this.parseLinkedScripts(html);

    // タブのファイル名マップを作成
    const tabMap = new Map<string, TabState>();
    for (const tab of tabs) {
      // 拡張子付きと拡張子なしの両方でマッピング
      tabMap.set(tab.filename, tab);
      const ext = tab.language === 'css' ? '.css' : tab.language === 'javascript' ? '.js' : '';
      if (ext) {
        tabMap.set(`${tab.filename}${ext}`, tab);
      }
    }

    // 参照されているCSSファイルをインライン化
    for (const cssRef of referencedCss) {
      const tab = this.findMatchingTab(cssRef, tabMap, 'css');
      if (tab) {
        const styleContent = `<style data-source="${escapeHtml(cssRef)}">\n${tab.model.getValue()}\n</style>`;
        // <link>タグを<style>タグに置換
        html = this.replaceLinkTag(html, cssRef, styleContent);
      }
    }

    // 参照されているJSファイルをインライン化
    for (const jsRef of referencedJs) {
      const tab = this.findMatchingTab(jsRef, tabMap, 'javascript');
      if (tab) {
        const scriptContent = `<script data-source="${escapeHtml(jsRef)}">\n${tab.model.getValue()}\n</script>`;
        // <script src>タグをインラインスクリプトに置換
        html = this.replaceScriptTag(html, jsRef, scriptContent);
      }
    }

    // 見出しはタブに見える名前と同じにする (`index.html` のタブに `.html` を重ねない。#831)
    return { html, filename: tabFullFilename(htmlTab) };
  }

  /**
   * HTMLから<link rel="stylesheet" href="...">を解析
   */
  private parseLinkedStylesheets(html: string): string[] {
    const results: string[] = [];
    // <link rel="stylesheet" href="..."> または <link href="..." rel="stylesheet"> をマッチ
    const linkRegex = /<link\s+[^>]*href\s*=\s*["']([^"']+)["'][^>]*>/gi;

    for (const match of html.matchAll(linkRegex)) {
      const fullTag = match[0];
      const href = match[1];
      // rel="stylesheet" を含むかチェック
      if (href && /rel\s*=\s*["']stylesheet["']/i.test(fullTag)) {
        results.push(href);
      }
    }

    return results;
  }

  /**
   * HTMLから<script src="...">を解析
   */
  private parseLinkedScripts(html: string): string[] {
    const results: string[] = [];
    // <script src="..."> をマッチ（type="module"も含む）
    const scriptRegex = /<script\s+[^>]*src\s*=\s*["']([^"']+)["'][^>]*>/gi;

    for (const match of html.matchAll(scriptRegex)) {
      if (match[1]) {
        results.push(match[1]);
      }
    }

    return results;
  }

  /**
   * 参照パスに一致するタブを探す
   */
  private findMatchingTab(refPath: string, tabMap: Map<string, TabState>, language: string): TabState | undefined {
    // 直接マッチ
    if (tabMap.has(refPath)) {
      const tab = tabMap.get(refPath);
      if (tab?.language === language) return tab;
    }

    // ファイル名のみで検索（パスの最後の部分）
    const filename = refPath.split('/').pop() || refPath;
    if (tabMap.has(filename)) {
      const tab = tabMap.get(filename);
      if (tab?.language === language) return tab;
    }

    // 拡張子なしのファイル名で検索
    const filenameWithoutExt = filename.replace(/\.(css|js)$/, '');
    if (tabMap.has(filenameWithoutExt)) {
      const tab = tabMap.get(filenameWithoutExt);
      if (tab?.language === language) return tab;
    }

    return undefined;
  }

  /**
   * <link>タグを<style>タグに置換
   */
  private replaceLinkTag(html: string, href: string, replacement: string): string {
    // href属性をエスケープして正規表現を作成
    const escapedHref = href.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const linkRegex = new RegExp(`<link\\s+[^>]*href\\s*=\\s*["']${escapedHref}["'][^>]*>`, 'gi');
    return html.replace(linkRegex, replacement);
  }

  /**
   * <script src>タグをインラインスクリプトに置換
   */
  private replaceScriptTag(html: string, src: string, replacement: string): string {
    // src属性をエスケープして正規表現を作成
    const escapedSrc = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // <script src="..."></script> または <script src="..." /> をマッチ
    const scriptRegex = new RegExp(`<script\\s+[^>]*src\\s*=\\s*["']${escapedSrc}["'][^>]*>\\s*</script>`, 'gi');
    return html.replace(scriptRegex, replacement);
  }

  /**
   * コンテンツ変更の監視をセットアップ
   */
  private setupContentObserver(): void {
    // 既存のリスナーをクリア
    this.disposeModelChangeListeners();

    const tabManager = this.options?.getTabManager();
    if (!tabManager) return;

    const tabs = tabManager.getAllTabs();
    for (const tab of tabs) {
      const disposable = tab.model.onDidChangeContent(() => {
        this.handleContentChange();
      });
      this.modelChangeDisposables.push(disposable);
    }
  }

  /**
   * コンテンツ変更ハンドラ（デバウンス付き）
   */
  private handleContentChange(): void {
    if (!this._isVisible) return;

    // 既存のタイマーをクリア
    if (this.updateDebounceTimer) {
      clearTimeout(this.updateDebounceTimer);
    }

    // デバウンスして更新
    this.updateDebounceTimer = setTimeout(() => {
      this.refresh();
    }, this.DEBOUNCE_MS);
  }

  /**
   * 新しいタブが追加された時に監視を更新
   */
  updateContentObserver(): void {
    this.setupContentObserver();
  }

  /**
   * リサイズハンドルのセットアップ
   */
  private setupResizeHandle(): void {
    if (!this.resizeHandle || !this.panelEl) {
      return;
    }

    // イベントハンドラをバインド
    this.boundMouseMove = this.handleResizeMouseMove.bind(this);
    this.boundMouseUp = this.handleResizeMouseUp.bind(this);

    this.resizeHandle.addEventListener('mousedown', (e: MouseEvent) => {
      // パネルが非表示の場合は何もしない
      if (!this._isVisible) return;

      e.preventDefault();

      this.isResizing = true;
      this.startX = e.clientX;
      this.startWidth = this.panelEl!.offsetWidth;

      // リサイズ中はトランジションを無効化
      this.panelEl!.classList.add('resizing');
      this.editorContainer?.classList.add('resizing');
      this.resizeHandle!.classList.add('dragging');

      // body全体でカーソルを変更
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
    });

    // グローバルなイベントリスナーを追加（初期化時に一度だけ）
    document.addEventListener('mousemove', this.boundMouseMove);
    document.addEventListener('mouseup', this.boundMouseUp);
  }

  /**
   * リサイズ中のマウス移動ハンドラ
   */
  private handleResizeMouseMove(e: MouseEvent): void {
    if (!this.isResizing || !this.panelEl) return;

    // workbench-upper の幅を基準にする
    const workbenchUpper = this.panelEl.parentElement;
    if (!workbenchUpper) return;

    const containerWidth = workbenchUpper.clientWidth;
    // パネルの左端にリサイズハンドルがあるため、
    // マウスを左に動かす(deltaX > 0) → パネルを大きく
    // マウスを右に動かす(deltaX < 0) → パネルを小さく
    const deltaX = this.startX - e.clientX;
    const newWidth = this.startWidth + deltaX;

    // 最小幅200px、最大幅はコンテナの60%
    const minWidth = 200;
    const maxWidth = containerWidth * 0.6;
    const clampedWidth = Math.max(minWidth, Math.min(maxWidth, newWidth));

    // ピクセルで幅を設定
    this.panelEl.style.flex = `0 0 ${clampedWidth}px`;
    this.panelEl.style.minWidth = `${clampedWidth}px`;
  }

  /**
   * リサイズ終了時のマウスアップハンドラ
   */
  private handleResizeMouseUp(): void {
    if (!this.isResizing) return;

    this.isResizing = false;

    // トランジションを再有効化
    this.panelEl?.classList.remove('resizing');
    this.editorContainer?.classList.remove('resizing');
    this.resizeHandle?.classList.remove('dragging');

    // カーソルを元に戻す
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }

  /**
   * モデル変更リスナーを破棄
   */
  private disposeModelChangeListeners(): void {
    for (const disposable of this.modelChangeDisposables) {
      disposable.dispose();
    }
    this.modelChangeDisposables = [];
  }

  /**
   * リソースを解放
   */
  dispose(): void {
    // デバウンスタイマーをクリア
    if (this.updateDebounceTimer) {
      clearTimeout(this.updateDebounceTimer);
    }

    // プレビューからのメッセージ受信を停止
    if (this.boundMessage) {
      window.removeEventListener('message', this.boundMessage);
      this.boundMessage = null;
    }

    // モデル変更リスナーを破棄
    this.disposeModelChangeListeners();

    // グローバルイベントリスナーを削除
    if (this.boundMouseMove) {
      document.removeEventListener('mousemove', this.boundMouseMove);
    }
    if (this.boundMouseUp) {
      document.removeEventListener('mouseup', this.boundMouseUp);
    }

    // 参照をクリア
    this.options = null;
    this.panelEl = null;
    this.toggleBtn = null;
    this.closeBtn = null;
    this.refreshBtn = null;
    this.resizeHandle = null;
    this.iframe = null;
    this.placeholder = null;
    this.filenameEl = null;
    this.editorContainer = null;
  }
}
