/**
 * 試験のゲートが選ばれたファイルを読む (#223 / #935 / #889)。
 *
 * 形式だけを見る純粋関数で、署名の検査と復号はしない。断る理由は `#exam-gate-error[data-reason]` にそのまま出る
 * (状態契約)。「壊れている」と「このエディタより新しい / もう対応しない形式」を分けるのは、新しい形式を「不正」と
 * 読ませると受験者がファイルを選び直し続けてしまうため (#223)。
 */

import {
  parseExamPackageManifestResult,
  parseExamPackageV1,
  type ExamPackageFileV1,
  type ExamPackageManifest,
} from '@typedcode/shared';
import { examWorkspaceFor, type ExamWorkspace } from '../../core/workspace.js';

/** 読み込んだ問題パッケージ (形式ごと)。exam-package@1 は、開く作業スペースも持つ */
export type LoadedExamPackage =
  | { format: 'legacy'; manifest: ExamPackageManifest }
  | { format: 'exam-package@1'; manifest: ExamPackageFileV1; workspace: ExamWorkspace };

/**
 * 取込を断る理由。`legacy-format` は正しい legacy の `.tcexam` だが、ここでは開かない (#937 / #916 の決定 3)。
 * `unusable-id` は形式は正しいが、examId か variant を作業スペースの URL にできない (`.` など。#889)
 */
export type ExamPackageRejection =
  | 'invalid-file'
  | 'newer-format'
  | 'unsupported-format'
  | 'legacy-format'
  | 'unusable-id';

/** JSON が exam-package@1 の形式の宣言 (`kind: 'exam-package'`) を持つか。従来の `.tcexam` は持たない */
function isExamPackageV1Json(json: unknown): boolean {
  return typeof json === 'object' && json !== null && (json as { kind?: unknown }).kind === 'exam-package';
}

export function readExamPackage(
  text: string,
  { acceptsLegacy }: { acceptsLegacy: boolean }
): LoadedExamPackage | { rejected: ExamPackageRejection } {
  try {
    const json: unknown = JSON.parse(text);
    // 形式は `kind` で決まる (#935)。exam-package@1 は `kind: 'exam-package'` を持ち、従来の `.tcexam` は持たない
    if (isExamPackageV1Json(json)) {
      const parsed = parseExamPackageV1(json);
      if (!parsed.ok) return { rejected: 'invalid-file' };
      const workspace = examWorkspaceFor(parsed.file.examId, parsed.file.variant);
      return workspace ? { format: 'exam-package@1', manifest: parsed.file, workspace } : { rejected: 'unusable-id' };
    }
    const parsed = parseExamPackageManifestResult(json);
    if (parsed.ok)
      return acceptsLegacy ? { format: 'legacy', manifest: parsed.manifest } : { rejected: 'legacy-format' };
    if (parsed.code === 'unsupportedFormatVersion') {
      return { rejected: parsed.newer ? 'newer-format' : 'unsupported-format' };
    }
  } catch {
    /* JSON として読めない */
  }
  return { rejected: 'invalid-file' };
}
