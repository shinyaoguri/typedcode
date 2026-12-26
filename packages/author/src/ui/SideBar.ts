/**
 * 左端のアクティビティバーのボタンと、その右のサイドバーに出すビューの対応 (#1444)。「教材」(エクスプローラー)・
 * 「解答例の確認」・「書き出し」のどれか 1 つを出す。出しているビューのボタンをもう一度押すと、サイドバーを閉じる (VS Code と同じ)。
 *
 * 状態契約: ボタンは `data-action` = `view-explorer` / `view-checks` / `view-export` と `aria-pressed`。`#author-workspace` の
 * `data-side-view` は出しているビュー (`explorer` / `checks` / `export`)。閉じている間は空文字
 */

const SIDE_VIEWS = ['explorer', 'checks', 'export'] as const;

export type SideView = (typeof SIDE_VIEWS)[number];

export class SideBar {
  private current: SideView | null = null;

  constructor(
    private readonly workspace: HTMLElement,
    private readonly views: Readonly<Record<SideView, { button: HTMLButtonElement; element: HTMLElement }>>
  ) {
    for (const view of SIDE_VIEWS) {
      views[view].button.addEventListener('click', () => this.show(this.current === view ? null : view));
    }
    this.show('explorer');
  }

  show(view: SideView | null): void {
    this.current = view;
    this.workspace.dataset.sideView = view ?? '';
    for (const name of SIDE_VIEWS) {
      const { button, element } = this.views[name];
      element.hidden = name !== view;
      button.classList.toggle('active', name === view);
      button.setAttribute('aria-pressed', String(name === view));
    }
  }

  /** 教材フォルダを開いていない間は、ビューが無いので押せなくする */
  setEnabled(enabled: boolean): void {
    for (const name of SIDE_VIEWS) this.views[name].button.disabled = !enabled;
  }
}
