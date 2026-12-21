/**
 * 問題を読み込む (`ClassProblemLoader`) が選ばれた `.tcclass` を読む (ADR-0014 / ADR-0715)。
 *
 * 形式だけを見る純粋関数で、署名は無い (tier ①)。読み手は shared の `readClassPackage` で、断る理由を分けて返す:
 * 新しい版 (このエディタより新しい `tcclass/3` 以降)・壊れた配布物 (構造の誤り)・教材の誤り (5 MiB を超える・名前・
 * Base64・SHA-256 など。どの教材の何かを全部)・作業スペースの URL にできない classId。理由は
 * `#class-loader-error[data-reason]` にそのまま出る (状態契約)。新しい版を「壊れたファイル」と言わないのは、学生が
 * ファイルを選び直し続けてしまうため (#1144 と同じ)。
 */

import {
  CLASS_POLICY_PRESETS,
  type ClassMaterialIssue,
  type ClassPackage,
  type ClassPackageWithMaterials,
  readClassPackage,
} from '@typedcode/shared';
import { classWorkspaceFor } from '../../core/workspace.js';

/** 取込を断る理由 */
export type ClassPackageRejection =
  /** JSON でない・形が違う */
  | 'invalid-structure'
  /** このエディタより新しい版 */
  | 'newer-version'
  /** 教材が規則に合わない (`issues` に全部) */
  | 'invalid-materials'
  /** 形は正しいが、classId を作業スペースの URL にできない (`.` など。#646) */
  | 'unusable-id';

export type ClassPackageIntake =
  | { ok: true; pkg: ClassPackage | ClassPackageWithMaterials }
  | { ok: false; reason: ClassPackageRejection; issues: readonly ClassMaterialIssue[] };

/** 選ばれたファイルの中身 (テキスト) を読む */
export function readClassPackageFile(text: string): ClassPackageIntake {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'invalid-structure', issues: [] };
  }
  const read = readClassPackage(json);
  if (!read.ok) {
    return { ok: false, reason: read.reason, issues: read.reason === 'invalid-materials' ? read.issues : [] };
  }
  // 作業スペースの URL にできない classId は、読み込んでも開けないので断る (#646)
  if (!classWorkspaceFor(read.package.classId, read.package.policy ?? CLASS_POLICY_PRESETS.classroom)) {
    return { ok: false, reason: 'unusable-id', issues: [] };
  }
  return { ok: true, pkg: read.package };
}
