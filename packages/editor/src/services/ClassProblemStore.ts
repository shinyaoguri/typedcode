/**
 * ClassProblemStore - class モード (ADR-0014) の問題本文 表示用ストア
 *
 * 平文 `.tcclass` から展開した各問の本文 (statement) を **filename キー**で localStorage に
 * sticky 保存する。**用途は「リロード/タブ切替時の問題再表示」のみ**。
 *
 * exam の ExamPackageStore は problemId キー (束縛コンテキスト examContext が問題を持つ) だが、
 * class タブは **examContext を持たない** (root 束縛なし、tier ①) ため problemId を proof から
 * 引けない。代わりに **タブの filename** (セッション/リロードで安定・一意) で問題本文を照合する。
 *
 * 問題は公開前提なので localStorage 保存で機密性の損失はない。解除は設定メニューのリセット (現在のモードの分だけ消える。#323)。
 *
 * **教材の対応 (ADR-0715 / #1257)** は別のキー (`classProblemMaterialsKey`) に、**問題 ID** で持つ: 問題 ID → 教材
 * (`path`・大きさ・SHA-256) と、タブの ID → 問題 ID。教材はタブを改名しても同じ問題のものを渡すので、ファイル名では
 * 引かない。タブの ID は作成時の値で、再読み込みでも変わらない。中身は `ClassMaterialStore` (IndexedDB) にある。
 */

import type { ProblemExample } from '@typedcode/shared';
import { classProblemMaterialsKey, classProblemsKey } from '../core/storageKeys.js';
import { type ClassMaterialRef, parseClassMaterialRefs } from './classMaterials.js';

export interface StoredClassProblem {
  problemId: string;
  /** 問題文 (Markdown) */
  statement: string;
  /** 問題の入出力例 (#648)。問題が持つときだけ。入出力例より前に保存した分には無い */
  examples?: ProblemExample[];
}

/** filename → 問題本文。タブ切替/復元時に active タブの filename で照合する。 */
type ProblemMap = Record<string, StoredClassProblem>;

function readAll(): ProblemMap {
  try {
    const raw = localStorage.getItem(classProblemsKey());
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object') return parsed as ProblemMap;
  } catch {
    /* 壊れていれば空として扱う */
  }
  return {};
}

function writeAll(map: ProblemMap): void {
  try {
    localStorage.setItem(classProblemsKey(), JSON.stringify(map));
  } catch {
    /* 保存不可環境では諦める (表示用キャッシュなので致命ではない) */
  }
}

/** 教材 1 件 (問題 ID は持ち主の問題が持つ) */
export type StoredClassMaterial = Omit<ClassMaterialRef, 'problemId'>;

/** 教材の対応。`problems` は問題 ID → 教材 (1 件以上)、`tabs` はタブの ID → 問題 ID */
interface MaterialIndex {
  problems: Record<string, StoredClassMaterial[]>;
  tabs: Record<string, string>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function readMaterialIndex(): MaterialIndex {
  try {
    const raw = localStorage.getItem(classProblemMaterialsKey());
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (isRecord(parsed) && isRecord(parsed.problems) && isRecord(parsed.tabs)) {
      return parsed as unknown as MaterialIndex;
    }
  } catch {
    /* 壊れていれば空として扱う (教材の無い問題として、配布物の読み込み直しで戻る) */
  }
  return { problems: {}, tabs: {} };
}

/** 書けたら true。表示用のキャッシュと違い、書けないことを呼び出し側に返す (教材なしで実行させないため) */
function writeMaterialIndex(index: MaterialIndex): boolean {
  try {
    localStorage.setItem(classProblemMaterialsKey(), JSON.stringify(index));
    return true;
  } catch {
    return false;
  }
}

export const ClassProblemStore = {
  /** filename キーで問題本文を保存する */
  save(filename: string, problem: StoredClassProblem): void {
    const map = readAll();
    map[filename] = problem;
    writeAll(map);
  },

  /** filename に対応する保存済み問題を取得する (無ければ null) */
  get(filename: string): StoredClassProblem | null {
    return readAll()[filename] ?? null;
  },

  /** 任意の保存済み問題を 1 つ返す (照合失敗時のフォールバック) */
  getAny(): StoredClassProblem | null {
    const values = Object.values(readAll());
    return values[0] ?? null;
  },

  /**
   * 読み込んだ問題の教材を差し替える (ADR-0715 の「改訂版の読み込み: 読み込んだ問題の分を差し替える」)。`problemIds` は
   * 配布物の問題で、教材の無い問題は前の教材を消す。ほかの問題の教材は残す。変わらなければ書かない (教材の無い配布物を
   * 読み込んでも、このキーに触れない)。書けなかったら false
   */
  replaceMaterials(problemIds: readonly string[], materials: readonly ClassMaterialRef[]): boolean {
    const index = readMaterialIndex();
    const before = JSON.stringify(index.problems);
    for (const problemId of problemIds) {
      const own = materials
        .filter((material) => material.problemId === problemId)
        .map(({ path, size, sha256 }) => ({ path, size, sha256 }));
      if (own.length > 0) index.problems[problemId] = own;
      else delete index.problems[problemId];
    }
    return JSON.stringify(index.problems) === before || writeMaterialIndex(index);
  },

  /** 問題の教材 (無ければ空)。形や名前が配布物の規則に合わない (書き換えられた) ものがあれば、どれも渡さない */
  materialsOf(problemId: string): StoredClassMaterial[] {
    const stored = readMaterialIndex().problems[problemId];
    if (!Array.isArray(stored)) return [];
    const refs = parseClassMaterialRefs(
      stored.map((material: unknown) => (isRecord(material) ? { ...material, problemId } : material)),
      [problemId]
    );
    return refs ? refs.map(({ path, size, sha256 }) => ({ path, size, sha256 })) : [];
  },

  /** タブを問題に結び付ける (問題を開いたとき)。改名しても、同じ ID のタブはこの問題の教材を受け取る。書けたら true */
  bindTab(tabId: string, problemId: string): boolean {
    const index = readMaterialIndex();
    if (index.tabs[tabId] === problemId) return true;
    index.tabs[tabId] = problemId;
    return writeMaterialIndex(index);
  },

  /** タブを結び付けた問題 (無ければ null) */
  problemIdOfTab(tabId: string): string | null {
    const problemId = readMaterialIndex().tabs[tabId];
    return typeof problemId === 'string' ? problemId : null;
  },

  /**
   * タブの問題の教材 (無ければ空)。結び付けたタブは ID で問題を引くので、改名しても同じ教材になる。結び付けの無いタブ
   * (結び付けを書けなかったもの) だけ、問題文と同じくファイル名で引く
   */
  materialsOfTab(tab: { id: string; filename: string }): StoredClassMaterial[] {
    const problemId = ClassProblemStore.problemOfTab(tab);
    return problemId ? ClassProblemStore.materialsOf(problemId) : [];
  },

  /**
   * タブの問題 ID (無ければ null)。教材と同じ引き方: 結び付けたタブは ID で、結び付けの無いタブだけファイル名で引く。
   * 提出 ZIP の教材の一覧 (#1258) が、教材と同じ問題を名乗るために使う
   */
  problemOfTab(tab: { id: string; filename: string }): string | null {
    return ClassProblemStore.problemIdOfTab(tab.id) ?? ClassProblemStore.get(tab.filename)?.problemId ?? null;
  },

  /** すべて消す (テスト/明示クリア用。通常の解除は設定メニューのリセットに委ねる) */
  clear(): void {
    try {
      localStorage.removeItem(classProblemsKey());
      localStorage.removeItem(classProblemMaterialsKey());
    } catch {
      /* noop */
    }
  },
};
