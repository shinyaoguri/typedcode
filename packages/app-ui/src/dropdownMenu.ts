/**
 * DropdownMenu - ボタンで開閉するドロップダウンメニューの管理
 * 3 つのアプリの、左端のバーの設定メニュー (#1551) と、editor のエクスプローラーの「…」(#1513) が 1 つずつ使う。
 * 見た目は `styles/components/_activitybar.css` の `.activitybar-dropdown`
 */

export interface DropdownMenuOptions {
  buttonId: string;
  dropdownId: string;
}

export class DropdownMenu {
  private button: HTMLElement | null = null;
  private dropdown: HTMLElement | null = null;
  private boundHandleOutsideClick: (e: MouseEvent) => void;
  private boundHandleKeydown: (e: KeyboardEvent) => void;

  /** @param name 要素が見つからないときの警告の接頭辞 */
  constructor(private readonly name: string) {
    this.boundHandleOutsideClick = this.handleOutsideClick.bind(this);
    this.boundHandleKeydown = this.handleKeydown.bind(this);
  }

  /**
   * DOM要素を初期化
   */
  initialize(options: DropdownMenuOptions): boolean {
    this.button = document.getElementById(options.buttonId);
    this.dropdown = document.getElementById(options.dropdownId);

    if (!this.button || !this.dropdown) {
      console.warn(`[${this.name}] Required elements not found`);
      return false;
    }

    this.attach();
    return true;
  }

  /**
   * イベントリスナーをアタッチ
   */
  private attach(): void {
    if (!this.button || !this.dropdown) return;

    // a11y (#743): popup を持つボタンであることと、その開閉を支援技術に伝える。開閉は下の open / close / toggle に
    // 集約し、aria-expanded は `visible` クラスと必ず一緒に変える (メニューの外から直接クラスを外さない)
    this.button.setAttribute('aria-haspopup', 'true');
    this.syncExpanded();

    // クリックは document まで伝える。もう一方のメニューが開いていれば、そちらが外側のクリックとして閉じる
    this.button.addEventListener('click', () => this.toggle());

    document.addEventListener('click', this.boundHandleOutsideClick);
    document.addEventListener('keydown', this.boundHandleKeydown);
  }

  /**
   * 外側クリックでドロップダウンを閉じる
   */
  private handleOutsideClick(e: MouseEvent): void {
    if (!this.dropdown || !this.button) return;

    const target = e.target as Node;
    if (!this.dropdown.contains(target) && !this.button.contains(target)) {
      this.close();
    }
  }

  /** Escape で閉じ、メニューの中にあったフォーカスは開いたボタンへ戻す */
  private handleKeydown(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || !this.isVisible) return;
    const focusInside = this.dropdown?.contains(document.activeElement);
    this.close();
    if (focusInside) this.button?.focus();
  }

  /**
   * ドロップダウンを開く
   */
  open(): void {
    this.dropdown?.classList.add('visible');
    this.syncExpanded();
  }

  /**
   * ドロップダウンを閉じる
   */
  close(): void {
    this.dropdown?.classList.remove('visible');
    this.syncExpanded();
  }

  /**
   * ドロップダウンの表示/非表示を切り替え
   */
  toggle(): void {
    this.dropdown?.classList.toggle('visible');
    this.syncExpanded();
  }

  /** ボタンの aria-expanded を表示状態に合わせる */
  private syncExpanded(): void {
    this.button?.setAttribute('aria-expanded', String(this.isVisible));
  }

  /**
   * ドロップダウンが表示されているかを取得
   */
  get isVisible(): boolean {
    return this.dropdown?.classList.contains('visible') ?? false;
  }

  /**
   * リソースを解放
   */
  dispose(): void {
    document.removeEventListener('click', this.boundHandleOutsideClick);
    document.removeEventListener('keydown', this.boundHandleKeydown);
    this.button = null;
    this.dropdown = null;
  }
}
