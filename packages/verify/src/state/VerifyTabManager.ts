/**
 * VerifyTabManager - 検証ページのタブ状態管理
 * 複数ファイルの検証状態を管理し、タブ切り替えを制御する
 */

import { releaseScreenshotImageUrl } from '../services/screenshotImageUrl.js';
import type { VerifyScreenshot, VerifyTabState } from '../types.js';

export type TabChangeCallback = (tab: VerifyTabState, prevTab: VerifyTabState | null) => void;
export type TabUpdateCallback = (tab: VerifyTabState) => void;

export class VerifyTabManager {
  private tabs: Map<string, VerifyTabState> = new Map();
  private activeTabId: string | null = null;
  private tabOrder: string[] = []; // タブの表示順序を保持

  private onChangeCallback: TabChangeCallback | null = null;
  private onUpdateCallback: TabUpdateCallback | null = null;

  /**
   * タブを追加
   */
  addTab(state: VerifyTabState): void {
    this.tabs.set(state.id, state);
    this.tabOrder.push(state.id);

    // 最初のタブの場合はアクティブにする
    if (this.activeTabId === null) {
      this.activeTabId = state.id;
      this.onChangeCallback?.(state, null);
    }

    this.onUpdateCallback?.(state);
  }

  /**
   * タブを更新
   */
  updateTab(id: string, updates: Partial<VerifyTabState>): void {
    const tab = this.tabs.get(id);
    if (!tab) return;

    const updated = { ...tab, ...updates };
    this.tabs.set(id, updated);
    if (updated.screenshots !== tab.screenshots) this.releaseUnusedScreenshots(tab.screenshots);

    this.onUpdateCallback?.(updated);

    // アクティブタブが更新された場合はonChangeも呼ぶ
    if (id === this.activeTabId) {
      this.onChangeCallback?.(updated, tab);
    }
  }

  /**
   * タブを削除
   */
  removeTab(id: string): boolean {
    const tab = this.tabs.get(id);
    if (!tab) return false;

    this.tabs.delete(id);
    this.releaseUnusedScreenshots(tab.screenshots);
    const orderIndex = this.tabOrder.indexOf(id);
    if (orderIndex >= 0) {
      this.tabOrder.splice(orderIndex, 1);
    }

    // アクティブタブが削除された場合は active を外すだけにする。次にどのタブを表示するかは
    // タブバー (開いているタブの集合) を知る TabController が決める。ここで tabOrder (未オープンの
    // ファイルを含む) から選ぶと、タブバー・サイドバー・結果パネルと食い違う (#281)。
    if (this.activeTabId === id) {
      this.activeTabId = null;
    }

    return true;
  }

  /**
   * タブから外れたスクリーンショットのうち、どのタブも参照しなくなったものの画像の URL を解放する (#1284)。
   * 同じ提出物のタブは同じ一覧を共有するので、1 つのタブが外れただけでは解放しない
   */
  private releaseUnusedScreenshots(screenshots: readonly VerifyScreenshot[] = []): void {
    const candidates = screenshots.filter((screenshot) => screenshot.imageUrl);
    if (candidates.length === 0) return;
    const used = new Set([...this.tabs.values()].flatMap((tab) => tab.screenshots ?? []));
    for (const screenshot of candidates) if (!used.has(screenshot)) releaseScreenshotImageUrl(screenshot);
  }

  /**
   * タブを切り替え
   */
  switchTab(id: string): void {
    const tab = this.tabs.get(id);
    if (!tab) return;

    const prevTab = this.activeTabId ? (this.tabs.get(this.activeTabId) ?? null) : null;
    this.activeTabId = id;

    this.onChangeCallback?.(tab, prevTab);
  }

  /**
   * アクティブを外す (タブ自体は残す)。onChange は呼ばない: 表示するタブが無くなった
   * ときに TabController が welcome を出す側で、ここから何かを描画させない。
   */
  clearActiveTab(): void {
    this.activeTabId = null;
  }

  /**
   * アクティブなタブを取得
   */
  getActiveTab(): VerifyTabState | null {
    return this.activeTabId ? (this.tabs.get(this.activeTabId) ?? null) : null;
  }

  /**
   * 指定IDのタブを取得
   */
  getTab(id: string): VerifyTabState | null {
    return this.tabs.get(id) ?? null;
  }

  /**
   * 全タブを取得（表示順）
   */
  getAllTabs(): VerifyTabState[] {
    return this.tabOrder.map((id) => this.tabs.get(id)).filter((tab): tab is VerifyTabState => tab !== undefined);
  }

  /**
   * タブ数を取得
   */
  getTabCount(): number {
    return this.tabs.size;
  }

  /**
   * タブが存在するかチェック
   */
  hasTab(id: string): boolean {
    return this.tabs.has(id);
  }

  /**
   * 全タブをクリア
   */
  clear(): void {
    const removed = [...this.tabs.values()];
    this.tabs.clear();
    for (const tab of removed) this.releaseUnusedScreenshots(tab.screenshots);
    this.tabOrder = [];
    this.activeTabId = null;
  }

  /**
   * タブ切り替えコールバックを設定
   */
  setOnChange(callback: TabChangeCallback): void {
    this.onChangeCallback = callback;
  }

  /**
   * タブ更新コールバックを設定
   */
  setOnUpdate(callback: TabUpdateCallback): void {
    this.onUpdateCallback = callback;
  }

  /**
   * アクティブタブIDを取得
   */
  getActiveTabId(): string | null {
    return this.activeTabId;
  }
}
