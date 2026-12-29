/**
 * 試験定義の `seb` (Safe Exam Browser の設定ファイルへの参照。ADR-1605) の、今の状態。DOM に触れない。試験の設定の画面と
 * 配布のビューが同じ結果を読む。中身は索引 (`WorkspaceIndex.sebFiles`) が読んだものを使い、フォルダを読み直さない。
 *
 * 書き出せない理由はここで決めない。押したときの判定は `buildExamBundleProblems` が行う
 */

import type { SebFileError } from '../seb/sebFile.js';
import { type SebWarning, sebStartHost, sebWarnings } from '../seb/sebWarnings.js';
import type { WorkspaceIndex } from './authorWorkspace.js';
import type { ExamDefinition } from './definitions.js';
import { resolveWorkspaceReference } from './paths.js';

export type ExamSeb =
  /** 指定していない (授業の指定も、使わないので同じ) */
  | { readonly state: 'none' }
  /** 参照の先にファイルが無い (参照が解決できない場合を含む)。`reference` は書かれたまま */
  | { readonly state: 'missing'; readonly reference: string }
  | { readonly state: 'unreadable'; readonly path: string }
  | { readonly state: 'invalid'; readonly path: string; readonly error: SebFileError }
  | {
      readonly state: 'ok';
      readonly path: string;
      readonly configKey: string;
      readonly startHost: string | null;
      readonly warnings: readonly SebWarning[];
    };

export function examSeb(
  examPath: string,
  { kind, seb: reference, languages }: Pick<ExamDefinition, 'kind' | 'seb' | 'languages'>,
  index: WorkspaceIndex,
  editorOrigin: string
): ExamSeb {
  if (kind !== 'exam' || reference === undefined) return { state: 'none' };
  const resolved = resolveWorkspaceReference(examPath, reference);
  const target = resolved.ok ? resolved.path.normalize('NFC') : null;
  const path = index.files.find((file) => file.normalize('NFC') === target);
  if (path === undefined) return { state: 'missing', reference };
  const file = index.sebFiles.find((entry) => entry.path === path);
  // まだ保存していない定義が `.seb` でないファイルを指していると、索引は読んでいない
  if (!file) return { state: 'invalid', path, error: { kind: 'not-seb' } };
  if (file.status === 'unreadable') return { state: 'unreadable', path };
  if (file.status === 'invalid') return { state: 'invalid', path, error: file.error };
  const { configKey, settings } = file;
  return {
    state: 'ok',
    path,
    configKey,
    startHost: sebStartHost(settings),
    warnings: sebWarnings(settings, { editorOrigin, languages }),
  };
}
