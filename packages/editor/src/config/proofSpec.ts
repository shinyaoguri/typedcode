/**
 * 新しいタブの記録の仕様を決める唯一の場所 (#935、親 #916 / ADR-0053)。
 *
 * - **タブの仕様は作成時に決め、変えない**。決めた値は `StoredTabData.spec` / 状態の保存に載り、復元はそれに従う
 *   (項目の無い旧い行は legacy)。ここで決めるのは「これから作るタブ」の仕様だけ
 * - 既定は legacy (`DEFAULT_TAB_PROOF_SPEC`)。既定を新仕様へ切り替えるのは #916 の D5 で、この定数を変える 1 行
 * - **本番で切り替えられるフラグは作らない**。新仕様への上書きは dev ビルドでだけ効かせる
 *   (`import.meta.env.DEV` のガードの中でだけ読む。本番ビルドでは URL も localStorage も読まず、
 *   上書きの名前ごと dist から消える。`production-build.spec` が見る)
 * - 試験のタブは問題パッケージの形式に従う (`exam-package@1` なら新仕様、legacy の `.tcexam` なら legacy)。
 *   パッケージを読み込む前の「先行取得」など、形式がまだ分からない場面は `examPackageSpec` を渡さない
 *
 * 純関数 (`decideNewTabProofSpec` / `parseProofSpecOverride`) と、環境を読む薄い入口 (`resolveNewTabProofSpec`) に分ける。
 */

import type { ProofWriterSpec } from '@typedcode/shared';

/** タブの記録の仕様 (shared の `ProofWriterSpec` と同じ) */
export type TabProofSpec = ProofWriterSpec;

export const LEGACY_PROOF_SPEC: TabProofSpec = 'legacy';
export const TYPING_PROOF_V1_SPEC: TabProofSpec = 'typing-proof@1';

/** 新しいタブの既定の仕様。D5 (#916) でここを `TYPING_PROOF_V1_SPEC` にする */
export const DEFAULT_TAB_PROOF_SPEC: TabProofSpec = LEGACY_PROOF_SPEC;

/** dev ビルドの上書き (URL のクエリ)。例: `/casual?tcProofSpec=typing-proof@1` */
export const DEV_PROOF_SPEC_QUERY = 'tcProofSpec';
/** dev ビルドの上書き (localStorage のキー。モード別の名前空間には入れない) */
export const DEV_PROOF_SPEC_STORAGE_KEY = 'typedcode.dev.proofSpec';

/** 問題パッケージの形式 (試験) */
export type ExamPackageFormat = 'legacy' | 'exam-package@1';

/** 上書きの値を仕様にする。解釈できない値は null (上書きしない) */
export function parseProofSpecOverride(value: string | null | undefined): TabProofSpec | null {
  if (value === 'typing-proof@1' || value === 'v1') return TYPING_PROOF_V1_SPEC;
  if (value === 'legacy') return LEGACY_PROOF_SPEC;
  return null;
}

/**
 * 新しいタブの仕様。試験は問題パッケージの形式が決め (上書きも効かない)、それ以外は dev の上書き、無ければ既定。
 * `examPackageFormat` が `undefined` なら試験でない (または形式がまだ分からない)。
 */
export function decideNewTabProofSpec(input: {
  examPackageFormat?: ExamPackageFormat;
  devOverride: TabProofSpec | null;
  defaultSpec?: TabProofSpec;
}): TabProofSpec {
  if (input.examPackageFormat === 'exam-package@1') return TYPING_PROOF_V1_SPEC;
  if (input.examPackageFormat === 'legacy') return LEGACY_PROOF_SPEC;
  return input.devOverride ?? input.defaultSpec ?? DEFAULT_TAB_PROOF_SPEC;
}

/**
 * dev ビルドの上書きを読む。本番ビルドでは `import.meta.env.DEV` が偽に置き換わり、ここから先 (読む処理と
 * 上書きの名前) は dist に残らない。クエリを localStorage より優先する。
 */
function readDevOverride(): TabProofSpec | null {
  if (!import.meta.env.DEV) return null;
  try {
    const fromQuery = parseProofSpecOverride(new URLSearchParams(window.location.search).get(DEV_PROOF_SPEC_QUERY));
    if (fromQuery) return fromQuery;
    return parseProofSpecOverride(window.localStorage.getItem(DEV_PROOF_SPEC_STORAGE_KEY));
  } catch {
    return null;
  }
}

/** 新しいタブの仕様を決める (タブを作る経路はここだけを呼ぶ) */
export function resolveNewTabProofSpec(examPackageFormat?: ExamPackageFormat): TabProofSpec {
  return decideNewTabProofSpec({
    ...(examPackageFormat ? { examPackageFormat } : {}),
    devOverride: readDevOverride(),
  });
}
