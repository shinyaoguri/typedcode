/**
 * エクスプローラーのツリーの中身 (#1509)。教材フォルダの索引から、`FileTree` に渡す項目を作る。DOM に触れない。
 *
 * - 並びは VS Code のエクスプローラーと同じ: フォルダが先、その中は名前順 (数字は数の大きさで比べる。`2回` は `10回` より前)
 * - 問題定義の行には、ファイル名でなくタイトル (無ければ `id`) と確認の状態を出し、その下に要素 (本文・解答例など) を並べる。
 *   VS Code の「入れ子のファイル」と同じ形で、行を押すと定義が開き、左の印で畳める
 * - **どのファイルも、必ずどこかに 1 度は出る**: 同じフォルダの問題が使うファイルはその問題の下にだけ出し、それ以外は実際の
 *   場所に出す。別のフォルダの問題が使うファイルは、その問題の下と実際の場所の両方に出る
 */

import type { FileTreeAction, FileTreeNode } from '@typedcode/app-ui/file-tree';
import { t } from '../i18n/index.js';
import type { ProblemCheck } from '../verification/workspaceChecks.js';
import {
  type IndexedProblem,
  type PartReference,
  type ProblemPart,
  type ProblemPartRole,
  problemName,
  type WorkspaceIndex,
} from '../workspace/authorWorkspace.js';
import { parentPath, workspaceBasename } from '../workspace/paths.js';
import { explorerLabel, gapKinds } from './checkLabels.js';
import { roleLabel } from './messages.js';

/** 操作する行 */
export interface ExplorerTarget {
  /** 根からの相対パス (参照を解決できない要素は、参照の綴り) */
  readonly path: string;
  readonly role: ProblemPartRole | 'problem' | 'exam' | 'invalid' | 'file' | 'folder';
  /** 問題の要素の行だけ */
  readonly part?: PartReference;
  /** 参照先のファイルが無い */
  readonly missing: boolean;
}

/** その行の属するフォルダ (フォルダの行ならそのフォルダ、問題の要素なら問題定義のあるフォルダ。根は空文字) */
export function folderOf(target: ExplorerTarget | null): string {
  if (!target) return '';
  return target.role === 'folder' ? target.path : parentPath(target.part?.problem ?? target.path);
}

export interface ExplorerTree {
  readonly nodes: readonly FileTreeNode[];
  /** 行の id → 操作する対象 */
  readonly targets: ReadonlyMap<string, ExplorerTarget>;
}

export interface ExplorerTreeInput {
  readonly index: WorkspaceIndex;
  readonly checks: readonly ProblemCheck[];
  readonly activePath: string | null;
}

const ROLE_ICONS: Record<ExplorerTarget['role'], string> = {
  problem: 'codicon codicon-notebook',
  statement: 'codicon codicon-file-text',
  starter: 'codicon codicon-file-code',
  hint: 'codicon codicon-lightbulb',
  solution: 'codicon codicon-check',
  cases: 'codicon codicon-checklist',
  material: 'codicon codicon-attach',
  exam: 'codicon codicon-mortar-board',
  invalid: 'codicon codicon-warning',
  file: 'codicon codicon-file',
  folder: 'codicon codicon-folder',
};

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function buildExplorerTree({ index, checks, activePath }: ExplorerTreeInput): ExplorerTree {
  const targets = new Map<string, ExplorerTarget>();
  const problems = new Map(index.problems.map((problem) => [problem.path, problem]));
  const exams = new Set(index.exams);
  const checkOf = new Map(checks.map((check) => [check.path, check]));
  const nested = new Set(
    index.problems.flatMap((problem) =>
      problem.status === 'ok'
        ? problem.parts.flatMap(({ path, exists }) =>
            exists && path !== null && !problems.has(path) && parentPath(path) === parentPath(problem.path)
              ? [path]
              : []
          )
        : []
    )
  );

  const row = (id: string, target: ExplorerTarget, node: Omit<FileTreeNode, 'id' | 'icon'>): FileTreeNode => {
    targets.set(id, target);
    const { part, path, role, missing } = target;
    return {
      ...node,
      id,
      icon: { className: missing ? 'codicon codicon-warning' : ROLE_ICONS[role] },
      ...(role === 'folder' ? {} : { selected: path === activePath }),
      draggable: !missing,
      dataset: {
        explorerPath: path,
        role,
        ...(missing ? { missing: 'true' } : {}),
        ...(part ? { owner: part.problem, reference: part.reference } : {}),
        ...node.dataset,
      },
    };
  };

  const partNode = (problem: IndexedProblem, part: ProblemPart, at: number): FileTreeNode => {
    const path = part.path ?? part.reference;
    const missing = !part.exists;
    return row(
      `part:${problem.path}:${at}`,
      {
        path,
        role: part.role,
        missing,
        part: { problem: problem.path, role: part.role, reference: part.reference },
      },
      {
        label: `${roleLabel(part.role)}: ${workspaceBasename(path)}`,
        ...(missing ? { description: t('author.checks.blocked.missingFile') } : {}),
        title: missing ? `${path} — ${t('author.explorer.missing')}` : path,
      }
    );
  };

  const problemNode = (problem: IndexedProblem): FileTreeNode => {
    const { path } = problem;
    const check = checkOf.get(path);
    const dataset: Record<string, string> = check ? { checkState: check.state, gaps: gapKinds(check).join(' ') } : {};
    if (problem.status !== 'ok') {
      return row(
        fileId(path),
        { path, role: 'invalid', missing: false },
        { label: workspaceBasename(path), description: t('author.explorer.invalid'), title: path, dataset }
      );
    }
    const name = problemName(problem);
    const status = check ? explorerLabel(check) : '';
    return row(
      fileId(path),
      { path, role: 'problem', missing: false },
      {
        label: name,
        ...(status === '' ? {} : { description: status }),
        title: `${t('author.explorer.definition')}: ${path}`,
        opens: true,
        children: problem.parts.map((part, at) => partNode(problem, part, at)),
        actions: problemActions(path, name),
        dataset,
      }
    );
  };

  const fileNode = (path: string): FileTreeNode => {
    const problem = problems.get(path);
    if (problem) return problemNode(problem);
    return row(
      fileId(path),
      { path, role: exams.has(path) ? 'exam' : 'file', missing: false },
      { label: workspaceBasename(path), title: path }
    );
  };

  const childrenOf = groupByParent(
    [...index.folders],
    index.files.filter((path) => !nested.has(path))
  );
  const folderContent = (folder: string): FileTreeNode[] => {
    const { folders, files } = childrenOf(folder);
    return [
      ...folders.map((path) =>
        row(
          folderId(path),
          { path, role: 'folder', missing: false },
          { label: workspaceBasename(path), title: path, children: folderContent(path) }
        )
      ),
      ...files.map(fileNode),
    ];
  };
  return { nodes: folderContent(''), targets };
}

export function folderId(path: string): string {
  return `folder:${path}`;
}

export function fileId(path: string): string {
  return `file:${path}`;
}

function groupByParent(
  folders: readonly string[],
  files: readonly string[]
): (folder: string) => { folders: string[]; files: string[] } {
  const group = (paths: readonly string[]): Map<string, string[]> => {
    const groups = new Map<string, string[]>();
    const sorted = [...paths].sort((a, b) => byName.compare(workspaceBasename(a), workspaceBasename(b)));
    for (const path of sorted) groups.set(parentPath(path), [...(groups.get(parentPath(path)) ?? []), path]);
    return groups;
  };
  const [byFolder, byFile] = [group(folders), group(files)];
  return (folder) => ({ folders: byFolder.get(folder) ?? [], files: byFile.get(folder) ?? [] });
}

/** 問題の行のボタン。どの問題のものかを `data-problem-path` に持つ */
function problemActions(path: string, name: string): FileTreeAction[] {
  const action = (id: string, label: string, icon: string): FileTreeAction => ({
    id,
    label: `${label}: ${name}`,
    icon,
    dataset: { problemPath: path },
  });
  return [
    action('add-part', t('author.explorer.addPart'), 'codicon codicon-add'),
    action('assign-part', t('author.explorer.assignPart'), 'codicon codicon-link'),
    action('copy-problem', t('author.explorer.copyProblem'), 'codicon codicon-copy'),
    action('verify', t('author.verify.explorerAction'), 'codicon codicon-beaker'),
  ];
}
