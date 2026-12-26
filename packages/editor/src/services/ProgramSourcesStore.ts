/**
 * ProgramSourcesStore - 入口の C のタブごとに、一緒にコンパイルするほかのタブ (#713) を覚えておくストア
 *
 * モード別の localStorage (`programSourcesKey`) に `{ [入口のタブ ID]: タブ ID[] }` の JSON で持つ。リロードしても
 * 同じ集合で実行するため (引数 #712 の `RunArgsStore` と同じ流儀)。**集合は名前ではなくタブの ID で持つ**: 改名しても
 * 同じタブを指し、同じ名前のタブ (別の課題の `main.c`) を取り違えない (ADR-0066)。今あるタブか・C か・名前は、
 * 実行の開始時に `execution/programSources.ts` が引き直す (削除したファイルの ID は残してよい。「閉じたタブ」から開き直すと
 * 同じ ID で戻る = #317)。解除は設定メニューのリセット (現在のモードの分だけ消える。#323)、何も選ばない保存、
 * 前のセッションを「完全に削除する」(`app/sessionStart.ts`)。選んだ集合は proof にも ZIP にも入らない。
 *
 * 読み出しは壊れた値を「選んでいない」(`[]`) として扱い、投げない。localStorage が使えない環境でも投げない。
 * 書き込めなかったとき (容量切れ・使えない環境) は `set` が false を返し、呼び出し側 (ダイアログ) が理由を出す
 * (保存したつもりで実は残っていない、を作らない)。
 */

import { MAX_PROGRAM_SOURCES } from '@typedcode/code-runtime/program-sources';
import { programSourcesKey } from '../core/storageKeys.js';

/** 入口 1 つに選べるタブの数の上限 (入口を含めて `MAX_PROGRAM_SOURCES`) */
export const MAX_PROGRAM_SOURCE_TABS = MAX_PROGRAM_SOURCES - 1;

type ProgramSourcesMap = Record<string, unknown>;

function readMap(): ProgramSourcesMap {
  try {
    const raw = localStorage.getItem(programSourcesKey());
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as ProgramSourcesMap) : {};
  } catch {
    return {};
  }
}

/** 書き込めたら true。容量切れ・localStorage が使えない環境では投げずに false */
function writeMap(map: ProgramSourcesMap): boolean {
  try {
    if (Object.keys(map).length === 0) localStorage.removeItem(programSourcesKey());
    else localStorage.setItem(programSourcesKey(), JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

/** 文字列の配列から、重複と入口自身を除く (最初に出てきた順) */
function normalize(entryTabId: string, ids: readonly string[]): string[] {
  const seen = new Set<string>([entryTabId]);
  const result: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export const ProgramSourcesStore = {
  /**
   * 入口のタブに選んであるタブの ID (保存した順)。無い・壊れている (文字列の配列でない) ときは `[]`。重複と入口自身を除き、
   * `MAX_PROGRAM_SOURCE_TABS` 件までにする。返り値は複製
   */
  get(entryTabId: string): string[] {
    const map = readMap();
    const value = Object.hasOwn(map, entryTabId) ? map[entryTabId] : undefined;
    if (!isStringArray(value)) return [];
    return normalize(entryTabId, value).slice(0, MAX_PROGRAM_SOURCE_TABS);
  },

  /**
   * 入口のタブに選んだタブを保存する (重複と入口自身は除いて保存する)。上限 (`MAX_PROGRAM_SOURCE_TABS`) を超えたときと、
   * localStorage に書き込めなかったときは false を返す (呼び出し側が理由を出す)。空の配列は「選んでいない」で、
   * その入口の項目を消す
   */
  set(entryTabId: string, ids: readonly string[]): boolean {
    const normalized = normalize(entryTabId, ids);
    if (normalized.length > MAX_PROGRAM_SOURCE_TABS) return false;
    const map = readMap();
    if (normalized.length === 0) delete map[entryTabId];
    else map[entryTabId] = normalized;
    return writeMap(map);
  },

  /** 入口のタブの項目を消す */
  delete(entryTabId: string): void {
    const map = readMap();
    if (!Object.hasOwn(map, entryTabId)) return;
    delete map[entryTabId];
    writeMap(map);
  },

  /**
   * 現在のモードの全部の入口の項目を消す。前のセッションを「完全に削除する」とき (`app/sessionStart.ts`) に、
   * 消えたタブの集合を残さないために呼ぶ。投げない
   */
  clearAll(): void {
    try {
      localStorage.removeItem(programSourcesKey());
    } catch {
      /* 使えない環境では、消すものも読めない */
    }
  },
};
