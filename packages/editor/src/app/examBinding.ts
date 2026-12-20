/**
 * 試験のタブが束縛されている問題の id (#935)。
 *
 * legacy の試験のタブは proof の `examContext`、typing-proof@1 / @2 の試験のタブは root の anchor
 * (`getTypingProofV1Context().anchor` / `getTypingProofV2Context().anchor`) が問題の束縛を持つ。問題文の表示と許可言語の判定は、どちらの仕様のタブでも
 * ここで問題 id を引く。試験のタブでなければ undefined。
 */

/** root の anchor のうち、束縛の読み出しに使う項目 */
type AnchorContext = { anchor: { type: string; problemId?: string; packageHash?: string } } | null;

/** 束縛の読み出しに使う proof の最小形 */
export interface ExamBoundProof {
  examContext?: { problemId: string; packageHash?: string } | null;
  getTypingProofV1Context?: () => AnchorContext;
  getTypingProofV2Context?: () => AnchorContext;
}

/** 試験のタブの束縛 (どちらの仕様でも同じ名前の項目を持つ)。試験のタブでなければ undefined */
function examBindingOf(
  typingProof: ExamBoundProof | null | undefined
): { problemId?: string; packageHash?: string } | undefined {
  if (!typingProof) return undefined;
  if (typingProof.examContext) return typingProof.examContext;
  const anchor = (typingProof.getTypingProofV1Context?.() ?? typingProof.getTypingProofV2Context?.())?.anchor;
  return anchor?.type === 'exam' ? anchor : undefined;
}

export function examProblemIdOf(typingProof: ExamBoundProof | null | undefined): string | undefined {
  return examBindingOf(typingProof)?.problemId;
}

/** 束縛されている問題パッケージの packageHash (#889: 渡されたファイルと同じ内容かを見る) */
export function examPackageHashOf(typingProof: ExamBoundProof | null | undefined): string | undefined {
  return examBindingOf(typingProof)?.packageHash;
}
