/**
 * 原因を見分けられない編集の `edit` (#1175)。
 *
 * typing-proof@2 の `contentChange` は編集の原因を必ず持つ (system-spec §4.12)。Monaco の変更イベントを通る編集の原因は
 * `tracking/editReason.ts` が見分ける (#1143) ので、これを使うのは変更イベントを通らない記録 (内部の貼り付けの通知) だけ。
 * typing-proof@2 でないタブでは、shared の記録の入口が `edit` を落とす。
 */

import type { typingProofV2 } from '@typedcode/shared';

export function unknownEdit(group: number): typingProofV2.EditV2 {
  return { kind: 'unknown', group, replacementSource: null };
}
