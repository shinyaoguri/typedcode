/**
 * ターミナルのコマンド行 (#1619) に見せる作業フォルダを、今のタブと実行のファイルから作る。
 *
 * - 自由利用: 開いているファイルの全部 (一覧から閉じたファイルも) と、入力ファイル・前の実行が書いたファイル
 * - 授業・課題: 表示中のタブだけと、その問題の教材・最後の実行の生成物。ほかのタブをまとめて使わせないのは、
 *   一緒にコンパイルするファイル (#713 / ADR-0066) を出さないのと同じ理由 (提出の単位が 1 問 1 ファイル)
 */

import { checkProgramSources } from '@typedcode/code-runtime/program-sources';
import { compileAndRunLine, programNameOf } from '@typedcode/code-runtime/run-line';
import type { ShellFolder, ShellSource } from '@typedcode/code-runtime/shell';
import { tabFullFilename } from '../ui/tabs/TabUIController.js';
import type { ClassRunFiles } from './ClassRunFiles.js';
import type { ProgramSourceTab } from './programSources.js';
import type { RunFiles } from './RunFiles.js';

export interface ShellWorkspaceDeps {
  getActiveTab: () => ProgramSourceTab | null;
  getAllTabs: () => readonly ProgramSourceTab[];
  /** ほかのタブのファイルも見せるか (`ModeCapabilities.programSources`) */
  showsAllTabs: boolean;
  runFiles: RunFiles | null;
  classRunFiles: ClassRunFiles | null;
  /** 教材を読めなかった理由を知らせる */
  notifyUnavailable: (issues: Extract<ClassInputs, { kind: 'unavailable' }>['issues']) => void;
}

type ClassInputs = Awaited<ReturnType<ClassRunFiles['inputsFor']>>;

/** 自由利用の作業フォルダは、どのタブを開いていても同じ 1 つ */
const SHARED_FOLDER = 'shared';

export class ShellWorkspace {
  constructor(private readonly deps: ShellWorkspaceDeps) {}

  /** コマンド 1 つが見る作業フォルダ (`tabId` を省くか、そのタブが無くなっていれば、表示中のタブのもの)。教材を読めなければ、理由を知らせて null を返す */
  async open(tabId?: string): Promise<ShellFolder | null> {
    const { runFiles, classRunFiles } = this.deps;
    const active = this.deps.getAllTabs().find(({ id }) => id === tabId) ?? this.deps.getActiveTab();
    if (!active) return null;
    // ソースは、教材を読む await より前の中身で固定する
    const folder = { key: this.keyOf(active), activeTabId: active.id, sources: this.tabs(active).map(toSource) };
    if (runFiles) {
      return {
        ...folder,
        files: [...runFiles.inputs, ...runFiles.written],
        // 入力ファイルは、タブと同じ名前だとソースを隠すので渡さない
        inputFiles: withoutSources(runFiles.inputFilesFor('c') ?? [], folder.sources),
      };
    }
    const inputs = await classRunFiles?.inputsFor(active);
    if (inputs?.kind === 'unavailable') {
      this.deps.notifyUnavailable(inputs.issues);
      return null;
    }
    const inputFiles = inputs?.kind === 'files' ? inputs.files : undefined;
    const written = classRunFiles?.outputOf(active.id)?.files ?? [];
    const rewritten = new Set(written.map(({ path }) => path));
    return {
      ...folder,
      files: [...(inputFiles ?? []).filter(({ path }) => !rewritten.has(path)), ...written],
      inputFiles,
    };
  }

  /** 補完に使う名前。教材の中身は読まない */
  names(): { key: string; names: string[] } {
    const { runFiles, classRunFiles } = this.deps;
    const active = this.deps.getActiveTab();
    if (!active) return { key: SHARED_FOLDER, names: [] };
    const materials = classRunFiles
      ?.problems()
      .find(({ problemId }) => problemId === classRunFiles.problemIdOf(active.id));
    const files = runFiles
      ? [...runFiles.inputs, ...runFiles.written]
      : [...(materials?.materials ?? []), ...(classRunFiles?.outputOf(active.id)?.files ?? [])];
    return {
      key: this.keyOf(active),
      names: [...this.tabs(active).map(tabFullFilename), ...files.map(({ path }) => path)],
    };
  }

  /**
   * 実行ボタンが打つコマンド行 (#1628)。`selected` は一緒にコンパイルするタブ (#713)。コマンド行では同じものを
   * 動かせないとき (C のソースの名前に使えない・同じ名前のタブに隠れる・作るプログラムと同じ名前のファイルがある・
   * 引数に制御文字がある) は null
   */
  runLine(entry: ProgramSourceTab, selected: readonly ProgramSourceTab[], args: readonly string[]): string | null {
    const visible = this.tabs(entry);
    const paths = selected.map(tabFullFilename);
    const entryPath = tabFullFilename(entry);
    if (!selected.every((tab) => visible.includes(tab)) || checkProgramSources(entryPath, paths).length > 0)
      return null;
    const program = programNameOf(entryPath);
    if (this.names().names.some((name) => name === program || name.startsWith(`${program}/`))) return null;
    return compileAndRunLine(entryPath, paths, args);
  }

  /** 入力ファイルか、前の実行が書いたファイルを消す。配られた教材と提出する生成物は消せない */
  remove(path: string): boolean {
    this.deps.runFiles?.remove(path);
    return this.deps.runFiles !== null;
  }

  private keyOf(active: ProgramSourceTab): string {
    return this.deps.showsAllTabs ? SHARED_FOLDER : active.id;
  }

  /** 見せるタブ。同じ名前のファイルがあれば、表示中のタブか、先に並んでいる方だけを見せる */
  private tabs(active: ProgramSourceTab): ProgramSourceTab[] {
    if (!this.deps.showsAllTabs) return [active];
    const byName = new Map<string, ProgramSourceTab>([[tabFullFilename(active), active]]);
    for (const tab of this.deps.getAllTabs()) {
      const name = tabFullFilename(tab);
      if (!byName.has(name)) byName.set(name, tab);
    }
    return [...byName.values()];
  }
}

function toSource(tab: ProgramSourceTab): ShellSource {
  const chainRoot = tab.typingProof.getInitialEventChainHash();
  return {
    path: tabFullFilename(tab),
    filename: tab.filename,
    tabId: tab.id,
    code: tab.model.getValue(),
    ...(chainRoot === null ? {} : { chainRoot }),
  };
}

function withoutSources<T extends { path: string }>(files: readonly T[], sources: readonly ShellSource[]): T[] {
  const names = new Set(sources.map(({ path }) => path));
  return files.filter(({ path }) => !names.has(path));
}
