/** 問題のタブのファイル名 (試験の `.tcexam` と授業・課題の `.tcclass` で共通) */

import type { ExamBundleProblem } from '@typedcode/shared';

/** 言語 ID → ファイル拡張子 */
export function problemFileExtension(language: string): string {
  const map: Record<string, string> = {
    c: 'c',
    cpp: 'cpp',
    python: 'py',
    javascript: 'js',
    typescript: 'ts',
  };
  return map[language] ?? language;
}

/** 問題のタブの言語とファイル名。starter があればそれ、無ければ許可言語の先頭と `<problemId>.<ext>` */
export function problemTabFile(
  problem: ExamBundleProblem,
  allowedLanguages: readonly string[]
): { language: string; filename: string } {
  const language = problem.starter?.language ?? allowedLanguages[0] ?? 'c';
  return { language, filename: problem.starter?.filename ?? `${problem.problemId}.${problemFileExtension(language)}` };
}
