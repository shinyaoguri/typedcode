/**
 * PendingClassPackageStore - 作業スペースへ渡す `.tcclass` の受け渡し (#646)
 *
 * 問題を読み込むと配布物の作業スペース (`/w/class/…`) へページごと移るので、移る前に**移動先の名前空間の
 * sessionStorage** へ配布物を書き、移動先が起動時に読んでタブを開く。sessionStorage なので渡るのは同じ
 * ブラウザのタブの中だけで、ほかのタブで開いている作業スペースには影響しない。
 *
 * 配布物には、読み込んだ場所で決めた方針 (`policyForPackage`) を書き込んでから渡す (方針の無い旧ファイルも、
 * 移動先では作業スペースの方針を持つ)。
 *
 * **教材 (ADR-0715 / #1257) は対応だけを渡す**: 中身は移る前に移動先の IndexedDB (`ClassMaterialStore`) へ書き終えて
 * あり、ここには教材を除いた配布物 (`tcclass/1` の形) に、対応の一覧 `materialRefs` (問題 ID・名前・大きさ・SHA-256) を
 * 足して書く。sessionStorage は約 5 MiB しか入らず、5 MiB の教材を Base64 にすると入らないため。`materialRefs` は
 * `tcclass/1` の知らないキーなので、配布物の検査 (`parseClassPackage`) は落とし、ここで別に確かめる。
 */

import { parseClassPackage, type ClassPackage } from '@typedcode/shared';
import { pendingClassPackageKey } from '../core/storageKeys.js';
import type { StorageNamespace } from '../core/workspace.js';
import { type ClassProblems, parseClassMaterialRefs } from './classMaterials.js';

export const PendingClassPackageStore = {
  /** 移動先の名前空間へ書く。書けなかった (容量不足・使えない環境) ら false で、呼び出し側は移動しない */
  put(namespace: StorageNamespace, { package: pkg, materials }: ClassProblems): boolean {
    try {
      const value: ClassPackage & { materialRefs?: ClassProblems['materials'] } =
        materials.length > 0 ? { ...pkg, materialRefs: materials } : pkg;
      sessionStorage.setItem(pendingClassPackageKey(namespace), JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  },

  /** 現在の作業スペースに届いている配布物。無い・読めない (教材の対応が壊れているときも) ときは null */
  get(): ClassProblems | null {
    try {
      const raw = sessionStorage.getItem(pendingClassPackageKey());
      if (!raw) return null;
      const json = JSON.parse(raw) as { materialRefs?: unknown };
      const pkg = parseClassPackage(json);
      if (!pkg) return null;
      if (json.materialRefs === undefined) return { package: pkg, materials: [] };
      const materials = parseClassMaterialRefs(
        json.materialRefs,
        pkg.bundle.problems.map(({ problemId }) => problemId)
      );
      return materials ? { package: pkg, materials } : null;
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
