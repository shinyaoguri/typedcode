/**
 * 作問画面が書き出す試験パッケージの形式を決める唯一の場所 (#936、親 #916 / ADR-0053)。
 *
 * - 既定は新仕様 (`exam-package@1`。#916 の D5 = #937 で legacy から切り替えた。戻すときもこの定数の 1 行)。
 *   試験以外の新しいタブの既定 (editor の `config/proofSpec.ts` の `DEFAULT_TAB_PROOF_SPEC` = typing-proof@2。#1386)
 *   とは別に決める。切り替えた editor は legacy の `.tcexam` を開かない (#916 の決定 3)
 * - `exam-package@2` (#1144) はまだ凍結していない (凍結は #1138) ので、上書きでだけ書き出す。
 *   開けるのも、上書きを typing-proof@2 にした dev の editor だけ。既定にするのは #1138
 * - **本番で切り替えられるフラグは作らない**。形式の上書き (legacy の e2e に使う) は dev ビルドでだけ効かせる
 *   (`import.meta.env.DEV` のガードの中でだけ読む。本番ビルドでは URL も localStorage も読まず、
 *   上書きの名前ごと dist から消える。`production-build.spec` が見る)
 * - 上書きの名前は editor と同じ (URL の `?tcProofSpec=` / localStorage の `typedcode.dev.proofSpec`)。
 *   author は `@typedcode/editor` を import しない規約 (ADR-0052) なので、同じ形をここに持つ
 * - 授業の配布物 (`.tcclass`) は署名も封印もしないので、この選択は効かない
 */

/** 試験パッケージの形式 (editor の `ExamPackageFormat` と同じ値) */
export type ExamPackageFormat = 'legacy' | 'exam-package@1' | 'exam-package@2';

export const LEGACY_PACKAGE_FORMAT: ExamPackageFormat = 'legacy';
export const EXAM_PACKAGE_V1_FORMAT: ExamPackageFormat = 'exam-package@1';
export const EXAM_PACKAGE_V2_FORMAT: ExamPackageFormat = 'exam-package@2';

/** 既定の形式 (#937 で legacy から切り替えた) */
export const DEFAULT_PACKAGE_FORMAT: ExamPackageFormat = EXAM_PACKAGE_V1_FORMAT;

/** 公開鍵を同梱できる形式か。新仕様は同梱しない (信頼の根は常に registry。#916 決定 6) */
export const CAN_EMBED_PUBLIC_KEY: Readonly<Record<ExamPackageFormat, boolean>> = {
  legacy: true,
  'exam-package@1': false,
  'exam-package@2': false,
};

/** 入力の条件 (貼り付けと補助。#1321) と `variant` を画面で選べる形式か。`input` を持つのは `exam-package@2` だけ */
export const CAN_SET_INPUT_CONDITIONS: Readonly<Record<ExamPackageFormat, boolean>> = {
  legacy: false,
  'exam-package@1': false,
  'exam-package@2': true,
};

/** dev ビルドの上書き (URL のクエリ)。例: `/author?tcProofSpec=legacy` */
export const DEV_PROOF_SPEC_QUERY = 'tcProofSpec';
/** dev ビルドの上書き (localStorage のキー) */
export const DEV_PROOF_SPEC_STORAGE_KEY = 'typedcode.dev.proofSpec';

/** 上書きの値を形式にする。解釈できない値は null (上書きしない) */
export function parsePackageFormatOverride(value: string | null | undefined): ExamPackageFormat | null {
  if (value === 'typing-proof@2' || value === 'v2') return EXAM_PACKAGE_V2_FORMAT;
  if (value === 'typing-proof@1' || value === 'v1') return EXAM_PACKAGE_V1_FORMAT;
  if (value === 'legacy') return LEGACY_PACKAGE_FORMAT;
  return null;
}

/**
 * dev ビルドの上書きを読む。本番ビルドでは `import.meta.env.DEV` が偽に置き換わり、ここから先 (読む処理と
 * 上書きの名前) は dist に残らない。クエリを localStorage より優先する。
 */
function readDevOverride(): ExamPackageFormat | null {
  if (!import.meta.env.DEV) return null;
  try {
    const fromQuery = parsePackageFormatOverride(new URLSearchParams(window.location.search).get(DEV_PROOF_SPEC_QUERY));
    if (fromQuery) return fromQuery;
    return parsePackageFormatOverride(window.localStorage.getItem(DEV_PROOF_SPEC_STORAGE_KEY));
  } catch {
    return null;
  }
}

/** 書き出す試験パッケージの形式 */
export function resolvePackageFormat(): ExamPackageFormat {
  return readDevOverride() ?? DEFAULT_PACKAGE_FORMAT;
}
