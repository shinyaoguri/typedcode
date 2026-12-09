/**
 * リクエスト body の任意項目 `proofSpec` (#915)。token と署名 cp をどの仕様の proof 向けに発行するかを選ぶ。
 *
 * 値域は shared の `ISSUABLE_SPEC_IDS` (workers は仕様の識別子・版の定数を書き写さない)。省略の意味は
 * エンドポイントが決める: `/api/session/start` は legacy、`/api/checkpoint/sign` は token の種類に従う。
 * legacy の発行は #938 (#916 D6) で撤去するまで併存する。
 */

import { isIssuableSpecId, type IssuableSpecId } from '@typedcode/shared/checkpoint';

export type RequestedProofSpec = { ok: true; spec: IssuableSpecId | undefined } | { ok: false; reason: string };

/** body の `proofSpec` を読む。項目が無ければ `spec: undefined`、値域の外 (型違い・null を含む) は `ok: false` */
export function readRequestedProofSpec(body: unknown): RequestedProofSpec {
  const raw = body && typeof body === 'object' ? (body as Record<string, unknown>).proofSpec : undefined;
  if (raw === undefined) return { ok: true, spec: undefined };
  if (!isIssuableSpecId(raw)) return { ok: false, reason: 'proofSpec is not a supported proof spec' };
  return { ok: true, spec: raw };
}
