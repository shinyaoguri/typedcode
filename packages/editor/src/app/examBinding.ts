/**
 * 試験のタブが束縛されている問題の id (#935)。
 *
 * legacy の試験のタブは proof の `examContext`、typing-proof@1 (exam-package@1) の試験のタブは root の anchor
 * (`getTypingProofV1Context().anchor`) が問題の束縛を持つ。問題文の表示と許可言語の判定は、どちらの仕様のタブでも
 * ここで問題 id を引く。試験のタブでなければ undefined。
 */

/** 問題 id の読み出しに使う proof の最小形 */
export interface ExamBoundProof {
  examContext?: { problemId: string } | null;
  getTypingProofV1Context?: () => { anchor: { type: string; problemId?: string } } | null;
}

export function examProblemIdOf(typingProof: ExamBoundProof | null | undefined): string | undefined {
  if (!typingProof) return undefined;
  if (typingProof.examContext) return typingProof.examContext.problemId;
  const anchor = typingProof.getTypingProofV1Context?.()?.anchor;
  return anchor?.type === 'exam' ? anchor.problemId : undefined;
}
