/**
 * ClassRunFiles - 授業・課題の教材を C / C++ の実行に渡し、生成物をタブごとに持つ (ADR-0715 / #1257)
 *
 * 配布物の作業スペース (`/w/class/…`) でだけ作る。自由利用の `RunFiles` (#705) と違い、学生は入力ファイルを足せない
 * (採点側が持っていないファイルで動いた結果になるため)。
 *
 * - **教材はタブの問題で決まる**: タブの ID から問題 (`ClassProblemStore.problemIdOfTab`。結び付けの無い前からのタブは
 *   ファイル名) を引き、その問題の教材を渡す。タブの名前によらないので、改名しても同じ教材を受け取る
 * - **実行のたびに IndexedDB から読み、SHA-256 を確かめる**: 前の実行の中身を持ち回らないので、プログラムが `input.txt`
 *   を書き換えても、次の実行は配布時の中身を読む (自由利用と違い、前の実行が書いたファイルは渡さない。#1306)。読めない・合わない教材が 1 つでもあれば渡さず (`unavailable`)、
 *   呼び出し側は実行しない (教材なしで走らせて、プログラムの失敗に見せない)
 * - **教材の無い問題と C / C++ 以外の言語は `none`**: 入力も `output/` も渡さない (今までどおりの実行)
 * - **生成物はタブごとに、最後に終わった実行のものだけをメモリに持つ**: 次の実行の開始・再読み込み・ファイルの削除・
 *   その問題の教材の差し替えで消える。IndexedDB にも proof にも入れない。export は残っている生成物を、その実行を始めた
 *   ときのソースと一緒に提出 ZIP の `outputs/` と一覧に入れる (`exportedRunOf`。#1258)
 *
 * エクスプローラー (`ui/explorer/`) には、今あるファイル (タブを閉じたものも) の問題ごとの教材と、タブごとの生成物を見せる (#1395)。
 * 教材と生成物の追加・読み込みはハッシュチェーンに記録しない。
 */

import { type ExecutionOutput, supportsInputFiles } from '@typedcode/code-runtime/execution';
import type { ExecutionFile } from '@typedcode/code-runtime/files';
import { sha256HexOfBytes } from '@typedcode/shared';
import { materialsSignature } from '../services/classMaterials.js';
import type { StoredClassMaterial } from '../services/ClassProblemStore.js';
import type { RunOutput } from './RunFiles.js';

/** ClassRunFiles が見るタブの面 */
export interface ClassRunTab {
  id: string;
  filename: string;
  language: string;
}

/** 今あるファイルの問題 1 つと、その教材 (エクスプローラーのフォルダ 1 つ分) */
export interface ClassProblemFiles {
  problemId: string;
  materials: readonly StoredClassMaterial[];
}

export interface ClassRunFilesDeps {
  /** タブの問題の教材 (無ければ空) */
  materialsOfTab: (tab: ClassRunTab) => readonly StoredClassMaterial[];
  /** タブの問題の ID (問題に結び付かないタブは null)。`materialsOfTab` と同じ引き方 */
  problemOfTab: (tab: ClassRunTab) => string | null;
  /** SHA-256 で教材の中身を読む。無ければ null、読めなければ reject */
  readMaterial: (sha256: string) => Promise<Uint8Array | null>;
  getTab: (tabId: string) => ClassRunTab | null;
  /** 今あるファイルのタブ (並び順。閉じたファイルも入る = ADR-1311) */
  getTabs: () => readonly ClassRunTab[];
}

/** 教材を渡せなかった理由。`unreadable` は IndexedDB に無い・読めない、`sha256-mismatch` は中身が配布時と違う */
export type ClassMaterialUnavailableReason = 'unreadable' | 'sha256-mismatch';

export interface ClassMaterialUnavailable {
  path: string;
  reason: ClassMaterialUnavailableReason;
}

/** あるタブの実行に渡すもの */
export type ClassRunInputs =
  /** 渡さない (教材の無い問題・C / C++ 以外の言語)。今までどおりの実行 */
  | { kind: 'none' }
  /** 教材の写し。0 件にはならない */
  | { kind: 'files'; files: ExecutionFile[] }
  /** 教材を渡せないので実行しない */
  | { kind: 'unavailable'; issues: ClassMaterialUnavailable[] };

/** 教材 1 つを読んだ結果 */
export type ClassMaterialRead = { bytes: Uint8Array } | ClassMaterialUnavailable;

interface KeptOutput {
  output: RunOutput;
  /** その実行に渡した教材の組 (`materialsSignature`)。問題の教材が変われば捨てる */
  signature: string;
  /** その実行を始めたときのソース。提出 ZIP の一覧が「提出したソースとは別の版の生成物」を示すのに使う (#1258) */
  source: string;
}

/** 走っている実行の控え (開始時に取り、生成物に付ける) */
interface RunStart {
  signature: string;
  source: string;
}

/** 提出 ZIP に入れる、あるタブの最後の実行の生成物 (#1258) */
export interface ClassRunExport {
  /** 生成物 (`path` は作業フォルダからの相対パス。#1306) */
  files: readonly ExecutionFile[];
  /** その実行を始めたときのソース */
  source: string;
}

export class ClassRunFiles {
  /** エクスプローラーに出す入力は、配られた教材 (読み取り専用) */
  readonly inputKind = 'materials' as const;
  private readonly outputs = new Map<string, KeptOutput>();
  /** 走っている実行に渡した教材の組とソース (開始時に控え、生成物に付ける) */
  private readonly runStarts = new Map<string, RunStart>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly deps: ClassRunFilesDeps) {}

  /** 今あるファイルの問題と、その教材 (最初のタブの順。教材の無い問題も入る) */
  problems(): ClassProblemFiles[] {
    const problems = new Map<string, ClassProblemFiles>();
    for (const tab of this.deps.getTabs()) {
      const problemId = this.deps.problemOfTab(tab);
      if (problemId === null || problems.has(problemId)) continue;
      problems.set(problemId, { problemId, materials: this.deps.materialsOfTab(tab) });
    }
    return [...problems.values()];
  }

  /** タブの問題 (問題に結び付かないタブと、削除したファイルは null) */
  problemIdOf(tabId: string): string | null {
    const tab = this.deps.getTab(tabId);
    return tab ? this.deps.problemOfTab(tab) : null;
  }

  /** そのタブの、最後に終わった実行の生成物 (無ければ null) */
  outputOf(tabId: string): RunOutput | null {
    return this.outputs.get(tabId)?.output ?? null;
  }

  /** 教材・生成物・ファイルの一覧が変わるたびに呼ぶ。戻り値で外す */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** このタブの実行に渡すもの。教材は毎回 IndexedDB から読み、SHA-256 を確かめた写しを返す */
  async inputsFor(tab: ClassRunTab): Promise<ClassRunInputs> {
    if (!supportsInputFiles(tab.language)) return { kind: 'none' };
    const materials = this.deps.materialsOfTab(tab);
    if (materials.length === 0) return { kind: 'none' };
    const read = await Promise.all(materials.map((material) => this.read(material)));
    const issues = read.filter((result): result is ClassMaterialUnavailable => 'reason' in result);
    if (issues.length > 0) return { kind: 'unavailable', issues };
    return {
      kind: 'files',
      files: read.map((result, i) => ({ path: materials[i]!.path, bytes: (result as { bytes: Uint8Array }).bytes })),
    };
  }

  /** 問題の教材を 1 つ読む (ダウンロード用)。SHA-256 を確かめる */
  async readMaterial(problemId: string, path: string): Promise<ClassMaterialRead> {
    const problem = this.problems().find((candidate) => candidate.problemId === problemId);
    const material = problem?.materials.find((candidate) => candidate.path === path);
    return material ? this.read(material) : { path, reason: 'unreadable' };
  }

  /**
   * run が始まった。そのタブの前の生成物を捨てる。`source` はその run に渡したコード (実行の開始と同じ時点のエディタの
   * 中身)。生成物がどの版のソースから出たかを、提出 ZIP の一覧に残すために控える (#1258)
   */
  beginRun(tabId: string | undefined, source: string): void {
    if (!tabId) return;
    this.outputs.delete(tabId);
    const tab = this.deps.getTab(tabId);
    if (tab) this.runStarts.set(tabId, { signature: materialsSignature(this.deps.materialsOfTab(tab)), source });
    this.notify();
  }

  /** run の生成物を受け取る (教材を渡した run だけ。停止した run・古い run の分は controller が渡さない) */
  receiveOutput(output: ExecutionOutput, owner: { tabId: string | undefined; tabName: string | null }): void {
    const { tabId } = owner;
    if (!tabId || !this.deps.getTab(tabId)) return;
    const start = this.runStarts.get(tabId);
    if (start === undefined) return;
    this.outputs.set(tabId, {
      output: { ...output, ownerTabId: tabId, ownerTabName: owner.tabName },
      signature: start.signature,
      source: start.source,
    });
    this.notify();
  }

  /**
   * 提出 ZIP に入れる、そのタブの最後に終わった実行の生成物と、その実行のソース (#1258)。実行していない・消えた
   * (次の実行の開始・再読み込み・教材の差し替え) なら null。生成物が 0 個の実行も、ファイルの無い控えとして返す
   */
  exportedRunOf(tabId: string): ClassRunExport | null {
    const kept = this.outputs.get(tabId);
    return kept ? { files: kept.output.files, source: kept.source } : null;
  }

  /**
   * タブの切替・閉じる・削除・改訂版の読み込みの後に呼ぶ。削除したファイルと、教材が変わった問題のタブの生成物を捨て、一覧を
   * 出し直させる
   */
  refresh(): void {
    for (const [tabId, kept] of this.outputs) {
      const tab = this.deps.getTab(tabId);
      if (!tab || materialsSignature(this.deps.materialsOfTab(tab)) !== kept.signature) this.outputs.delete(tabId);
    }
    for (const tabId of this.runStarts.keys()) {
      if (!this.deps.getTab(tabId)) this.runStarts.delete(tabId);
    }
    this.notify();
  }

  private async read({ path, sha256 }: StoredClassMaterial): Promise<ClassMaterialRead> {
    let bytes: Uint8Array | null;
    try {
      bytes = await this.deps.readMaterial(sha256);
    } catch (error) {
      console.warn('[TypedCode] Failed to read a class material:', error);
      return { path, reason: 'unreadable' };
    }
    if (!bytes) return { path, reason: 'unreadable' };
    if ((await sha256HexOfBytes(bytes)) !== sha256) return { path, reason: 'sha256-mismatch' };
    return { bytes };
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

/**
 * 実行の前に、そのタブの実行に渡す教材を決める (`app/codeExecution.ts` の runTab が通る)。渡せない教材があれば理由を知らせて null を
 * 返し、呼び出し側は実行しない (run を始めないので、start / result も記録しない)。教材の無い問題は `inputFiles` が
 * undefined (今までどおり入力も `output/` も渡さない)
 */
export async function prepareClassRun(
  files: ClassRunFiles,
  tab: ClassRunTab,
  notifyUnavailable: (issues: readonly ClassMaterialUnavailable[]) => void
): Promise<{ inputFiles: ExecutionFile[] | undefined } | null> {
  const inputs = await files.inputsFor(tab);
  if (inputs.kind === 'unavailable') {
    notifyUnavailable(inputs.issues);
    return null;
  }
  return { inputFiles: inputs.kind === 'files' ? inputs.files : undefined };
}
