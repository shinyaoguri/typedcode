/**
 * サイドバーの木から、提出物 1 件ずつの proof をまとめる (#1443)。提出物の一覧の 1 行になる単位で、純関数。
 *
 * - ZIP (フォルダの中の ZIP も): ZIP 1 つで 1 件
 * - 開いたフォルダ: 学生ごとのフォルダで 1 件。proof が直接入っているフォルダのうち、いちばん上のもの (`組/学籍番号/` のように深くても、
 *   学生のフォルダの中にさらにフォルダがあっても同じ)。開いたフォルダに直接ある proof は、開いたフォルダで 1 件
 * - 単体で読んだ proof: ファイル 1 つで 1 件
 *
 * proof の無いフォルダ・同梱ソース・README・画像は数えない。照合の単位 (`folderSubmission.ts` は開いたフォルダ全体で 1 つ) は変えない。
 */

import type { SidebarFile, SidebarFolder } from '../ui/Sidebar.js';

export interface SubmissionGroup {
  /** 同じ提出物なら、読み直しても変わらない */
  key: string;
  /** 一覧に出す名前。開いたフォルダの中のものは、開いたフォルダからのパス */
  name: string;
  /** 中の proof のファイルの ID (足した順) */
  proofIds: string[];
}

type ProofRow = Pick<SidebarFile, 'id' | 'filename' | 'folderId'>;
type FolderRow = Pick<SidebarFolder, 'id' | 'name' | 'parentId' | 'path' | 'sourceType' | 'zipPath'>;

export function groupSubmissions(
  proofs: readonly ProofRow[],
  folders: ReadonlyMap<string, FolderRow>
): SubmissionGroup[] {
  const holdsProof = new Set(proofs.map(({ folderId }) => folderId));
  const groups = new Map<string, { group: SubmissionGroup; owner: FolderRow | null }>();
  for (const proof of proofs) {
    const owner = ownerOf(proof, folders, holdsProof);
    const key = owner ? `folder:${owner.id}` : `file:${proof.id}`;
    const known = groups.get(key);
    if (known) known.group.proofIds.push(proof.id);
    else {
      const name = owner ? owner.path || owner.name : proof.filename;
      groups.set(key, { group: { key, name, proofIds: [proof.id] }, owner });
    }
  }

  // 同じ名前のフォルダと ZIP が並ぶときは、ZIP のファイル名で見分ける (サイドバーと同じ。#836)
  const used = new Map<string, number>();
  for (const { group } of groups.values()) used.set(group.name, (used.get(group.name) ?? 0) + 1);
  return [...groups.values()].map(({ group, owner }) =>
    owner?.zipPath && used.get(group.name)! > 1 ? { ...group, name: owner.zipPath } : group
  );
}

/** 提出物を表すフォルダか ZIP の行。どのフォルダにも入っていなければ null */
function ownerOf(
  proof: ProofRow,
  folders: ReadonlyMap<string, FolderRow>,
  holdsProof: ReadonlySet<string | undefined>
): FolderRow | null {
  let owner: FolderRow | null = null;
  let id = proof.folderId;
  // 親をたどる回数は、フォルダの数を超えない
  for (let depth = 0; id && depth <= folders.size; depth++) {
    const folder = folders.get(id);
    if (!folder) break;
    if (folder.zipPath) return folder;
    if (!folder.parentId) {
      // 開いたフォルダのルートは、直接入っている proof だけのもの。フォルダの外から入れた ZIP は全体で 1 件
      return folder.sourceType === 'fsaccess' && owner ? owner : folder;
    }
    if (holdsProof.has(folder.id)) owner = folder;
    id = folder.parentId;
  }
  return owner;
}
