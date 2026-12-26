/**
 * 入口のタブと選んだタブ (#713) から、実行に渡す C のプログラム (`ExecutionTarget.program`) を作る (純粋関数)。
 *
 * 選んだ集合はタブの ID で持つ (`services/ProgramSourcesStore.ts`)。実行の開始時にここで ID から今あるタブを引き、
 * 削除したファイル・言語が C でなくなったタブ・入口自身を外して (順は保存した順)、名前 (`tabFullFilename`。ヘッダは `.h` の
 * まま) と内容 (`model.getValue()`) と、そのタブの proof のチェーンの根 (`getInitialEventChainHash()`。start の
 * `sources` に名前と組にして記録し、export の ZIP で重名に `_1` が付いても、どの proof と対のファイルかを決める) を
 * 写す。controller が開始時にさらに複製して固定するので、ここで作ったものを後から変えても、その run には効かない
 * (ADR-0066)。
 *
 * - 入口のタブが C でない・C のヘッダ (`.h`)・選んだタブが 1 つも残らない: program を作らない (= 従来の単一ファイルの
 *   実行。入口を `main.c` に置く)。ヘッダの入口に保存した選択は無視するだけで消さない (`.c` に名前を戻せばまた効く)
 * - 名前の検査 (`checkProgramSources`。入力ファイル #992 のパスとの衝突を含む) に引っかかる: program を作らず理由を返す
 *   (呼び出し側は run を始めずに通知し、記録しない)
 */

import type { ExecutionProgram } from '@typedcode/code-runtime/execution';
import { checkProgramSources, type ProgramSourceIssue } from '@typedcode/code-runtime/program-sources';
import { isCHeaderFilename } from '@typedcode/shared';
import { tabFullFilename } from '../ui/tabs/TabUIController.js';

/** 複数のソースに使う言語 (C だけ。`supportsProgramSources` と同じ) */
const PROGRAM_SOURCE_LANGUAGE = 'c';

/** タブのうち、ここで読む部分 (`TabState` の一部。テストで偽物を渡せるようにする) */
export interface ProgramSourceTab {
  id: string;
  filename: string;
  language: string;
  model: { getValue(): string };
  /** そのタブの proof。チェーンの根 (= export した proof の `typingProofData.initialEventChainHash`) を読む */
  typingProof: { getInitialEventChainHash(): string | null };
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
 * タブが複数のソースの入口になれるか: 言語が C で、名前が C のヘッダ (`.h`) でない。ボタンの数
 * (`data-program-sources-count`) と押せるかも、実行と食い違わないようにこれで決める
 */
export function isProgramSourceEntry(tab: Pick<ProgramSourceTab, 'filename' | 'language'>): boolean {
  return tab.language === PROGRAM_SOURCE_LANGUAGE && !isCHeaderFilename(tab.filename, tab.language);
}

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
  if (!isProgramSourceEntry(entry)) return { kind: 'single' };
  const tabs = selectedProgramSourceTabs(entry.id, savedIds, getTab);
  if (tabs.length === 0) return { kind: 'single' };

  const entryPath = tabFullFilename(entry);
  const files = tabs.map((tab) => ({
    path: tabFullFilename(tab),
    code: tab.model.getValue(),
    tabId: tab.id,
    ...chainRootOf(tab),
  }));
  const issues = checkProgramSources(
    entryPath,
    files.map(({ path }) => path),
    inputPaths
  );
  if (issues.length > 0) return { kind: 'rejected', issues };
  const entryRoot = entry.typingProof.getInitialEventChainHash();
  return {
    kind: 'program',
    program: { entryPath, ...(entryRoot === null ? {} : { entryChainRoot: entryRoot }), files },
  };
}

/** タブの proof のチェーンの根 (得られなければキーを置かない) */
function chainRootOf(tab: Pick<ProgramSourceTab, 'typingProof'>): { chainRoot?: string } {
  const chainRoot = tab.typingProof.getInitialEventChainHash();
  return chainRoot === null ? {} : { chainRoot };
}
