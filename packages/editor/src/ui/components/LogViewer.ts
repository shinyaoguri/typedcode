/**
 * LogViewer - 操作ログを表示する読み取り専用ビューア
 */

import type { TypingProof } from '@typedcode/shared';
import type { StoredEvent, EventType, CodeExecutionEventData, ReflectionNoteData } from '@typedcode/shared';
import { t } from '../../i18n/index.js';
import type { ScreenshotStorageService } from '../../services/ScreenshotStorageService.js';
import { createScreenshotEntry, disposeScreenshotPreviews } from './LogViewerScreenshots.js';

/** 同種イベントのグループ化（フォーカス変更など） */
const SAME_TYPE_GROUPABLE: EventType[] = ['visibilityChange', 'focusChange'];

/** キー入力グループ（keyDown, keyUp, contentChange, cursorPositionChange, selectionChange を1つにまとめる） */
const KEY_INPUT_GROUP_TYPES: EventType[] = [
  'keyDown',
  'keyUp',
  'contentChange',
  'cursorPositionChange',
  'selectionChange',
];

/** マウス操作グループ（mousePositionChange, cursorPositionChange, selectionChange を1つにまとめる） */
const MOUSE_INPUT_GROUP_TYPES: EventType[] = ['mousePositionChange', 'cursorPositionChange', 'selectionChange'];

/** キー入力グループの種類 */
type KeyInputGroupKind = 'normal' | 'enter' | 'delete';

/** グループ化されたエントリの情報 */
interface GroupedEntry {
  element: HTMLElement;
  groupType: 'sameType' | 'keyInput' | 'mouseInput';
  eventType: EventType; // 代表イベントタイプ
  count: number;
  subCounts: Record<string, number>; // サブカウント（keyDown: 1, keyUp: 1, contentChange: 1 など）
  lastEvent: StoredEvent;
  firstIndex: number;
  lastIndex: number;
  keyInputKind?: KeyInputGroupKind; // キー入力グループの種類
}

export class LogViewer {
  private container: HTMLElement;
  private typingProof: TypingProof;
  isVisible: boolean = false;
  private autoScroll: boolean = true;
  /**
   * `refreshLogs` が全履歴を描き直している最中か (#1078)。最中は行の追加・グループの更新ごとの末尾への
   * スクロールを省き、描き終えてから 1 回だけ流す (スクロールは `scrollHeight` を読むのでレイアウトを強いる。
   * 5,000 件で 5,000 回になっていた)。`refreshLogs` が try/finally で必ず戻す
   */
  private rebuilding = false;

  /** 最後に描いた記録の index (まだ無ければ -1)。同じ記録を 2 回描かず、`followProof` が続きから足すために持つ */
  private lastDrawnIndex = -1;

  // グループ化用の状態
  private lastGroupedEntry: GroupedEntry | null = null;

  // スクリーンショットプレビュー用
  private screenshotStorage: ScreenshotStorageService | null = null;

  constructor(containerElement: HTMLElement, typingProof: TypingProof) {
    this.container = containerElement;
    this.typingProof = typingProof;
  }

  /**
   * スクリーンショットストレージを設定
   */
  setScreenshotStorage(storage: ScreenshotStorageService): void {
    this.screenshotStorage = storage;
  }

  /**
   * TypingProofインスタンスを切り替え（タブ切り替え時に使用）
   */
  setTypingProof(typingProof: TypingProof): void {
    this.typingProof = typingProof;
    this.lastGroupedEntry = null;
    if (this.isVisible) {
      this.refreshLogs();
    }
  }

  /**
   * ログビューアの表示/非表示を切り替え
   */
  toggle(): void {
    this.isVisible = !this.isVisible;
    const logViewer = document.getElementById('log-viewer');
    const editorContainer = document.querySelector('.editor-container') as HTMLElement | null;
    // 状態契約 (packages/editor/AGENTS.md「状態契約」): 開閉は `.visible` と同時に data-open で出す。
    logViewer?.setAttribute('data-open', String(this.isVisible));

    if (this.isVisible) {
      logViewer?.classList.add('visible');
      editorContainer?.classList.add('with-log');
      this.refreshLogs();
    } else {
      logViewer?.classList.remove('visible');
      editorContainer?.classList.remove('with-log');
      // リサイズで設定されたインラインスタイルをリセット
      if (logViewer) {
        logViewer.style.flex = '';
      }
      if (editorContainer) {
        editorContainer.style.flex = '';
      }
    }
  }

  /**
   * ログビューアを表示
   */
  show(): void {
    if (!this.isVisible) {
      this.toggle();
    }
  }

  /**
   * ログビューアを非表示
   */
  hide(): void {
    if (this.isVisible) {
      this.toggle();
    }
  }

  /**
   * ログを全て再描画（グループ化対応）
   */
  refreshLogs(): void {
    const events = this.typingProof.events;
    console.debug(
      `[LogViewer] refreshLogs: ${events.length} events, last type: ${events[events.length - 1]?.type ?? 'none'}`
    );
    this.container.innerHTML = '';
    this.lastGroupedEntry = null;
    this.lastDrawnIndex = -1;

    this.rebuilding = true;
    try {
      events.forEach((event, index) => {
        this.addLogEntry(event, index);
      });
    } finally {
      // 途中で例外が出てもフラグを戻す (戻さないと、以後の通常の追記が末尾に追従しない)。
      // スクロールも、描けた分の末尾まで 1 回だけ流す
      this.rebuilding = false;
      this.followTail();
    }
  }

  /**
   * 表示中なら、チェーンに載ったがまだ描いていない記録を足す。EventRecorder を通らずに proof へ直接記録する経路
   * (署名を受け取った記録・export 前の attestation) の行が、次の描き直しまで抜けないようにする (#1386)
   */
  followProof(): void {
    if (!this.isVisible) return;
    const { events } = this.typingProof;
    for (let index = this.lastDrawnIndex + 1; index < events.length; index++) this.addLogEntry(events[index]!, index);
  }

  /**
   * 同種イベントのグループ化対象かチェック
   */
  private isSameTypeGroupable(event: StoredEvent): boolean {
    return SAME_TYPE_GROUPABLE.includes(event.type);
  }

  /**
   * イベントからキー名を取得
   */
  private getKeyFromEvent(event: StoredEvent): string | null {
    if (
      (event.type === 'keyDown' || event.type === 'keyUp') &&
      event.data &&
      typeof event.data === 'object' &&
      'key' in event.data
    ) {
      return event.data.key as string;
    }
    return null;
  }

  /**
   * キー入力グループの種類を判定
   */
  private getKeyInputKind(event: StoredEvent): KeyInputGroupKind {
    const key = this.getKeyFromEvent(event);
    if (key === 'Enter') return 'enter';
    if (key === 'Delete' || key === 'Backspace') return 'delete';
    return 'normal';
  }

  /**
   * キー入力グループの対象かチェック
   */
  private isKeyInputGroupable(event: StoredEvent): boolean {
    return KEY_INPUT_GROUP_TYPES.includes(event.type);
  }

  /**
   * マウス操作グループの対象かチェック
   */
  private isMouseInputGroupable(event: StoredEvent): boolean {
    return MOUSE_INPUT_GROUP_TYPES.includes(event.type);
  }

  /**
   * 最後のグループに追加可能かチェック
   */
  private canGroupWithLast(event: StoredEvent): boolean {
    if (!this.lastGroupedEntry) return false;

    if (this.lastGroupedEntry.groupType === 'sameType') {
      return this.isSameTypeGroupable(event) && this.lastGroupedEntry.eventType === event.type;
    } else if (this.lastGroupedEntry.groupType === 'keyInput') {
      // キー入力グループの場合、種類（normal/enter/delete）が一致するかチェック
      if (!this.isKeyInputGroupable(event)) return false;
      const eventKind = this.getKeyInputKind(event);
      const groupKind = this.lastGroupedEntry.keyInputKind ?? 'normal';

      // Enter/Deleteグループの場合、cursorPositionChangeとselectionChangeも含める
      if (groupKind === 'enter' || groupKind === 'delete') {
        // カーソル移動・選択変更は常に受け入れる
        if (event.type === 'cursorPositionChange' || event.type === 'selectionChange') {
          return true;
        }
        // contentChangeも受け入れる（削除結果の反映）
        if (event.type === 'contentChange') {
          return true;
        }
        // keyDown/keyUpは同じ種類のみ
        return eventKind === groupKind;
      }

      // 通常のキー入力グループ
      return eventKind === groupKind;
    } else if (this.lastGroupedEntry.groupType === 'mouseInput') {
      return this.isMouseInputGroupable(event);
    }
    return false;
  }

  /**
   * 新しいログエントリを追加（グループ化対応）。既に描いた記録 (`followProof` が先に足したもの) は足さない
   */
  addLogEntry(event: StoredEvent, index: number): void {
    if (index <= this.lastDrawnIndex) return;
    this.lastDrawnIndex = index;

    // グループに追加可能かチェック
    if (this.canGroupWithLast(event)) {
      this.updateGroupedEntry(event, index);
      return;
    }

    // 同種イベントのグループ化
    if (this.isSameTypeGroupable(event)) {
      this.lastGroupedEntry = null;
      const entry = this.createSameTypeGroupEntry(event, index);
      this.appendRow(entry, index);
      this.lastGroupedEntry = {
        element: entry,
        groupType: 'sameType',
        eventType: event.type,
        count: 1,
        subCounts: { [event.type]: 1 },
        lastEvent: event,
        firstIndex: index,
        lastIndex: index,
      };
    }
    // キー入力グループ化
    else if (this.isKeyInputGroupable(event)) {
      this.lastGroupedEntry = null;
      const keyInputKind = this.getKeyInputKind(event);
      const entry = this.createKeyInputGroupEntry(event, index, keyInputKind);
      this.appendRow(entry, index);
      this.lastGroupedEntry = {
        element: entry,
        groupType: 'keyInput',
        eventType: 'contentChange', // 代表タイプ
        count: 1,
        subCounts: { [event.type]: 1 },
        lastEvent: event,
        firstIndex: index,
        lastIndex: index,
        keyInputKind,
      };
    }
    // マウス操作グループ化
    else if (this.isMouseInputGroupable(event)) {
      this.lastGroupedEntry = null;
      const entry = this.createMouseInputGroupEntry(event, index);
      this.appendRow(entry, index);
      this.lastGroupedEntry = {
        element: entry,
        groupType: 'mouseInput',
        eventType: 'mousePositionChange', // 代表タイプ
        count: 1,
        subCounts: { [event.type]: 1 },
        lastEvent: event,
        firstIndex: index,
        lastIndex: index,
      };
    }
    // スクリーンショットイベント（特別表示）
    else if (event.type === 'screenshotCapture') {
      this.lastGroupedEntry = null;
      const entry = createScreenshotEntry(event, index, this.screenshotStorage, t);
      this.appendRow(entry, index);
    }
    // グループ化しないイベント
    else {
      this.lastGroupedEntry = null;
      const entry = this.createLogEntry(event, index);
      this.appendRow(entry, index);
    }

    this.followTail();
  }

  /**
   * 行を末尾に足す。状態契約 (docs/state-contract.md): 行が表す event の範囲を、0 始まりの生の index で
   * `data-first-index` / `data-last-index` に出す (グループに足したときは `updateGroupedEntry` が後者を進める)
   */
  private appendRow(entry: HTMLElement, index: number): void {
    entry.dataset.firstIndex = String(index);
    entry.dataset.lastIndex = String(index);
    this.container.appendChild(entry);
  }

  /**
   * グループ化エントリを更新
   */
  private updateGroupedEntry(event: StoredEvent, index: number): void {
    if (!this.lastGroupedEntry) return;

    this.lastGroupedEntry.count++;
    this.lastGroupedEntry.subCounts[event.type] = (this.lastGroupedEntry.subCounts[event.type] ?? 0) + 1;
    this.lastGroupedEntry.lastEvent = event;
    this.lastGroupedEntry.lastIndex = index;

    const element = this.lastGroupedEntry.element;
    element.dataset.lastIndex = String(index);

    if (this.lastGroupedEntry.groupType === 'sameType') {
      // 同種イベント: カウントバッジを更新
      const badge = element.querySelector('.log-entry-count') as HTMLElement;
      if (badge) {
        badge.textContent = String(this.lastGroupedEntry.count);
      }
    } else if (this.lastGroupedEntry.groupType === 'keyInput') {
      // キー入力グループ: サブカウントを更新
      this.updateKeyInputSubCounts(element);
    } else if (this.lastGroupedEntry.groupType === 'mouseInput') {
      // マウス操作グループ: サブカウントを更新
      this.updateMouseInputSubCounts(element);
    }

    // タイムスタンプを最新に更新
    const timeEl = element.querySelector('.log-entry-time') as HTMLElement;
    if (timeEl) {
      timeEl.textContent = `${(event.timestamp / 1000).toFixed(2)}s`;
    }

    // インデックス範囲を更新
    const indexEl = element.querySelector('.log-entry-index') as HTMLElement;
    if (indexEl && this.lastGroupedEntry.firstIndex !== this.lastGroupedEntry.lastIndex) {
      indexEl.textContent = `#${this.lastGroupedEntry.firstIndex + 1}-${index + 1}`;
    }

    // キー入力グループの場合、contentChangeのデータを表示
    if (this.lastGroupedEntry.groupType === 'keyInput' && event.type === 'contentChange') {
      this.updateKeyInputDetails(element, event);
    }

    this.followTail();
  }

  /**
   * キー入力グループのサブカウント表示を更新
   */
  private updateKeyInputSubCounts(element: HTMLElement): void {
    if (!this.lastGroupedEntry) return;

    const subCountsEl = element.querySelector('.log-entry-subcounts') as HTMLElement;
    if (subCountsEl) {
      const parts: string[] = [];
      const { subCounts } = this.lastGroupedEntry;

      if (subCounts['keyDown']) parts.push(`↓${subCounts['keyDown']}`);
      if (subCounts['keyUp']) parts.push(`↑${subCounts['keyUp']}`);
      if (subCounts['contentChange']) parts.push(`✎${subCounts['contentChange']}`);
      if (subCounts['cursorPositionChange']) parts.push(`▸${subCounts['cursorPositionChange']}`);
      if (subCounts['selectionChange']) parts.push(`▬${subCounts['selectionChange']}`);

      subCountsEl.textContent = parts.join(' ');
    }
  }

  /**
   * マウス操作グループのサブカウント表示を更新
   */
  private updateMouseInputSubCounts(element: HTMLElement): void {
    if (!this.lastGroupedEntry) return;

    const subCountsEl = element.querySelector('.log-entry-subcounts') as HTMLElement;
    if (subCountsEl) {
      const parts: string[] = [];
      const { subCounts } = this.lastGroupedEntry;

      if (subCounts['mousePositionChange']) parts.push(`🖱${subCounts['mousePositionChange']}`);
      if (subCounts['cursorPositionChange']) parts.push(`▸${subCounts['cursorPositionChange']}`);
      if (subCounts['selectionChange']) parts.push(`▬${subCounts['selectionChange']}`);

      subCountsEl.textContent = parts.join(' ');
    }
  }

  /**
   * キー入力グループの詳細を更新
   */
  private updateKeyInputDetails(element: HTMLElement, event: StoredEvent): void {
    const detailsEl = element.querySelector('.log-entry-details') as HTMLElement;
    if (!detailsEl) return;

    const parts: string[] = [];

    // 入力データを表示
    if (event.data && typeof event.data === 'string') {
      parts.push(this.formatData(event.data));
    }

    // 詳細情報
    const details = this.getEventDetails(event);
    if (details) {
      parts.push(details);
    }

    if (parts.length > 0) {
      detailsEl.textContent = parts.join(' | ');
      detailsEl.style.display = '';
    }
  }

  /**
   * 同種イベントのグループエントリを作成
   */
  private createSameTypeGroupEntry(event: StoredEvent, index: number): HTMLElement {
    const entry = document.createElement('div');
    entry.className = `log-entry log-entry-grouped log-type-${event.type}`;

    // ヘッダー行
    const header = document.createElement('div');
    header.className = 'log-entry-header';

    const indexEl = document.createElement('span');
    indexEl.className = 'log-entry-index';
    indexEl.textContent = `#${index + 1}`;

    const timeEl = document.createElement('span');
    timeEl.className = 'log-entry-time';
    timeEl.textContent = `${(event.timestamp / 1000).toFixed(2)}s`;

    // カウントバッジ
    const countBadge = document.createElement('span');
    countBadge.className = 'log-entry-count';
    countBadge.textContent = '1';

    const infoContainer = document.createElement('div');
    infoContainer.style.flex = '1';
    infoContainer.style.minWidth = '0';
    infoContainer.style.overflow = 'hidden';
    infoContainer.style.textOverflow = 'ellipsis';
    infoContainer.style.whiteSpace = 'nowrap';

    const typeEl = document.createElement('span');
    typeEl.className = 'log-entry-type';
    typeEl.textContent = event.inputType ?? event.type;

    const descEl = document.createElement('span');
    descEl.className = 'log-entry-description';
    descEl.textContent = event.description ?? this.getEventDescription(event);

    infoContainer.appendChild(typeEl);
    infoContainer.appendChild(descEl);

    header.appendChild(indexEl);
    header.appendChild(timeEl);
    header.appendChild(countBadge);
    header.appendChild(infoContainer);

    entry.appendChild(header);

    // 詳細情報
    const details = this.getEventDetails(event);
    const detailsLine = document.createElement('div');
    detailsLine.className = 'log-entry-details';
    if (details) {
      detailsLine.textContent = details;
    } else {
      detailsLine.style.display = 'none';
    }
    entry.appendChild(detailsLine);

    return entry;
  }

  /**
   * キー入力グループのエントリを作成
   */
  private createKeyInputGroupEntry(event: StoredEvent, index: number, kind: KeyInputGroupKind = 'normal'): HTMLElement {
    const entry = document.createElement('div');

    // 種類に応じたクラスを設定
    let kindClass = 'log-entry-keyinput';
    if (kind === 'enter') kindClass = 'log-entry-enter';
    else if (kind === 'delete') kindClass = 'log-entry-delete';
    entry.className = `log-entry log-entry-grouped ${kindClass} log-type-contentChange`;

    // ヘッダー行
    const header = document.createElement('div');
    header.className = 'log-entry-header';

    const indexEl = document.createElement('span');
    indexEl.className = 'log-entry-index';
    indexEl.textContent = `#${index + 1}`;

    const timeEl = document.createElement('span');
    timeEl.className = 'log-entry-time';
    timeEl.textContent = `${(event.timestamp / 1000).toFixed(2)}s`;

    // サブカウント表示（↓1 ↑1 ✎1 ▸1 ▬1 のような形式）
    const subCountsEl = document.createElement('span');
    subCountsEl.className = 'log-entry-subcounts';
    const symbolMap: Record<string, string> = {
      keyDown: '↓',
      keyUp: '↑',
      contentChange: '✎',
      cursorPositionChange: '▸',
      selectionChange: '▬',
    };
    const symbol = symbolMap[event.type] ?? '?';
    subCountsEl.textContent = `${symbol}1`;

    const infoContainer = document.createElement('div');
    infoContainer.style.flex = '1';
    infoContainer.style.minWidth = '0';
    infoContainer.style.overflow = 'hidden';
    infoContainer.style.textOverflow = 'ellipsis';
    infoContainer.style.whiteSpace = 'nowrap';

    const typeEl = document.createElement('span');
    typeEl.className = 'log-entry-type';
    // 種類に応じたラベルを設定
    if (kind === 'enter') typeEl.textContent = t('operations.enter');
    else if (kind === 'delete') typeEl.textContent = t('operations.delete');
    else typeEl.textContent = t('logViewer.characterInput');

    const descEl = document.createElement('span');
    descEl.className = 'log-entry-description';
    descEl.textContent = this.getKeyInputDescription(event);

    infoContainer.appendChild(typeEl);
    infoContainer.appendChild(descEl);

    header.appendChild(indexEl);
    header.appendChild(timeEl);
    header.appendChild(subCountsEl);
    header.appendChild(infoContainer);

    entry.appendChild(header);

    // 詳細情報
    const detailsLine = document.createElement('div');
    detailsLine.className = 'log-entry-details';

    if (event.type === 'contentChange' && event.data && typeof event.data === 'string') {
      detailsLine.textContent = this.formatData(event.data);
    } else {
      detailsLine.style.display = 'none';
    }
    entry.appendChild(detailsLine);

    return entry;
  }

  /**
   * マウス操作グループのエントリを作成
   */
  private createMouseInputGroupEntry(event: StoredEvent, index: number): HTMLElement {
    const entry = document.createElement('div');
    entry.className = 'log-entry log-entry-grouped log-entry-mouseinput log-type-mousePositionChange';

    // ヘッダー行
    const header = document.createElement('div');
    header.className = 'log-entry-header';

    const indexEl = document.createElement('span');
    indexEl.className = 'log-entry-index';
    indexEl.textContent = `#${index + 1}`;

    const timeEl = document.createElement('span');
    timeEl.className = 'log-entry-time';
    timeEl.textContent = `${(event.timestamp / 1000).toFixed(2)}s`;

    // サブカウント表示（🖱1 ▸1 ▬1 のような形式）
    const subCountsEl = document.createElement('span');
    subCountsEl.className = 'log-entry-subcounts';
    const symbolMap: Record<string, string> = {
      mousePositionChange: '🖱',
      cursorPositionChange: '▸',
      selectionChange: '▬',
    };
    const symbol = symbolMap[event.type] ?? '?';
    subCountsEl.textContent = `${symbol}1`;

    const infoContainer = document.createElement('div');
    infoContainer.style.flex = '1';
    infoContainer.style.minWidth = '0';
    infoContainer.style.overflow = 'hidden';
    infoContainer.style.textOverflow = 'ellipsis';
    infoContainer.style.whiteSpace = 'nowrap';

    const typeEl = document.createElement('span');
    typeEl.className = 'log-entry-type';
    typeEl.textContent = t('logViewer.mouseOperation');

    const descEl = document.createElement('span');
    descEl.className = 'log-entry-description';
    descEl.textContent = this.getMouseInputDescription(event);

    infoContainer.appendChild(typeEl);
    infoContainer.appendChild(descEl);

    header.appendChild(indexEl);
    header.appendChild(timeEl);
    header.appendChild(subCountsEl);
    header.appendChild(infoContainer);

    entry.appendChild(header);

    // 詳細情報
    const detailsLine = document.createElement('div');
    detailsLine.className = 'log-entry-details';
    detailsLine.style.display = 'none';
    entry.appendChild(detailsLine);

    return entry;
  }

  /**
   * マウス操作の説明を生成
   */
  private getMouseInputDescription(event: StoredEvent): string {
    if (event.type === 'selectionChange' && event.selectedText) {
      return t('logViewer.rangeSelection');
    } else if (event.type === 'mousePositionChange') {
      return t('logViewer.cursorMove');
    } else if (event.type === 'cursorPositionChange') {
      return t('logViewer.cursorMove');
    }
    return '';
  }

  /**
   * キー入力の説明を生成
   */
  private getKeyInputDescription(event: StoredEvent): string {
    if (event.type === 'contentChange') {
      return event.description ?? t('logViewer.characterInput');
    } else if (event.type === 'keyDown' || event.type === 'keyUp') {
      // KeystrokeDynamicsDataからキー情報を取得
      if (event.data && typeof event.data === 'object' && 'key' in event.data) {
        return `${event.data.key}`;
      }
    }
    return '';
  }

  /**
   * 通常のログエントリを作成
   */
  private createLogEntry(event: StoredEvent, index: number): HTMLElement {
    const entry = document.createElement('div');
    entry.className = `log-entry log-type-${event.type}`;

    // ヘッダー行（インデックス、タイムスタンプ、タイプ、説明を1行に）
    const header = document.createElement('div');
    header.className = 'log-entry-header';

    const indexEl = document.createElement('span');
    indexEl.className = 'log-entry-index';
    indexEl.textContent = `#${index + 1}`;

    const timeEl = document.createElement('span');
    timeEl.className = 'log-entry-time';
    timeEl.textContent = `${(event.timestamp / 1000).toFixed(2)}s`;

    const infoContainer = document.createElement('div');
    infoContainer.style.flex = '1';
    infoContainer.style.minWidth = '0';
    infoContainer.style.overflow = 'hidden';
    infoContainer.style.textOverflow = 'ellipsis';
    infoContainer.style.whiteSpace = 'nowrap';

    const typeEl = document.createElement('span');
    typeEl.className = 'log-entry-type';
    typeEl.textContent = event.inputType ?? event.type;

    const descEl = document.createElement('span');
    descEl.className = 'log-entry-description';
    descEl.textContent = event.description ?? this.getEventDescription(event);

    infoContainer.appendChild(typeEl);
    infoContainer.appendChild(descEl);

    header.appendChild(indexEl);
    header.appendChild(timeEl);
    header.appendChild(infoContainer);

    entry.appendChild(header);

    // 詳細情報（データと詳細を1行に）
    const details = this.getEventDetails(event);
    const hasData = event.data && event.type === 'contentChange';
    const hasSelectedText = event.selectedText && event.type === 'selectionChange';

    if (details || hasData || hasSelectedText) {
      const detailsLine = document.createElement('div');
      detailsLine.className = 'log-entry-details';

      const parts: string[] = [];
      if (hasData && typeof event.data === 'string') {
        parts.push(this.formatData(event.data));
      }
      if (hasSelectedText) {
        parts.push(this.formatData(event.selectedText!));
      }
      if (details) {
        parts.push(details);
      }

      detailsLine.textContent = parts.join(' | ');
      entry.appendChild(detailsLine);
    }

    // ハッシュ（ホバー時のみ表示）
    if (event.hash) {
      const hashEl = document.createElement('div');
      hashEl.className = 'log-entry-hash';
      hashEl.textContent = `${event.hash.substring(0, 16)}...`;
      hashEl.title = event.hash;
      entry.appendChild(hashEl);
    }

    return entry;
  }

  /**
   * イベントの説明を生成
   */
  private getEventDescription(event: StoredEvent): string {
    switch (event.type) {
      case 'contentChange':
        return event.description ?? t('logViewer.contentChange');
      case 'cursorPositionChange':
        return t('logViewer.cursorMove');
      case 'selectionChange':
        return t('logViewer.selectionChange');
      case 'externalInput':
        return event.description ?? t('logViewer.externalInput');
      case 'editorInitialized':
        return t('logViewer.editorInit');
      case 'contentSnapshot':
        return t('logViewer.snapshot');
      case 'codeExecution': {
        const data = event.data as CodeExecutionEventData | null;
        if (data?.phase === 'result') {
          return t('logViewer.codeExecResult', { outcome: this.outcomeLabel(data.outcome) });
        }
        return t('logViewer.codeExecStart');
      }
      case 'reflectionNote':
        return t('logViewer.reflectionNote');
      case 'languageSet': {
        // typing-proof@1 / @2 のタブが記録する言語の決定 (#935)
        const data = event.data as { language?: string } | null;
        return t('logViewer.languageSet', { language: data?.language ?? '-' });
      }
      default:
        return event.type;
    }
  }

  /** codeExecution の result outcome をローカライズ (ADR-0021)。 */
  private outcomeLabel(outcome: CodeExecutionEventData['outcome']): string {
    switch (outcome) {
      case 'success':
        return t('logViewer.outcomeSuccess');
      case 'failure':
        return t('logViewer.outcomeFailure');
      case 'error':
        return t('logViewer.outcomeError');
      case 'aborted':
        return t('logViewer.outcomeAborted');
      case 'timeout':
        return t('logViewer.outcomeTimeout');
      default:
        return '-';
    }
  }

  /**
   * イベントの詳細情報を生成
   */
  private getEventDetails(event: StoredEvent): string | null {
    const details: string[] = [];

    // codeExecution (ADR-0021): ファイル + (result なら) exit code / 所要時間。
    if (event.type === 'codeExecution') {
      const data = event.data as CodeExecutionEventData | null;
      if (data) {
        details.push(t('logViewer.codeExecFile', { file: data.filename ?? '-' }));
        if (data.phase === 'result') {
          if (data.exitCode !== undefined && data.exitCode !== null) {
            details.push(t('logViewer.codeExecExit', { code: String(data.exitCode) }));
          }
          if (data.elapsedMs !== undefined && data.elapsedMs !== null) {
            details.push(t('logViewer.codeExecElapsed', { ms: String(data.elapsedMs) }));
          }
        }
      }
      return details.length > 0 ? details.join(' | ') : null;
    }

    // reflectionNote (ADR-0022): 本人の振り返りテキスト (切り詰めて表示)。
    if (event.type === 'reflectionNote') {
      const data = event.data as ReflectionNoteData | null;
      if (data?.text) return this.formatData(data.text);
      return null;
    }

    if (event.range) {
      details.push(
        t('logViewer.position', { line: String(event.range.startLineNumber), column: String(event.range.startColumn) })
      );
    }

    if (event.rangeLength !== undefined && event.rangeLength !== null) {
      details.push(t('logViewer.rangeLength', { length: String(event.rangeLength) }));
    }

    if (event.deletedLength !== undefined && event.deletedLength !== null) {
      details.push(t('logViewer.deleted', { count: String(event.deletedLength) }));
    }

    if (event.insertLength !== undefined && event.insertLength !== null) {
      details.push(t('logViewer.inserted', { count: String(event.insertLength) }));
    }

    if (event.deleteDirection) {
      details.push(t('logViewer.direction', { direction: event.deleteDirection }));
    }

    if (event.isMultiLine) {
      details.push(t('logViewer.multiLine'));
    }

    return details.length > 0 ? details.join(' | ') : null;
  }

  /**
   * データを表示用にフォーマット
   */
  private formatData(data: string): string {
    if (!data) return '';

    // 改行を可視化
    let formatted = data.replace(/\n/g, '↵').replace(/\t/g, '→').replace(/\r/g, '');

    // 長すぎる場合は切り詰め
    if (formatted.length > 100) {
      formatted = formatted.substring(0, 100) + '...';
    }

    return `"${formatted}"`;
  }

  /**
   * 1 件を足した後に末尾へ追従する。`refreshLogs` の描き直しの最中は省く (描き終えてから 1 回だけ流す。#1078)
   */
  private followTail(): void {
    if (this.autoScroll && !this.rebuilding) {
      this.scrollToBottom();
    }
  }

  /**
   * 最下部にスクロール
   */
  private scrollToBottom(): void {
    const logContent = this.container.parentElement;
    if (logContent) {
      logContent.scrollTop = logContent.scrollHeight;
    }
  }

  /**
   * リソースを解放
   */
  dispose(): void {
    disposeScreenshotPreviews(this.container);
  }
}
