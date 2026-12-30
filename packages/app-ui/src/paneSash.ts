/**
 * サイドバーの境目 (VS Code の sash。#1608)。境目を引いて、左のパネルの幅を変える。見た目は `styles/components/_sash.css`。
 *
 * 帯 (`.sash`) は、左のパネルと、残りの幅を取る右の要素の間に並べる。幅の既定値 (`flex-basis`) と、2 つの要素の狭める限度
 * (`min-width`) は CSS が持ち、ここでは読むだけにする。CSS の側でも限度が効くので、画面が狭くなればパネルが縮む。
 *
 * - パネルの限度の半分より狭い所まで引くと閉じ、引き戻すと開く。閉じていても、帯を引けば開く
 * - 引いて閉じたときは、引き始めの幅を残す (次に開いたときの幅になる)
 * - ダブルクリックで既定の幅に戻す
 * - 矢印キーでも幅を変える (VS Code には無い。ドラッグできない人のため)
 */

export interface PaneSashOptions {
  sash: HTMLElement;
  /** 幅を変える、左のパネル */
  pane: HTMLElement;
  /** 残りの幅を取る、右の要素 */
  rest: HTMLElement;
  /** 幅を残す `localStorage` のキー。書けない環境では、その場の幅だけが変わる */
  storageKey: string;
  isOpen: () => boolean;
  /** 引いて開閉した。呼び出し側は `refresh` も呼ぶ */
  setOpen: (open: boolean) => void;
}

const KEY_STEP = 10;

export class PaneSash {
  private readonly sash: HTMLElement;
  private readonly pane: HTMLElement;
  private readonly rest: HTMLElement;
  private drag: { startX: number; startWidth: number; startBasis: string } | null = null;

  constructor(private readonly options: PaneSashOptions) {
    const { sash, pane, rest } = options;
    this.sash = sash;
    this.pane = pane;
    this.rest = rest;
    this.pane.style.flexBasis = this.readStored();

    // 押してもエディタからフォーカスを奪わず、文字の選択も始めない
    sash.addEventListener('mousedown', (e) => e.preventDefault());
    sash.addEventListener('pointerdown', (e) => this.start(e));
    sash.addEventListener('pointermove', (e) => this.move(e));
    for (const type of ['pointerup', 'pointercancel'] as const) sash.addEventListener(type, () => this.end());
    sash.addEventListener('dblclick', () => this.reset());
    sash.addEventListener('keydown', (e) => this.onKey(e));
    sash.addEventListener('focus', () => this.refresh()); // 画面の幅が変わった後の値にする
    // 帯の上にファイルを落としたときに、ブラウザがそれを開いてページを離れないように
    for (const type of ['dragover', 'drop'] as const) {
      sash.addEventListener(type, (e) => {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
      });
    }
    this.refresh();
  }

  /** 開閉か幅が変わった。支援技術に伝える値を直す。閉じている間は Tab で止まらない */
  refresh(): void {
    const { min, max } = this.limits();
    this.sash.tabIndex = this.options.isOpen() ? 0 : -1;
    this.sash.setAttribute('aria-valuemin', String(min));
    this.sash.setAttribute('aria-valuemax', String(max));
    this.sash.setAttribute('aria-valuenow', String(this.pane.offsetWidth));
  }

  private limits(): { min: number; max: number } {
    const minWidth = (el: HTMLElement) => Number.parseFloat(getComputedStyle(el).minWidth) || 0;
    const min = minWidth(this.pane);
    return { min, max: Math.max(min, this.pane.offsetWidth + this.rest.offsetWidth - minWidth(this.rest)) };
  }

  private start(e: PointerEvent): void {
    if (e.button !== 0) return;
    // iframe やエディタの上へ出ても、離すまでこの帯が受け取る
    this.sash.setPointerCapture(e.pointerId);
    this.drag = { startX: e.clientX, startWidth: this.pane.offsetWidth, startBasis: this.pane.style.flexBasis };
  }

  private move(e: PointerEvent): void {
    const { drag } = this;
    if (!drag) return;
    const width = drag.startWidth + e.clientX - drag.startX;
    const open = width >= this.limits().min / 2;
    if (open !== this.options.isOpen()) this.options.setOpen(open);
    if (open) this.resize(width);
  }

  private end(): void {
    const { drag } = this;
    this.drag = null;
    if (!drag) return;
    if (this.options.isOpen()) this.store(this.pane.style.flexBasis);
    else this.pane.style.flexBasis = drag.startBasis;
  }

  private resize(width: number): void {
    const { min, max } = this.limits();
    this.pane.style.flexBasis = `${Math.round(Math.min(max, Math.max(min, width)))}px`;
    this.refresh();
  }

  private reset(): void {
    if (!this.options.isOpen()) return;
    this.pane.style.flexBasis = '';
    this.store('');
    this.refresh();
  }

  private onKey(e: KeyboardEvent): void {
    const step = { ArrowLeft: -KEY_STEP, ArrowRight: KEY_STEP }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    this.resize(this.pane.offsetWidth + step);
    this.store(this.pane.style.flexBasis);
  }

  private readStored(): string {
    try {
      return localStorage.getItem(this.options.storageKey) ?? ''; // 幅として読めない値は、style が受け取らない
    } catch {
      return '';
    }
  }

  private store(basis: string): void {
    try {
      if (basis) localStorage.setItem(this.options.storageKey, basis);
      else localStorage.removeItem(this.options.storageKey);
    } catch (error) {
      console.warn('[TypedCode] Failed to save the pane width:', error);
    }
  }
}
