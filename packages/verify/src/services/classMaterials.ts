/**
 * classMaterials - 授業の教材の照合 (ADR-0715 / #1258) の、画面を持たない部分。
 *
 * 照合のコードは shared の `checkClassAttachments` だけが決め (verify-cli の `--class-package` と同じ関数)、ここでは結論を
 * 作らない。ここにあるのは、配布物の原本 (`.tcclass`) の読み込みと、タブに照合のカードを出すかの決め方だけ。
 *
 * 照合は参考の表示で、検証の結果 (`valid`)・信頼度・タブの status には入れない。
 */

import {
  readClassPackage,
  withClassSebEvidence,
  type ClassAttachmentCheck,
  type AnyClassPackage,
} from '@typedcode/shared';
import type { VerificationResultData, VerifyTabState } from '../types.js';
import { normalizeProofMode } from './proofMode.js';

export type ClassPackageErrorKey = 'errors.classInvalidPackage' | 'errors.classPackageNewerFormat';

export type ClassPackageInput =
  { ok: true; classPackage: AnyClassPackage } | { ok: false; errorKey: ClassPackageErrorKey };

/** `.tcclass` のファイルの中身を読む。「壊れている」と「この検証器より新しい形式」を分ける (問題パッケージと同じ。#223) */
export function readClassPackageText(text: string): ClassPackageInput {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, errorKey: 'errors.classInvalidPackage' };
  }
  const read = readClassPackage(json);
  if (read.ok) return { ok: true, classPackage: read.package };
  return {
    ok: false,
    errorKey: read.reason === 'newer-version' ? 'errors.classPackageNewerFormat' : 'errors.classInvalidPackage',
  };
}

/**
 * 「授業の教材の照合」のカードの中身。
 * - `not-compared`: 原本をまだ渡していない
 * - `compared`: 照合した
 * - `unavailable`: フォルダに読めていないファイルがあり、提出物の一覧がまだ決まらないので照合できない (#1281)
 */
export type ClassMaterialsView =
  { state: 'not-compared' | 'unavailable' } | { state: 'compared'; check: ClassAttachmentCheck };

/**
 * タブに出すカードの中身。授業・課題の証明 (自己申告の mode) か、一覧 (`attachments.json`) のある提出物の証明にだけ出す
 * (どちらでもなければ undefined)。mode は出すかどうかだけに使い、照合には渡さない。
 *
 * SEB の記録の照合 (#1639) は、検証を通った記録が要るので、原本を渡した時ではなくここで添える (原本を渡すのと検証が終わるのは、
 * どちらが先でもよい)
 */
export function classMaterialsView(
  tab: Pick<VerifyTabState, 'proofData' | 'classSubmission' | 'classMaterials' | 'classPackage'> & {
    verificationResult?: Pick<VerificationResultData, 'sebRecords'> | null;
  }
): ClassMaterialsView | undefined {
  const { classMaterials, classPackage } = tab;
  if (classMaterials) {
    const records = tab.verificationResult?.sebRecords ?? null;
    const check = classPackage ? withClassSebEvidence(classMaterials, records, classPackage) : classMaterials;
    return { state: 'compared', check };
  }
  const mode = normalizeProofMode(tab.proofData?.mode);
  const isClassProof = mode === 'class' || mode === 'assignment';
  if (!isClassProof && !tab.classSubmission?.attachments.length) return undefined;
  return { state: tab.classSubmission ? 'not-compared' : 'unavailable' };
}
