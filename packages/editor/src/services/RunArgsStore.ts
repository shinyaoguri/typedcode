/**
 * RunArgsStore - タブごとのプログラムの引数 (#712) を覚えておくストア
 *
 * モード別の localStorage (`runArgsKey`) に `{ [tabId]: string[] }` の JSON で持つ。リロードしても同じタブで
 * 同じ引数で実行するため。解除は設定メニューのリセット (現在のモードの分だけ消える。#323) か、空の引数の保存。
 * 引数は実行の入力で、proof には記録しない (`execution/runArgs.ts`)。
 *
 * 読み出しは壊れた値・上限を超えた値を「引数なし」(`[]`) として扱い、投げない。localStorage が使えない環境でも
 * 投げない (保存できないときは、リロード後に引数なしへ戻るだけ)。
 */

import { runArgsKey } from '../core/storageKeys.js';
import { isValidRunArgs, validateRunArgs } from '../execution/runArgs.js';

type RunArgsMap = Record<string, string[]>;

function readMap(): RunArgsMap {
  try {
    const raw = localStorage.getItem(runArgsKey());
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as RunArgsMap) : {};
  } catch {
    return {};
  }
}

function writeMap(map: RunArgsMap): void {
  try {
    if (Object.keys(map).length === 0) localStorage.removeItem(runArgsKey());
    else localStorage.setItem(runArgsKey(), JSON.stringify(map));
  } catch {
    /* 保存できない環境では、リロード後に引数なしへ戻るだけ */
  }
}

export const RunArgsStore = {
  /** タブの引数。無い・壊れている・上限を超えているときは `[]` (引数なし)。返り値は複製 */
  get(tabId: string): string[] {
    const map = readMap();
    const value: unknown = Object.hasOwn(map, tabId) ? map[tabId] : undefined;
    return isValidRunArgs(value) ? [...value] : [];
  },

  /**
   * タブの引数を保存する。上限を超えた引数は保存せずに false を返す (呼び出し側が理由を出す)。
   * 空の配列は「引数なし」で、そのタブの項目を消す
   */
  set(tabId: string, args: readonly string[]): boolean {
    if (!validateRunArgs(args).ok) return false;
    const map = readMap();
    if (args.length === 0) delete map[tabId];
    else map[tabId] = [...args];
    writeMap(map);
    return true;
  },

  /** タブの引数を消す */
  delete(tabId: string): void {
    const map = readMap();
    if (!Object.hasOwn(map, tabId)) return;
    delete map[tabId];
    writeMap(map);
  },
};
