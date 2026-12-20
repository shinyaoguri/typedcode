/**
 * PendingExamPackageStore - 試験の作業スペースへ渡す問題パッケージの受け渡し (#889)
 *
 * `/exam` で問題パッケージを選ぶと、その試験の作業スペース (`/w/exam/…`) へページごと移るので、移る前に**移動先の
 * 名前空間の sessionStorage** へ書き、移動先のゲートが読み込んだ状態で始まる。sessionStorage なので渡るのは同じ
 * ブラウザのタブの中だけ (`PendingClassPackageStore` と同じ)。
 *
 * **書くのは封印されたままのファイルだけ**で、監督コードと復号した問題は入れない。署名は移る前に確かめるが、
 * 保存領域は書き換えられるので、解錠のときにもう一度確かめる (`ExamStartGate`)。
 */

import { pendingExamPackageKey } from '../core/storageKeys.js';
import type { StorageNamespace } from '../core/workspace.js';
import { parseSealedExamPackage, type SealedExamPackage } from './sealedExamPackage.js';

/** 選んだ問題パッケージ (封印されたまま) と、画面に出すファイル名 */
export interface PickedExamPackage {
  filename: string;
  file: SealedExamPackage;
}

export const PendingExamPackageStore = {
  /**
   * 移動先の名前空間へ書く。書けなかった (容量不足・使えない環境) ら false で、呼び出し側は移動しない。
   * そのときは前に渡した別の版も消す (残すと、次に開いたときに選んでいないファイルで始まる)
   */
  put(namespace: StorageNamespace, { filename, file }: PickedExamPackage): boolean {
    try {
      sessionStorage.setItem(pendingExamPackageKey(namespace), JSON.stringify({ filename, file }));
      return true;
    } catch {
      this.clear(namespace);
      return false;
    }
  },

  /** 現在の作業スペースに届いている問題パッケージ。無い・読めないときは null */
  get(): PickedExamPackage | null {
    try {
      const raw = sessionStorage.getItem(pendingExamPackageKey());
      if (!raw) return null;
      const { filename, file } = JSON.parse(raw) as { filename?: unknown; file?: unknown };
      const parsed = parseSealedExamPackage(file);
      return parsed.ok ? { filename: String(filename ?? ''), file: parsed.file } : null;
    } catch {
      return null;
    }
  },

  /** 消す (開き終えたとき。省略すると現在の名前空間) */
  clear(namespace?: StorageNamespace): void {
    try {
      sessionStorage.removeItem(pendingExamPackageKey(namespace));
    } catch {
      /* 使えない環境では、残っているものも無い */
    }
  },
};
