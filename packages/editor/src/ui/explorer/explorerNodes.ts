/**
 * エクスプローラーに並べる項目を組み立てる純関数 (#1394 / #1395)。
 *
 * ソースは、タブを閉じたファイル (#1311。`open: false`) も並べる。実行で使うファイルの並べ方は、作業の種類で決まる:
 *
 * - 自由利用: ソース、「入力ファイル」のフォルダ (いつも出す)、最後の実行の生成物
 * - 授業・課題: 教材のある配布物では、問題ごとのフォルダにソース・教材・生成物を入れる。問題に結び付かないソースと、教材が
 *   どの問題にも無い配布物では、ソースだけをそのまま並べる
 * - 試験: ソースだけ (ファイルの持ち主が無い)
 *
 * 生成物は、プログラムが書いたパス (`output/…`) のとおりのフォルダにする。
 */

import type { FileTreeAction, FileTreeNode } from '@typedcode/app-ui/file-tree';
import type { ClassProblemFiles } from '../../execution/ClassRunFiles.js';
import type { RunOutput } from '../../execution/RunFiles.js';
import { t } from '../../i18n/index.js';
import { languageIcon } from '../tabs/languageIcon.js';
import { formatBytes, visibleFileName } from './fileDisplay.js';

/** ソースのファイル 1 つ */
export interface SourceEntry {
  tabId: string;
  /** 拡張子込みの名前 (`tabFullFilename`) */
  filename: string;
  language: string;
  /** タブの列にあるか */
  open: boolean;
  /** いまエディタに出ているか */
  active: boolean;
}

/** 実行で使うファイル */
export type ExplorerFiles =
  | { kind: 'editable'; inputs: readonly { path: string; bytes: Uint8Array }[]; output: RunOutput | null }
  | {
      kind: 'materials';
      problems: readonly ClassProblemFiles[];
      problemIdOf: (tabId: string) => string | null;
      outputOf: (tabId: string) => RunOutput | null;
    };

/** 項目が指すもの */
export type ExplorerItem =
  | { kind: 'source'; tabId: string; filename: string }
  | { kind: 'input'; path: string }
  | { kind: 'material'; problemId: string; path: string }
  | { kind: 'output'; path: string; bytes: Uint8Array }
  | { kind: 'folder' };

export interface ExplorerTree {
  nodes: FileTreeNode[];
  /** 項目の id から、指すものを引く */
  items: ReadonlyMap<string, ExplorerItem>;
}

export function explorerTree(
  sources: readonly SourceEntry[],
  files: ExplorerFiles | null,
  { basePath, canDeleteSources }: { basePath: string; canDeleteSources: boolean }
): ExplorerTree {
  const items = new Map<string, ExplorerItem>();
  /** 項目を控えて node にする。`key` は一覧の中で一意になる並び */
  const node = (key: readonly string[], item: ExplorerItem, rest: Omit<FileTreeNode, 'id'>): FileTreeNode => {
    const id = JSON.stringify([item.kind, ...key]);
    items.set(id, item);
    return { id, ...rest };
  };
  const folder = (
    key: readonly string[],
    rest: Omit<FileTreeNode, 'id' | 'icon'> & { children: FileTreeNode[] }
  ): FileTreeNode => node(key, { kind: 'folder' }, { icon: { className: 'fas fa-folder' }, ...rest });

  const sourceNode = ({ tabId, filename, language, open, active }: SourceEntry, problemId?: string): FileTreeNode =>
    node(
      [tabId],
      { kind: 'source', tabId, filename },
      {
        label: filename,
        title: filename,
        ...(open ? {} : { description: t('explorer.closed') }),
        icon: languageIcon(language, basePath),
        ...(canDeleteSources
          ? {
              actions: [
                {
                  id: 'delete',
                  icon: 'fas fa-trash',
                  label: t('explorer.delete', { name: visibleFileName(filename) }),
                },
              ],
            }
          : {}),
        selected: active,
        dataset: {
          explorerItem: 'source',
          tabId,
          filename,
          open: String(open),
          ...(problemId === undefined ? {} : { problemId }),
        },
      }
    );

  /** 生成物を、パスのとおりのフォルダにする (取り出せたファイルが無ければ空) */
  const outputNodes = ({ files: outputs, ownerTabId = '', ownerTabName }: RunOutput): FileTreeNode[] => {
    const root: FileTreeNode[] = [];
    const folders = new Map<string, FileTreeNode[]>([['', root]]);
    const childrenOf = (directory: string): FileTreeNode[] => {
      const known = folders.get(directory);
      if (known) return known;
      const children: FileTreeNode[] = [];
      folders.set(directory, children);
      const { parent, name } = splitPath(directory);
      // どのタブの実行で作られたかは、いちばん上のフォルダに添える
      const owner = parent === '' && ownerTabName !== null ? visibleFileName(ownerTabName) : undefined;
      childrenOf(parent).push(
        folder(['output', ownerTabId, directory], {
          label: visibleFileName(name),
          ...(owner === undefined ? {} : { description: owner, title: t('runFiles.outputsOwner', { name: owner }) }),
          dataset: { explorerItem: 'folder', folder: 'output', path: directory, ownerTabId },
          children,
        })
      );
      return children;
    };
    for (const { path, bytes } of outputs) {
      const { parent, name } = splitPath(path);
      childrenOf(parent).push(
        node(
          [ownerTabId, path],
          { kind: 'output', path, bytes },
          {
            ...fileLabel(name, path, bytes.length),
            icon: { className: 'fas fa-file-export' },
            dataset: { explorerItem: 'output', path, size: String(bytes.length), ownerTabId },
            actions: [action('download', path)],
          }
        )
      );
    }
    return root;
  };

  if (files?.kind === 'editable') {
    const inputs = files.inputs.map(({ path, bytes }) =>
      node(
        [path],
        { kind: 'input', path },
        {
          ...fileLabel(path, path, bytes.length),
          icon: { className: 'fas fa-file-import' },
          dataset: { explorerItem: 'input', path, size: String(bytes.length) },
          actions: [action('remove', path)],
        }
      )
    );
    const nodes = [
      ...sources.map((source) => sourceNode(source)),
      folder(['inputs'], {
        label: t('runFiles.inputsHeading'),
        dataset: { explorerItem: 'folder', folder: 'inputs' },
        actions: [action('add')],
        children: inputs,
      }),
      ...(files.output ? outputNodes(files.output) : []),
    ];
    return { nodes, items };
  }

  if (files?.kind === 'materials' && files.problems.some(({ materials }) => materials.length > 0)) {
    const { problems, problemIdOf, outputOf } = files;
    const groups = problems.map(({ problemId, materials }) => {
      const own = sources.filter(({ tabId }) => problemIdOf(tabId) === problemId);
      return folder(['problem', problemId], {
        label: visibleFileName(problemId),
        dataset: { explorerItem: 'folder', folder: 'problem', problemId },
        children: [
          ...own.map((source) => sourceNode(source, problemId)),
          ...materials.map(({ path, size }) =>
            node(
              [problemId, path],
              { kind: 'material', problemId, path },
              {
                ...fileLabel(path, path, size),
                title: t('runFiles.materials.readOnly', { name: visibleFileName(path) }),
                icon: { className: 'fas fa-lock' },
                dataset: { explorerItem: 'material', path, size: String(size), problemId },
                actions: [action('download', path)],
              }
            )
          ),
          ...own.flatMap(({ tabId }) => {
            const output = outputOf(tabId);
            return output ? outputNodes(output) : [];
          }),
        ],
      });
    });
    const known = new Set(problems.map(({ problemId }) => problemId));
    const others = sources.filter(({ tabId }) => !known.has(problemIdOf(tabId) ?? ''));
    return { nodes: [...groups, ...others.map((source) => sourceNode(source))], items };
  }

  return { nodes: sources.map((source) => sourceNode(source)), items };
}

/** `a/b/c` を `a/b` と `c` に分ける (`/` が無ければ親は空) */
function splitPath(path: string): { parent: string; name: string } {
  const at = path.lastIndexOf('/');
  return { parent: path.slice(0, Math.max(at, 0)), name: path.slice(at + 1) };
}

const fileLabel = (name: string, path: string, size: number) => ({
  label: visibleFileName(name),
  title: visibleFileName(path),
  description: formatBytes(size),
});

function action(id: 'add' | 'remove' | 'download', path = ''): FileTreeAction {
  const icon = { add: 'fas fa-plus', remove: 'fas fa-times', download: 'fas fa-download' }[id];
  return { id, icon, label: t(`runFiles.${id}`, { name: visibleFileName(path) }) };
}
