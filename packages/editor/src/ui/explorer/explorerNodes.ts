/**
 * エクスプローラーに並べる項目を組み立てる純関数 (#1394 / #1395)。
 *
 * ソースは、タブを閉じたファイル (#1311。`open: false`) も並べる。実行で使うファイルの並べ方は、作業の種類で決まる:
 *
 * - 自由利用: ソース、「入力ファイル」のフォルダ (いつも出す)、実行が書いて残っているファイル (#1306)
 * - 授業・課題: 教材のある配布物では、問題ごとのフォルダにソース・教材・生成物を入れる。問題に結び付かないソースと、教材が
 *   どの問題にも無い配布物では、ソースだけをそのまま並べる
 * - 試験: ソースだけ (ファイルの持ち主が無い)
 *
 * 生成物は、プログラムが書いたパスのとおりのフォルダにする (直下のファイルは、フォルダに入れない)。
 */

import type { FileTreeAction, FileTreeNode } from '@typedcode/app-ui/file-tree';
import type { ExecutionFile } from '@typedcode/code-runtime/files';
import type { ClassProblemFiles } from '../../execution/ClassRunFiles.js';
import type { RunOutput, WrittenFile } from '../../execution/RunFiles.js';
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
  | { kind: 'editable'; inputs: readonly ExecutionFile[]; written: readonly WrittenFile[] }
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
  ): FileTreeNode => node(key, { kind: 'folder' }, { icon: { className: 'codicon codicon-folder' }, ...rest });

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
                  icon: 'codicon codicon-trash',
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

  /**
   * 生成物を、パスのとおりのフォルダにする (取り出せたファイルが無ければ空)。`group` は、同じパスが並びうるときに分ける
   * 印 (授業・課題ではタブの ID。1 つのタブの分だけなので、いちばん上に、どのタブの実行かを添える)。`removable` なら
   * 「外す」も置く。書かれた順ではなく、浅いものから名前の順に並べる (上書きのたびに行が動かないように)
   */
  const outputNodes = (written: readonly WrittenFile[], group: string, removable: boolean): FileTreeNode[] => {
    const ownerTabName = written[0]?.ownerTabName ?? null;
    const topOwner = group !== '' && ownerTabName !== null ? visibleFileName(ownerTabName) : null;
    const root: FileTreeNode[] = [];
    const folders = new Map<string, FileTreeNode[]>([['', root]]);
    const childrenOf = (directory: string): FileTreeNode[] => {
      const known = folders.get(directory);
      if (known) return known;
      const children: FileTreeNode[] = [];
      folders.set(directory, children);
      const { parent, name } = splitPath(directory);
      childrenOf(parent).push(
        folder(['output', group, directory], {
          label: visibleFileName(name),
          title: visibleFileName(directory),
          ...(parent === '' && topOwner !== null ? { description: topOwner } : {}),
          dataset: { explorerItem: 'folder', folder: 'output', path: directory, ownerTabId: group },
          children,
        })
      );
      return children;
    };
    for (const { path, bytes, ownerTabId = '', ownerTabName: writer } of [...written].sort(byDepthAndPath)) {
      const { parent, name } = splitPath(path);
      const owner = writer === null ? '' : t('runFiles.outputsOwner', { name: visibleFileName(writer) });
      childrenOf(parent).push(
        node(
          [group, path],
          { kind: 'output', path, bytes },
          {
            ...fileLabel(name, path, bytes.length),
            ...(parent === '' && topOwner !== null
              ? { description: `${formatBytes(bytes.length)} ・ ${topOwner}` }
              : {}),
            title: [visibleFileName(path), owner].filter(Boolean).join('\n'),
            icon: { className: 'codicon codicon-export' },
            dataset: { explorerItem: 'output', path, size: String(bytes.length), ownerTabId },
            actions: [action('download', path), ...(removable ? [action('remove', path)] : [])],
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
          icon: { className: 'codicon codicon-go-to-file' },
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
      ...outputNodes(files.written, '', true),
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
                icon: { className: 'codicon codicon-lock' },
                dataset: { explorerItem: 'material', path, size: String(size), problemId },
                actions: [action('download', path)],
              }
            )
          ),
          ...own.flatMap(({ tabId }) => {
            const output = outputOf(tabId);
            if (!output) return [];
            const { files: outputs, ownerTabId, ownerTabName } = output;
            return outputNodes(
              outputs.map((file) => ({ ...file, ownerTabId, ownerTabName })),
              tabId,
              false
            );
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

function byDepthAndPath({ path: a }: { path: string }, { path: b }: { path: string }): number {
  return a.split('/').length - b.split('/').length || (a < b ? -1 : 1);
}

const fileLabel = (name: string, path: string, size: number) => ({
  label: visibleFileName(name),
  title: visibleFileName(path),
  description: formatBytes(size),
});

function action(id: 'add' | 'remove' | 'download', path = ''): FileTreeAction {
  const icon = { add: 'codicon codicon-add', remove: 'codicon codicon-close', download: 'codicon codicon-download' }[
    id
  ];
  return { id, icon, label: t(`runFiles.${id}`, { name: visibleFileName(path) }) };
}
