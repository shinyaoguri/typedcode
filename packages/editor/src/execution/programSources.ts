/**
 * 入口のタブと選んだタブ (#713) から、実行に渡す C のプログラム (`ExecutionTarget.program`) を作る (純粋関数)。
 *
 * 選んだ集合はタブの ID で持つ (`services/ProgramSourcesStore.ts`)。実行の開始時にここで ID から今あるタブを引き、
 * 閉じたタブ・言語が C でなくなったタブ・入口自身を外して (順は保存した順)、名前 (`tabFullFilename`。ヘッダは `.h` の
 * まま) と内容 (`model.getValue()`) を写す。controller が開始時にさらに複製して固定するので、ここで作ったものを
 * 後から変えても、その run には効かない (ADR-0066)。
 *
 * - 入口のタブが C でない・選んだタブが 1 つも残らない: program を作らない (= 従来の単一ファイルの実行。入口を `main.c`
 *   に置く)
 * - 名前の検査 (`checkProgramSources`。入力ファイル #992 のパスとの衝突を含む) に引っかかる: program を作らず理由を返す
 *   (呼び出し側は run を始めずに通知し、記録しない)
 */

import type { ExecutionProgram } from '@typedcode/code-runtime/execution';
import { checkProgramSources, type ProgramSourceIssue } from '@typedcode/code-runtime/program-sources';
import { tabFullFilename } from '../ui/tabs/TabUIController.js';

/** 複数のソースに使う言語 (C だけ。`supportsProgramSources` と同じ) */
const PROGRAM_SOURCE_LANGUAGE = 'c';

/** タブのうち、ここで読む部分 (`TabState` の一部。テストで偽物を渡せるようにする) */
export interface ProgramSourceTab {
  id: string;
  filename: string;
  language: string;
  model: { getValue(): string };
}

/** タブの ID から今あるタブを引く (無ければ null / undefined) */
export type ProgramSourceTabLookup<T> = (tabId: string) => T | null | undefined;

export type ProgramSourcesResolution =
  /** 一緒にコンパイルするタブが無い (従来の単一ファイルの実行) */
  | { kind: 'single' }
  | { kind: 'program'; program: ExecutionProgram }
  /** 名前の検査で断った (run を始めない)。`issues` は 1 つ以上 */
  | { kind: 'rejected'; issues: ProgramSourceIssue[] };

/**
 * 保存した ID のうち、今あって言語が C のタブ (入口自身と重複を除く。保存した順)。ボタンの数
 * (`data-program-sources-count`) と、実行に渡すファイルの両方がこれを使う
 */
export function selectedProgramSourceTabs<T extends Pick<ProgramSourceTab, 'language'>>(
  entryTabId: string,
  savedIds: readonly string[],
  getTab: ProgramSourceTabLookup<T>
): T[] {
  const seen = new Set<string>([entryTabId]);
  const tabs: T[] = [];
  for (const id of savedIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const tab = getTab(id);
    if (tab && tab.language === PROGRAM_SOURCE_LANGUAGE) tabs.push(tab);
  }
  return tabs;
}

/**
 * 入口のタブの実行に渡す program を決める。`inputPaths` は同じ run に渡す入力ファイルのパス (無ければ空)
 */
export function resolveProgramSources<T extends ProgramSourceTab>(
  entry: ProgramSourceTab,
  savedIds: readonly string[],
  getTab: ProgramSourceTabLookup<T>,
  inputPaths: readonly string[] = []
): ProgramSourcesResolution {
  if (entry.language !== PROGRAM_SOURCE_LANGUAGE) return { kind: 'single' };
  const tabs = selectedProgramSourceTabs(entry.id, savedIds, getTab);
  if (tabs.length === 0) return { kind: 'single' };

  const entryPath = tabFullFilename(entry);
  const files = tabs.map((tab) => ({ path: tabFullFilename(tab), code: tab.model.getValue(), tabId: tab.id }));
  const issues = checkProgramSources(
    entryPath,
    files.map(({ path }) => path),
    inputPaths
  );
  if (issues.length > 0) return { kind: 'rejected', issues };
  return { kind: 'program', program: { entryPath, files } };
}
