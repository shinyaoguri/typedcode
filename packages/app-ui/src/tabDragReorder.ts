/**
 * タブのドラッグでの並べ替え (#1339)。editor のタブ列と検証 Web のタブ列が使う。
 *
 * タブを押したときから離すまでの状態を 1 つだけ持ち、閾値を超えて動いたらドラッグ (ゴーストと区切りを出し、落とした位置へ
 * 並べ替える)、超えずに離したらクリックとして呼び出し側へ伝える。`other` を渡すと、もう 1 つのタブ列 (分割した片方) へも
 * 落とせる (#1576)。タブの並び・選択・描き直しは持たず、引数の関数で読み書きする
 * (アプリの状態や翻訳を import しない)。クラス名も引数で受け取り、見た目は各アプリの CSS が決める。
 * ドラッグ中は、押したタブに `dragging`、body に `tab-dragging` を付ける。
 */

export interface TabDragReorderOptions {
  /** タブが並ぶ要素 */
  container: HTMLElement;
  /** `container` の中のタブを選ぶセレクタ */
  tabSelector: string;
  /** タブの要素の id。タブの並び (`order`) の中の値と同じもの */
  tabIdOf: (tabEl: HTMLElement) => string | undefined;
  /** この中を押してもドラッグもクリックも始めない (閉じるボタン・名前の入力欄など) */
  ignoreSelector: string;
  /** ポインタに付いて動くゴーストのクラスと、タブから写す部分のセレクタ (写す順) */
  ghost: { className: string; parts: readonly string[] };
  /** 落とす位置を示す区切りのクラス */
  placeholderClassName: string;
  /** タブの後ろに並ぶ要素 (追加ボタンなど)。末尾へ落とすときの区切りはこの前に置く。無ければ `container` の末尾 */
  trailingSelector?: string;
  /** いまのタブの並び (id) */
  order: () => readonly string[];
  /** 並べ替える (`order` の位置) */
  reorder: (fromIndex: number, toIndex: number) => void;
  /** 並べ替えのほかに落とせるタブ列。`beforeId` は落とした所のすぐ後ろのタブ (末尾なら null) */
  other?: {
    /** 今は落とせなければ null */
    container: () => HTMLElement | null;
    onDrop: (tabId: string, beforeId: string | null) => void;
  };
  /** 動かさずに離した。`render` の後に呼ぶ (タブの要素は作り直されている) */
  onClick: (tabId: string) => void;
  /** タブ列を描き直す。離したとき・取り消したときに 1 回呼ぶ */
  render: () => void;
}

/** ドラッグ開始の移動閾値 (ピクセル) */
const DRAG_THRESHOLD = 5;

/** 押してから離すまでの状態 */
interface Press {
  tabId: string;
  tabEl: HTMLElement;
  startX: number;
  startY: number;
  /** タブの左上から、押した点までの距離 */
  offsetX: number;
  offsetY: number;
  initialIndex: number;
  /** 閾値を超えて動いた後だけ持つ */
  drag: { ghost: HTMLElement; placeholder: HTMLElement } | null;
}

export class TabDragReorder {
  private press: Press | null = null;

  constructor(private readonly options: TabDragReorderOptions) {}

  /** タブの要素に付ける。要素を作り直したら付け直す */
  attach(tabEl: HTMLElement, tabId: string): void {
    tabEl.addEventListener('mousedown', (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest(this.options.ignoreSelector)) return;
      // 左クリックのみ
      if (e.button !== 0) return;
      this.start(e, tabEl, tabId);
    });
  }

  /** 途中のドラッグをやめ、ゴースト・区切り・document のリスナーを片付けて描き直す */
  cancel(): void {
    this.press?.tabEl.classList.remove('dragging');
    this.press?.drag?.placeholder.remove();
    this.press?.drag?.ghost.remove();
    this.press = null;
    document.body.classList.remove('tab-dragging');
    document.removeEventListener('mousemove', this.handleMouseMove);
    document.removeEventListener('mouseup', this.handleMouseUp);
    this.options.render();
  }

  /** 押した。まだドラッグは始めず、閾値を超えて動くのを待つ */
  private start(e: MouseEvent, tabEl: HTMLElement, tabId: string): void {
    const initialIndex = this.options.order().indexOf(tabId);
    if (initialIndex === -1) return;
    const rect = tabEl.getBoundingClientRect();
    this.press = {
      tabId,
      tabEl,
      startX: e.clientX,
      startY: e.clientY,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
      initialIndex,
      drag: null,
    };
    document.addEventListener('mousemove', this.handleMouseMove);
    document.addEventListener('mouseup', this.handleMouseUp);
  }

  private readonly handleMouseMove = (e: MouseEvent): void => {
    const press = this.press;
    if (!press) return;
    if (!press.drag) {
      if (Math.hypot(e.clientX - press.startX, e.clientY - press.startY) < DRAG_THRESHOLD) return;
      press.drag = { ghost: this.createGhost(press.tabEl), placeholder: this.createPlaceholder() };
      press.tabEl.classList.add('dragging');
      document.body.classList.add('tab-dragging');
    }
    press.drag.ghost.style.left = `${e.clientX - press.offsetX}px`;
    press.drag.ghost.style.top = `${e.clientY - press.offsetY}px`;
    this.placePlaceholder(press.drag.placeholder, press.tabEl, e);
  };

  private readonly handleMouseUp = (e: MouseEvent): void => {
    const press = this.press;
    if (!press) return;
    if (!press.drag) {
      this.cancel();
      this.options.onClick(press.tabId);
      return;
    }
    const other = this.otherAt(e);
    if (other) {
      const next = this.tabAfter(other, press.tabEl, e.clientX);
      this.options.other?.onDrop(press.tabId, (next && this.options.tabIdOf(next)) ?? null);
      this.cancel();
      return;
    }
    const newIndex = this.dropIndex(press, e.clientX);
    if (newIndex !== -1 && newIndex !== press.initialIndex) this.options.reorder(press.initialIndex, newIndex);
    this.cancel();
  };

  /** ポインタが上にある、もう 1 つのタブ列 */
  private otherAt({ clientX, clientY }: MouseEvent): HTMLElement | null {
    const container = this.options.other?.container();
    if (!container) return null;
    const { left, right, top, bottom } = container.getBoundingClientRect();
    return clientX >= left && clientX < right && clientY >= top && clientY < bottom ? container : null;
  }

  /** ポインタの右に中央がある最初のタブ (押したタブを除く)。無ければ null (末尾へ落とす) */
  private tabAfter(container: HTMLElement, dragged: HTMLElement, clientX: number): HTMLElement | null {
    for (const tabEl of container.querySelectorAll<HTMLElement>(this.options.tabSelector)) {
      if (tabEl === dragged) continue;
      const rect = tabEl.getBoundingClientRect();
      if (clientX < rect.left + rect.width / 2) return tabEl;
    }
    return null;
  }

  /** 離した位置の、並べ替えた後の番号 */
  private dropIndex(press: Press, clientX: number): number {
    const order = this.options.order();
    const next = this.tabAfter(this.options.container, press.tabEl, clientX);
    const nextIndex = next ? order.indexOf(this.options.tabIdOf(next) ?? '') : -1;
    if (nextIndex === -1) return order.length - 1;
    // 押したタブより後ろへ動かすときは、抜けた分だけ前へずれる
    return nextIndex > press.initialIndex ? nextIndex - 1 : nextIndex;
  }

  private placePlaceholder(placeholder: HTMLElement, dragged: HTMLElement, e: MouseEvent): void {
    const { trailingSelector } = this.options;
    const container = this.otherAt(e) ?? this.options.container;
    placeholder.remove();
    const before =
      this.tabAfter(container, dragged, e.clientX) ??
      (trailingSelector ? container.querySelector(trailingSelector) : null);
    container.insertBefore(placeholder, before);
  }

  /** ポインタに付いて動く半透明のタブ */
  private createGhost(tabEl: HTMLElement): HTMLElement {
    const ghost = document.createElement('div');
    ghost.className = this.options.ghost.className;
    for (const selector of this.options.ghost.parts) {
      const part = tabEl.querySelector(selector);
      if (part) ghost.appendChild(part.cloneNode(true));
    }
    document.body.appendChild(ghost);
    return ghost;
  }

  private createPlaceholder(): HTMLElement {
    const placeholder = document.createElement('div');
    placeholder.className = this.options.placeholderClassName;
    return placeholder;
  }
}
