/**
 * 開いているタブが無く、ファイルは残っているときの表示 (#1311)。ファイルも無いときのウェルカム画面
 * (`WelcomeScreenHandler.ts`) とは分ける: 書いたものは残っていて提出にも入ることと、一覧から開けることを知らせる
 */

import type { AppContext } from '../core/AppContext.js';

const panel = (): HTMLElement | null => document.getElementById('no-open-file');

/** エディタの代わりに案内を出す */
export function showNoOpenTab(): void {
  setShown(true);
}

/** 案内を下げてエディタに戻す。出していたら true */
export function hideNoOpenTab(): boolean {
  if (panel()?.hidden !== false) return false;
  setShown(false);
  return true;
}

/** 案内の「ファイルの一覧を開く」を配線する */
export function setupNoOpenTab(ctx: Pick<AppContext, 'explorer'>): void {
  panel()
    ?.querySelector('[data-action="open-explorer"]')
    ?.addEventListener('click', () => ctx.explorer?.reveal());
}

function setShown(shown: boolean): void {
  const element = panel();
  if (element) element.hidden = !shown;
  for (const id of ['editor', 'copy-code-btn']) {
    const covered = document.getElementById(id);
    if (covered) covered.style.display = shown ? 'none' : '';
  }
}
