/**
 * 左端のアクティビティバーのボタンと、その右のサイドバーに出すビューの対応 (#1444)。「教材」(エクスプローラー) と
 * 「解答例の確認」のどちらかを出す。出しているビューのボタンをもう一度押すと、サイドバーを閉じる (VS Code と同じ)。
 *
 * 状態契約: ボタンは `data-action` = `view-explorer` / `view-checks` と `aria-pressed`。`#author-workspace` の
 * `data-side-view` は出しているビュー (`explorer` / `checks`)。閉じている間は空文字
 */

export type SideView = 'explorer' | 'checks';

export class SideBar {
  private current: SideView | null = null;

  constructor(
    private readonly workspace: HTMLElement,
    private readonly views: Readonly<Record<SideView, { button: HTMLButtonElement; element: HTMLElement }>>
  ) {
    for (const view of ['explorer', 'checks'] as const) {
      views[view].button.addEventListener('click', () => this.show(this.current === view ? null : view));
    }
    this.show('explorer');
  }

  show(view: SideView | null): void {
    this.current = view;
    this.workspace.dataset.sideView = view ?? '';
    for (const name of ['explorer', 'checks'] as const) {
      const { button, element } = this.views[name];
      element.hidden = name !== view;
      button.classList.toggle('active', name === view);
      button.setAttribute('aria-pressed', String(name === view));
    }
  }

  /** 教材フォルダを開いていない間は、ビューが無いので押せなくする */
  setEnabled(enabled: boolean): void {
    for (const name of ['explorer', 'checks'] as const) this.views[name].button.disabled = !enabled;
  }
}
