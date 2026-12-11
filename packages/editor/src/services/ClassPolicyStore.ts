/**
 * ClassPolicyStore - `/class` `/assignment` の保存領域に残っている `.tcclass` の方針 (#645) を読む
 *
 * #646 より前は、入口のページのまま問題を読み込み、その方針をモード別の localStorage (`classPolicyKey`) に
 * 覚えていた。そのときのセッションを従来の URL で開いたときに、読み込んだときと同じ能力で起動するために読む。
 * 新しくは書かない (問題は作業スペース `/w/class/…` で開き、方針は URL が持つ)。解除は設定メニューのリセット。
 *
 * 読み出しは shared の `parseClassPolicy` を通す (壊れた値・部分的な値は「方針なし」= 入口の能力に戻す)。
 */

import { parseClassPolicy, type ClassPolicy } from '@typedcode/shared';
import { classPolicyKey } from '../core/storageKeys.js';

export const ClassPolicyStore = {
  /** 保存してある方針。無い・読めないときは null (入口の能力のまま) */
  get(): ClassPolicy | null {
    try {
      const raw = localStorage.getItem(classPolicyKey());
      return raw ? parseClassPolicy(JSON.parse(raw)) : null;
    } catch {
      return null;
    }
  },
};
