/**
 * 試験の許可言語をタブに当てはめる (#727)。
 *
 * 判定そのものは shared の `examAllowedLanguages` / `isExamLanguageAllowed` (grader の `proof.language`
 * 照合と同じ実装)。ここは「どのタブに、どのパッケージの許可言語が掛かるか」を決めるだけで、言語の
 * 選択肢・言語変更 (`TabManager.setTabLanguage`)・実行開始 (`CodeExecutionController`) の各境界が
 * ここを呼ぶ。UI の選択肢を消すだけでは、保存状態の復元や直接の状態変更で非許可の言語になったタブが
 * そのまま実行できてしまうため。
 *
 * 新しく選べない言語 (`SupportedLanguages` の `selectable: false` = html / css。#953) も、選択肢と
 * 言語変更の境界をここで決める。こちらはモードを問わず効く。既にその言語のタブ (復元・テンプレート) は
 * そのまま開けて、選択肢もそのタブがアクティブなときだけ出す。
 *
 * p5.js (#1295) は自由利用だけの言語なので、能力 (`ModeCapabilities.sketch`) が無ければ、試験の許可言語に書かれていても
 * 許可しない。
 *
 * - casual / class / assignment は制限しない (class の `allowed` は署名の無い tier ① の宣言)
 * - exam のタブは `examContext.problemId` で `ExamPackageStore` の manifest を引き、v2 はその問題の
 *   starter の言語も許可する (shared 側の規則)。パッケージが引けないタブは何も許可しない (fail-closed)
 *
 * editor 側の制限は利用者の操作を止めるためのもので、改造クライアントへの防御ではない。
 * 提出物の言語は grader が proof.language と署名済み manifest で照合する (proof.language は自己申告)。
 */

import { examAllowedLanguages, isExamLanguageAllowed } from '@typedcode/shared';
import { ExamPackageStore, type StoredExamPackage } from '../services/ExamPackageStore.js';
import { examProblemIdOf, type ExamBoundProof } from './examBinding.js';
import { isLanguageSelectable, SKETCH_LANGUAGE } from '../config/SupportedLanguages.js';
import type { ModeCapabilities } from '../core/mode.js';

/** 許可言語の判定に使うタブの最小形 */
export interface LanguagePolicyTab {
  typingProof: ExamBoundProof;
}

export interface TabLanguagePolicyOptions {
  /** 試験モードか (`ctx.examMode`) */
  examMode: boolean;
  /** p5.js のスケッチを使えるか (`ctx.capabilities.sketch`) */
  sketch: boolean;
  /** problemId から保存済みの問題パッケージを引く (`ExamPackageStore.get`) */
  lookup: (problemId: string) => StoredExamPackage | null;
}

export interface TabLanguagePolicy {
  /** タブに掛かる許可言語の集合。`null` は制限なし */
  allowedFor(tab: LanguagePolicyTab): readonly string[] | null;
  /** タブでその言語を使ってよいか */
  isAllowed(tab: LanguagePolicyTab, language: string): boolean;
}

/** タブごとの許可言語の判定を作る。 */
export function createTabLanguagePolicy(options: TabLanguagePolicyOptions): TabLanguagePolicy {
  const allowedFor = (tab: LanguagePolicyTab): readonly string[] | null => {
    if (!options.examMode) return null;
    const problemId = examProblemIdOf(tab.typingProof);
    const pkg = problemId ? options.lookup(problemId) : null;
    // 試験のタブなのにパッケージが引けない (保存の欠落・書き換え) なら何も許可しない
    if (!pkg) return [];
    return examAllowedLanguages(pkg.manifest.allowed.languages, pkg.starterLanguage);
  };
  return {
    allowedFor,
    isAllowed: (tab, language) =>
      (options.sketch || language !== SKETCH_LANGUAGE) && isExamLanguageAllowed(allowedFor(tab), language),
  };
}

/**
 * タブの言語を `language` に変えてよいか (`TabManager.setLanguageGuard` に渡す判定)。
 * 新しく選べない言語 (#953) へは別の言語から変えさせない (同じ言語のままは止めない)。その上で
 * 試験の許可言語 (#727) を当てる。
 */
export function canChangeTabLanguage(
  policy: TabLanguagePolicy,
  tab: LanguagePolicyTab & { language: string },
  language: string
): boolean {
  if (language !== tab.language && !isLanguageSelectable(language)) return false;
  return policy.isAllowed(tab, language);
}

/**
 * 言語セレクタの選択肢をタブで使える言語 (`isAllowed`) に合わせる。使えない選択肢は `disabled` + `hidden` にする
 * (状態の値として残すため DOM からは外さない)。
 * 新しく選べない言語 (#953) の選択肢は、アクティブタブの言語 (`currentLanguage`) のときだけ出す。
 */
export function applyLanguageOptions(
  selector: HTMLSelectElement,
  isAllowed: (language: string) => boolean,
  currentLanguage: string
): void {
  for (const option of Array.from(selector.options)) {
    const notSelectable = option.value !== currentLanguage && !isLanguageSelectable(option.value);
    const blocked = notSelectable || !isAllowed(option.value);
    option.disabled = blocked;
    option.hidden = blocked;
  }
}

/** 判定に使うアプリの文脈 */
interface LanguagePolicyContext {
  examMode: boolean;
  capabilities: Pick<ModeCapabilities, 'sketch'>;
}

/** アプリの文脈 (モードと `ExamPackageStore`) からタブの許可言語の判定を作る */
export function languagePolicyFor(ctx: LanguagePolicyContext): TabLanguagePolicy {
  return createTabLanguagePolicy({
    examMode: ctx.examMode,
    sketch: ctx.capabilities.sketch,
    lookup: (problemId) => ExamPackageStore.get(problemId),
  });
}

/**
 * `#language-selector` をタブに合わせる: 値をタブの言語にし、選択肢をタブの許可言語に絞る。
 * タブの切替・復元・試験の開封のたびに呼ぶ。復元したタブの言語が許可されない場合も値はそのまま出す
 * (実行は実行開始の境界が止める)。
 */
export function syncLanguageSelector(ctx: LanguagePolicyContext, tab: LanguagePolicyTab & { language: string }): void {
  const selector = document.getElementById('language-selector') as HTMLSelectElement | null;
  if (!selector) return;
  const policy = languagePolicyFor(ctx);
  applyLanguageOptions(selector, (language) => policy.isAllowed(tab, language), tab.language);
  selector.value = tab.language;
}
