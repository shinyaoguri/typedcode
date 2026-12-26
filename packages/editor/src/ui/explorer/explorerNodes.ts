/**
 * エクスプローラーに並べる項目を組み立てる純関数 (#1394)。
 *
 * ファイルと「開いているか」を分けて受け取る。いまは開いているソースだけを渡すが、閉じたファイルも並べる (#1311) ときに
 * 形を変えずに済む。
 */

import type { FileTreeNode } from '@typedcode/app-ui/file-tree';
import { languageIcon } from '../tabs/languageIcon.js';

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

const SOURCE_PREFIX = 'source:';

/** 項目の id からタブの id を取り出す (ソースの項目でなければ null) */
export function sourceTabIdOf(nodeId: string): string | null {
  return nodeId.startsWith(SOURCE_PREFIX) ? nodeId.slice(SOURCE_PREFIX.length) : null;
}

export function explorerNodes(sources: readonly SourceEntry[], basePath: string): FileTreeNode[] {
  return sources.map(({ tabId, filename, language, open, active }) => ({
    id: `${SOURCE_PREFIX}${tabId}`,
    label: filename,
    title: filename,
    icon: languageIcon(language, basePath),
    selected: active,
    dataset: { explorerItem: 'source', tabId, filename, open: String(open) },
  }));
}
