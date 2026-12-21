/**
 * 試験のゲートが選ばれたファイルを読む (#223 / #935 / #889)。
 *
 * 形式だけを見る純粋関数で、署名の検査と復号はしない。断る理由は `#exam-gate-error[data-reason]` にそのまま出る
 * (状態契約)。「壊れている」と「このエディタより新しい / もう対応しない形式」を分けるのは、新しい形式を「不正」と
 * 読ませると受験者がファイルを選び直し続けてしまうため (#223)。
 */

import {
  parseExamPackageManifestResult,
  type ExamPackageFileV1,
  type ExamPackageFileV2,
  type ExamPackageManifest,
} from '@typedcode/shared';
import { examWorkspaceFor, type ExamWorkspace } from '../../core/workspace.js';
import { parseSealedExamPackage } from '../../services/sealedExamPackage.js';

/** 封印を解く前の新仕様のファイルと、それを開く作業スペース */
type LoadedSealedExamPackage =
  | { format: 'exam-package@1'; manifest: ExamPackageFileV1; workspace: ExamWorkspace }
  | { format: 'exam-package@2'; manifest: ExamPackageFileV2; workspace: ExamWorkspace };

/** 読み込んだ問題パッケージ (形式ごと) */
export type LoadedExamPackage = { format: 'legacy'; manifest: ExamPackageManifest } | LoadedSealedExamPackage;

/**
 * 取込を断る理由。`newer-format` は、この editor が開かない新しい形式 (新しいタブが typing-proof@2 でない editor での
 * `exam-package@2` を含む)。`legacy-format` は
 * 正しい legacy の `.tcexam` だが、ここでは開かない (#937 / #916 の決定 3)。`unusable-id` は形式は正しいが、examId か
 * variant を作業スペースの URL にできない (`.` など。#889)
 */
export type ExamPackageRejection =
  | 'invalid-file'
  | 'newer-format'
  | 'unsupported-format'
  | 'legacy-format'
  | 'unusable-id';

/** いつもは開かない形式を、ここで開いてよいか (`config/proofSpec.ts` の判定を呼び出し側が渡す) */
export interface ExamPackageAcceptance {
  acceptsLegacy: boolean;
  acceptsV2: boolean;
}

/** JSON が新仕様の形式の宣言 (`kind: 'exam-package'`) を持つか。従来の `.tcexam` は持たない */
function declaresExamPackage(json: unknown): json is { kind: 'exam-package'; specVersion?: unknown } {
  return typeof json === 'object' && json !== null && (json as { kind?: unknown }).kind === 'exam-package';
}

/**
 * 新仕様のファイルを読む。ファイルを選んだときと、入口から渡されたファイルを受け取ったときの両方が通る
 * (渡すのに使う sessionStorage は書き換えられるし、渡した側と受け取る側で `accepts` が違うこともある)。
 */
export function readSealedExamPackage(
  json: unknown,
  { acceptsV2 }: Pick<ExamPackageAcceptance, 'acceptsV2'>
): LoadedSealedExamPackage | { rejected: ExamPackageRejection } {
  // 開かない版は中身を検査しない。`exam-package@2` はまだ凍結していないので、後で決まった形のファイルを、いまの
  // 読み手で「壊れたファイル」と言わない
  if (!acceptsV2 && declaresExamPackage(json) && json.specVersion === 2) return { rejected: 'newer-format' };
  const parsed = parseSealedExamPackage(json);
  if (!parsed.ok) return { rejected: parsed.unsupportedVersion === undefined ? 'invalid-file' : 'newer-format' };
  const { file } = parsed;
  // SEB の指定 (`seb`) は開いてから効く (#1054): SEB の中なら撮影・画面共有・フルスクリーンを省き、外なら警告して記録する。
  // 指定を読むのは `app/examWorkspace.ts` の `examRequiresSeb` だけで、ここでは断らない
  const workspace = examWorkspaceFor(file.examId, file.variant);
  if (!workspace) return { rejected: 'unusable-id' };
  switch (file.specVersion) {
    case 1:
      return { format: 'exam-package@1', manifest: file, workspace };
    case 2:
      return { format: 'exam-package@2', manifest: file, workspace };
  }
}

export function readExamPackage(
  text: string,
  accepts: ExamPackageAcceptance
): LoadedExamPackage | { rejected: ExamPackageRejection } {
  try {
    const json: unknown = JSON.parse(text);
    // 形式は `kind` で決まる (#935)。新仕様は `kind: 'exam-package'` を持ち、従来の `.tcexam` は持たない
    if (declaresExamPackage(json)) return readSealedExamPackage(json, accepts);
    const parsed = parseExamPackageManifestResult(json);
    if (parsed.ok) {
      return accepts.acceptsLegacy ? { format: 'legacy', manifest: parsed.manifest } : { rejected: 'legacy-format' };
    }
    if (parsed.code === 'unsupportedFormatVersion') {
      return { rejected: parsed.newer ? 'newer-format' : 'unsupported-format' };
    }
  } catch {
    /* JSON として読めない */
  }
  return { rejected: 'invalid-file' };
}
