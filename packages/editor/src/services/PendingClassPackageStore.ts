/**
 * PendingClassPackageStore - 作業スペースへ渡す `.tcclass` の受け渡し (#646)
 *
 * 問題を読み込むと配布物の作業スペース (`/w/class/…`) へページごと移るので、移る前に**移動先の名前空間の
 * sessionStorage** へ配布物を書き、移動先が起動時に読んでタブを開く。sessionStorage なので渡るのは同じ
 * ブラウザのタブの中だけで、ほかのタブで開いている作業スペースには影響しない。
 *
 * 配布物には、読み込んだ場所で決めた方針 (`policyForPackage`) を書き込んでから渡す (方針の無い旧ファイルも、
 * 移動先では作業スペースの方針を持つ)。
 */

import { parseClassPackage, type ClassPackage } from '@typedcode/shared';
import { pendingClassPackageKey } from '../core/storageKeys.js';
import type { StorageNamespace } from '../core/workspace.js';

export const PendingClassPackageStore = {
  /** 移動先の名前空間へ書く。書けなかった (容量不足・使えない環境) ら false で、呼び出し側は移動しない */
  put(namespace: StorageNamespace, pkg: ClassPackage): boolean {
    try {
      sessionStorage.setItem(pendingClassPackageKey(namespace), JSON.stringify(pkg));
      return true;
    } catch {
      return false;
    }
  },

  /** 現在の作業スペースに届いている配布物。無い・読めないときは null */
  get(): ClassPackage | null {
    try {
      const raw = sessionStorage.getItem(pendingClassPackageKey());
      return raw ? parseClassPackage(JSON.parse(raw)) : null;
    } catch {
      return null;
    }
  },

  /** 消す (開き終えたとき。移動をやめたときは移動先の名前空間を渡す) */
  clear(namespace?: StorageNamespace): void {
    try {
      sessionStorage.removeItem(pendingClassPackageKey(namespace));
    } catch {
      /* 使えない環境では、残っているものも無い */
    }
  },
};
