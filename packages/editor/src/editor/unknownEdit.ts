/**
 * 原因を見分けていない編集の `edit` (#1175)。
 *
 * typing-proof@2 の `contentChange` は編集の原因を必ず持つ (system-spec §4.12)。見分ける処理はまだ無く、どの編集も
 * 「分からない」と記録する。**`kind` を決めるのはここだけ** (見分ける処理は #1143 で入れる)。
 * typing-proof@2 でないタブでは、shared の記録の入口が `edit` を落とす。
 */

import type { typingProofV2 } from '@typedcode/shared';

export function unknownEdit(group: number): typingProofV2.EditV2 {
  return { kind: 'unknown', group, replacementSource: null };
}
