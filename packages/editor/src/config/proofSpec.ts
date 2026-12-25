/**
 * 新しいタブの記録の仕様を決める唯一の場所 (#935、親 #916 / ADR-0053)。
 *
 * - **タブの仕様は作成時に決め、変えない**。決めた値は `StoredTabData.spec` / 状態の保存に載り、復元はそれに従う
 *   (項目の無い旧い行は legacy)。ここで決めるのは「これから作るタブ」の仕様だけ
 * - 既定は typing-proof@2 (`DEFAULT_TAB_PROOF_SPEC`。#1386 で typing-proof@1 から切り替えた。根拠は ADR-0069 の決定 8)
 * - **本番で切り替えられるフラグは作らない**。仕様の上書き (legacy と typing-proof@1 の e2e に使う) は dev ビルドでだけ効かせる
 *   (`import.meta.env.DEV` のガードの中でだけ読む。本番ビルドでは URL も localStorage も読まず、
 *   上書きの名前ごと dist から消える。`production-build.spec` が見る)
 * - 試験のタブは問題パッケージの形式に従う (`EXAM_TAB_PROOF_SPEC`。legacy の `.tcexam` なら legacy)。
 *   パッケージを読み込む前の「先行取得」など、形式がまだ分からない場面は `examPackageSpec` を渡さない
 * - **新しく legacy で書くのは、新しいタブの仕様が legacy のときだけ** (#937 / #916 の決定 3。`isLegacyWritingEnabled`)。
 *   既定の editor は legacy の `.tcexam` を開かない。復元した legacy のタブは legacy のまま記録を
 *   続け、手持ちの token が使える間だけ署名する。dev で legacy に上書きした editor は legacy のタブを作り、legacy の
 *   `.tcexam` も開く (legacy の e2e に使う)
 * - **editor は legacy の token を取らない** (#963。上書きの有無によらない = `TabManager.mayAcquireSigningToken`)。
 *   上書きで作った legacy のタブは root 未アンカー・署名 cp 無しで記録する (#938 で workers が legacy の token の
 *   発行をやめた後の、本番の legacy のタブと同じ状態)
 *
 * - **exam-package@2 は dev の上書きが typing-proof@2 のときだけ開く** (#1144 / #1386。`isExamPackageV2Enabled`)。
 *   形式をまだ凍結していない (#1321) ので、既定の仕様からは決めない。それまで試験は exam-package@1 で配り、
 *   typing-proof@1 で記録する
 *
 * 純関数 (`decideNewTabProofSpec` / `parseProofSpecOverride`) と、環境を読む薄い入口 (`resolveNewTabProofSpec`) に分ける。
 */

import type { ProofWriterSpec } from '@typedcode/shared';

/** タブの記録の仕様 (shared の `ProofWriterSpec` と同じ) */
export type TabProofSpec = ProofWriterSpec;

// 値ごとの型にする (3 つの仕様を `default` の無い `switch` で分け、足りない分岐を型検査で落とすため。#1175)
export const LEGACY_PROOF_SPEC = 'legacy' satisfies TabProofSpec;
export const TYPING_PROOF_V1_SPEC = 'typing-proof@1' satisfies TabProofSpec;
export const TYPING_PROOF_V2_SPEC = 'typing-proof@2' satisfies TabProofSpec;

/**
 * 検索・置換の操作と、置換の編集の文字列の出どころ (`edit.replacementSource`) を記録する仕様か (#1143)。
 *
 * 偽の仕様では編集だけから外部の文字列を見分けられないので、外部入力 (`externalInput`) として残す: 貼った時点
 * (`app/StaticEventListeners.ts`) と、別のタブで貼った文字列で置換したとき (`tracking/FindReplaceTracker.ts`。#1195)。
 * 判定はここだけに置く (2 か所で食い違うと、どちらにも残らない組み合わせができる)
 */
export function recordsFindReplace(spec: TabProofSpec): boolean {
  switch (spec) {
    case 'legacy':
    case 'typing-proof@1':
      return false;
    case 'typing-proof@2':
      return true;
  }
}

/**
 * SEB の記録 (`sebAbsent`。#1054、後で `sebAttestation` = #1052) を残す仕様か (system-spec §4.12)。
 *
 * SEB の指定を持てるのは `exam-package@2` だけで、それを開いたタブは typing-proof@2 で記録する (`EXAM_TAB_PROOF_SPEC`)。
 * legacy と typing-proof@1 にはイベントの型が無い (記録すると検証器の構造の検査で落ちる) ので、記録しない
 */
export function recordsSebEvidence(spec: TabProofSpec): boolean {
  switch (spec) {
    case 'legacy':
    case 'typing-proof@1':
      return false;
    case 'typing-proof@2':
      return true;
  }
}

/** 新しいタブの既定の仕様 (#1386 で typing-proof@1 から切り替えた。戻すときもこの 1 行) */
export const DEFAULT_TAB_PROOF_SPEC: TabProofSpec = TYPING_PROOF_V2_SPEC;

/** dev ビルドの上書き (URL のクエリ)。例: `/casual?tcProofSpec=typing-proof@1` */
export const DEV_PROOF_SPEC_QUERY = 'tcProofSpec';
/** dev ビルドの上書き (localStorage のキー。モード別の名前空間には入れない) */
export const DEV_PROOF_SPEC_STORAGE_KEY = 'typedcode.dev.proofSpec';

/** 問題パッケージの形式 (試験) */
export type ExamPackageFormat = 'legacy' | 'exam-package@1' | 'exam-package@2';

/** 問題パッケージの形式ごとの、試験のタブの仕様 (形式を足して書き忘れると型検査で落ちる) */
const EXAM_TAB_PROOF_SPEC: Readonly<Record<ExamPackageFormat, TabProofSpec>> = {
  legacy: LEGACY_PROOF_SPEC,
  'exam-package@1': TYPING_PROOF_V1_SPEC,
  'exam-package@2': TYPING_PROOF_V2_SPEC,
};

/** 上書きの値を仕様にする。解釈できない値は null (上書きしない) */
export function parseProofSpecOverride(value: string | null | undefined): TabProofSpec | null {
  if (value === 'typing-proof@1' || value === 'v1') return TYPING_PROOF_V1_SPEC;
  if (value === 'typing-proof@2' || value === 'v2') return TYPING_PROOF_V2_SPEC;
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
  if (input.examPackageFormat) return EXAM_TAB_PROOF_SPEC[input.examPackageFormat];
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

/**
 * legacy で新しく書いてよいか (#937 / #916 の決定 3)。新しいタブの仕様 (`resolveNewTabProofSpec()`) が legacy の
 * ときだけ真。偽の editor は legacy の `.tcexam` を開かない (試験ゲートは「作問画面で書き出し直す」と出して拒む)。
 * legacy の session token は、この値によらず取らない (#963。`TabManager.mayAcquireSigningToken`)。
 *
 * 本番ビルドでは常に偽。dev で legacy に上書きしたときだけ真になる。
 */
export function isLegacyWritingEnabled(): boolean {
  return resolveNewTabProofSpec() === LEGACY_PROOF_SPEC;
}

/**
 * `exam-package@2` を開いてよいか (#1144)。dev の上書きが typing-proof@2 のときだけ真。形式がまだ凍結していない
 * (#1321 の入力条件が入っていない) ので、新しいタブの既定が typing-proof@2 でも、上書きの無い editor (本番) は
 * 「対応するより新しい形式」と案内して開かない (#1386)。
 */
export function isExamPackageV2Enabled(): boolean {
  return readDevOverride() === TYPING_PROOF_V2_SPEC;
}

/**
 * 試験開始ゲートの表示中に先取りする token の仕様 (#935 / #963 / #1144)。ゲートを描いた時点でファイルがまだ無ければ、
 * 開いたときに作るタブの仕様を見込みで選ぶ。**legacy は返さない** (editor は legacy の token を取らないので、新しいタブの
 * 仕様をそのまま使うと、dev の上書き (legacy) の下では先行取得が走らず、#0 が verified にならない)。見込みが外れても、
 * #0 の verified の印は Turnstile の結果で決まり、署名の token はタブができてから同じ仕様のものを取り直す。
 */
export function resolveExamTokenSpec(packageVersion: 1 | 2 | null): TabProofSpec {
  return isExamPackageV2Enabled() && packageVersion !== 1 ? TYPING_PROOF_V2_SPEC : TYPING_PROOF_V1_SPEC;
}
