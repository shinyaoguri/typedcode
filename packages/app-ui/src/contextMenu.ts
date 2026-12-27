/**
 * 右クリックのメニュー (#1508)。VS Code のコンテキストメニューと同じ操作で動く。文言と処理は呼び出し側が渡す。
 *
 * - ポインタの位置か、行の下 (キーボードで開いたとき) に出し、画面からはみ出さない所へ寄せる
 * - キー: 上下で移動 (端で反対側へ回る)、Home・End、Enter・Space で実行、頭文字でその項目へ、Escape と Tab で閉じる
 * - 項目を選ぶか、外を押す・ウィンドウがフォーカスを失う・スクロールすると閉じる。閉じるとフォーカスを開いた所へ戻してから、
 *   項目の処理を呼ぶ (処理がダイアログや入力欄へフォーカスを移せるように)
 * - 状態契約: メニューは `role="menu"` と `data-menu`、項目は `role="menuitem"` と `data-action`
 */

export interface MenuItem {
  /** `data-action` に付ける名前 */
  readonly action: string;
  readonly label: string;
  /** 右に薄く出すキーの表記 (`F2` など) */
  readonly shortcut?: string;
  readonly run: () => void;
}

export interface ContextMenuOptions {
  /** `data-menu` に付ける名前 */
  readonly name: string;
  /** 支援技術向けの名前 */
  readonly label: string;
  /** 区切り線で分ける項目の組。空の組は飛ばす */
  readonly groups: readonly (readonly MenuItem[])[];
  readonly x: number;
  readonly y: number;
  /** 閉じたときにフォーカスを戻す所 (省略は開いたときのフォーカス) */
  readonly returnFocus?: HTMLElement;
}

/** 今開いているメニューを閉じる関数 (同時に開くのは 1 つだけ) */
let closeOpenMenu: (() => void) | null = null;

export function showContextMenu(options: ContextMenuOptions): void {
  closeOpenMenu?.();
  const groups = options.groups.filter((group) => group.length > 0);
  if (groups.length === 0) return;

  const menu = document.createElement('div');
  menu.className = 'context-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', options.label);
  menu.dataset.menu = options.name;
  menu.tabIndex = -1;
  const items = groups.flat();
  const elements: HTMLElement[] = [];
  groups.forEach((group, at) => {
    if (at > 0) {
      const separator = document.createElement('div');
      separator.className = 'context-menu-separator';
      separator.setAttribute('role', 'separator');
      menu.appendChild(separator);
    }
    for (const item of group) {
      const element = createItem(item);
      elements.push(element);
      menu.appendChild(element);
    }
  });

  const returnFocus = options.returnFocus ?? (document.activeElement as HTMLElement | null);
  const listeners = new AbortController();
  const close = (): void => {
    if (closeOpenMenu !== close) return;
    closeOpenMenu = null;
    listeners.abort();
    const hadFocus = menu.contains(document.activeElement);
    menu.remove();
    if (hadFocus) returnFocus?.focus();
  };
  closeOpenMenu = close;

  const choose = (index: number): void => {
    close();
    items[index]?.run();
  };
  const focusAt = (index: number): void => elements[(index + elements.length) % elements.length]?.focus();
  const indexOf = (target: EventTarget | null): number =>
    elements.findIndex((element) => target instanceof Node && element.contains(target));

  menu.addEventListener('click', (e) => {
    const index = indexOf(e.target);
    if (index !== -1) choose(index);
  });
  menu.addEventListener('mousemove', (e) => {
    const index = indexOf(e.target);
    if (index !== -1 && elements[index] !== document.activeElement) elements[index]!.focus();
  });
  menu.addEventListener('contextmenu', (e) => e.preventDefault());
  menu.addEventListener('keydown', (e) => {
    const current = indexOf(document.activeElement);
    const at = keyTarget(e, current, items);
    if (at === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    if (at === 'close') close();
    else if (at === 'choose') choose(current);
    else focusAt(at);
  });

  const { signal } = listeners;
  const closeFromOutside = (e: Event): void => {
    if (!(e.target instanceof Node && menu.contains(e.target))) close();
  };
  document.addEventListener('pointerdown', closeFromOutside, { capture: true, signal });
  document.addEventListener('scroll', closeFromOutside, { capture: true, signal });
  window.addEventListener('blur', close, { signal });
  window.addEventListener('resize', close, { signal });

  document.body.appendChild(menu);
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(0, Math.min(options.x, window.innerWidth - width))}px`;
  menu.style.top = `${Math.max(0, options.y + height > window.innerHeight ? options.y - height : options.y)}px`;
  elements[0]?.focus({ preventScroll: true });
}

function createItem({ action, label, shortcut }: MenuItem): HTMLElement {
  const element = document.createElement('div');
  element.className = 'context-menu-item';
  element.setAttribute('role', 'menuitem');
  element.dataset.action = action;
  element.tabIndex = -1;
  const text = document.createElement('span');
  text.textContent = label;
  element.appendChild(text);
  if (shortcut !== undefined) {
    const key = document.createElement('span');
    key.className = 'context-menu-shortcut';
    key.textContent = shortcut;
    // 名前に混ぜず、キーとして伝える
    key.setAttribute('aria-hidden', 'true');
    element.setAttribute('aria-keyshortcuts', shortcut);
    element.appendChild(key);
  }
  return element;
}

/** 打ったキーで移る先の番号か、すること。扱わないキーは undefined */
function keyTarget(
  e: KeyboardEvent,
  current: number,
  items: readonly MenuItem[]
): number | 'close' | 'choose' | undefined {
  switch (e.key) {
    case 'ArrowDown':
      return current + 1;
    case 'ArrowUp':
      return current === -1 ? items.length - 1 : current - 1;
    case 'Home':
      return 0;
    case 'End':
      return items.length - 1;
    case 'Enter':
    case ' ':
      return 'choose';
    case 'Escape':
    case 'Tab':
      return 'close';
  }
  if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return undefined;
  const typed = e.key.toLowerCase();
  const offset = items.findIndex((_, i) =>
    items[(current + 1 + i) % items.length]!.label.toLowerCase().startsWith(typed)
  );
  return offset === -1 ? undefined : (current + 1 + offset) % items.length;
}
