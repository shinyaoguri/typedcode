/**
 * そのタブの証明に、同じ版の利用規約への同意 (`termsAccepted`) がもう載っているか (#1386)。
 *
 * 同意は 1 つの版につき 1 件だけ記録する。版を上げて同意を求め直したときは、前の版の同意が載っているタブにも
 * 新しい版の同意を足す (型だけで見ると「記録済み」になり、同意し直したことが証明に残らない)。
 */

import type { RecordEventInput } from '@typedcode/shared';

type EventLike = { type: string; data?: unknown };

const versionOf = (event: EventLike): unknown => (event.data as { version?: unknown } | null | undefined)?.version;

export function hasTermsAcceptance(events: readonly EventLike[], termsEvent: RecordEventInput): boolean {
  return events.some((event) => event.type === 'termsAccepted' && versionOf(event) === versionOf(termsEvent));
}
