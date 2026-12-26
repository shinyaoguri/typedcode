/**
 * 試験のゲートが選ばれたファイルを読む (#223 / #935 / #889)。
 *
 * 形式だけを見る純粋関数で、署名の検査と復号はしない。断る理由は `#exam-gate-error[data-reason]` にそのまま出る
 * (状態契約)。「壊れている」と「このエディタより新しい / もう対応しない形式」を分けるのは、新しい形式を「不正」と
 * 読ませると受験者がファイルを選び直し続けてしまうため (#223)。
 */

import { parseExamPackageManifestResult, type ExamPackageFileV2, type ExamPackageManifest } from '@typedcode/shared';
import { parseSealedExamPackage } from '../../services/sealedExamPackage.js';
import { examWorkspaceFor, type ExamWorkspace } from '../../core/workspace.js';

/** 封印を解く前の新仕様のファイルと、それを開く作業スペース */
interface LoadedSealedExamPackage {
  format: 'exam-package@2';
  manifest: ExamPackageFileV2;
  workspace: ExamWorkspace;
}

/** 読み込んだ問題パッケージ (形式ごと) */
export type LoadedExamPackage = { format: 'legacy'; manifest: ExamPackageManifest } | LoadedSealedExamPackage;

/**
 * 取込を断る理由。`newer-format` は、この editor が知らない新しい形式。`unsupported-format` は、
 * もう読まない古い形式 (`exam-package@1` を含む。#1403)。`legacy-format` は正しい legacy の `.tcexam` だが、ここでは開かない (#937 / #916 の決定 3)。`unusable-id` は形式は正しいが、examId か
 * variant を作業スペースの URL にできない (`.` など。#889)
 */
export type ExamPackageRejection =
  | 'invalid-file'
  | 'newer-format'
  | 'unsupported-format'
  | 'legacy-format'
  | 'unusable-id';

/** JSON が新仕様の形式の宣言 (`kind: 'exam-package'`) を持つか。従来の `.tcexam` は持たない */
function declaresExamPackage(json: unknown): json is { kind: 'exam-package' } {
  return typeof json === 'object' && json !== null && (json as { kind?: unknown }).kind === 'exam-package';
}

/** 新仕様のファイルを読めなかった理由。読む版 (`exam-package@2`) より古い宣言は `@1` しか無い */
function rejectionOf(unsupportedVersion: number | undefined): ExamPackageRejection {
  if (unsupportedVersion === undefined) return 'invalid-file';
  return unsupportedVersion < 2 ? 'unsupported-format' : 'newer-format';
}

/**
 * 新仕様のファイルを読む。ファイルを選んだときと、入口から渡されたファイルを受け取ったときの両方が通る
 * (渡すのに使う sessionStorage は書き換えられる)。
 */
export function readSealedExamPackage(json: unknown): LoadedSealedExamPackage | { rejected: ExamPackageRejection } {
  const parsed = parseSealedExamPackage(json);
  if (!parsed.ok) return { rejected: rejectionOf(parsed.unsupportedVersion) };
  const { file } = parsed;
  // SEB の指定 (`seb`) は開いてから効く (#1054): SEB の中なら撮影・画面共有・フルスクリーンを省き、外なら警告して記録する。
  // 指定を読むのは `app/examWorkspace.ts` の `examRequiresSeb` だけで、ここでは断らない
  const workspace = examWorkspaceFor(file.examId, file.variant);
  if (!workspace) return { rejected: 'unusable-id' };
  return { format: 'exam-package@2', manifest: file, workspace };
}

/** `acceptsLegacy`: いつもは開かない legacy の `.tcexam` を、ここで開いてよいか (`config/proofSpec.ts` の判定を渡す) */
export function readExamPackage(
  text: string,
  { acceptsLegacy }: { acceptsLegacy: boolean }
): LoadedExamPackage | { rejected: ExamPackageRejection } {
  try {
    const json: unknown = JSON.parse(text);
    // 形式は `kind` で決まる (#935)。新仕様は `kind: 'exam-package'` を持ち、従来の `.tcexam` は持たない
    if (declaresExamPackage(json)) return readSealedExamPackage(json);
    const parsed = parseExamPackageManifestResult(json);
    if (parsed.ok) {
      return acceptsLegacy ? { format: 'legacy', manifest: parsed.manifest } : { rejected: 'legacy-format' };
    }
    if (parsed.code === 'unsupportedFormatVersion') {
      return { rejected: parsed.newer ? 'newer-format' : 'unsupported-format' };
    }
  } catch {
    /* JSON として読めない */
  }
  return { rejected: 'invalid-file' };
}
