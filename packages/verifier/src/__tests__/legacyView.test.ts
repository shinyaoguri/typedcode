/**
 * `@typedcode/verifier/legacy-view` (#811 段階 E)。公式アプリの既存の表示が読む shared の結果と events を、公開入口と同じ
 * 検証の経路で返す (公開の契約ではない)。
 */

import { describe, expect, it } from 'vitest';
import { readableEvents, verifyProofWithDetail } from '../legacyView.js';
import { verifyProof } from '../index.js';
import { frozenOptions, loadLegacyProof, loadV1Proof } from './fixtures.js';

describe('verifyProofWithDetail', () => {
  it('returns the same public result as verifyProof', async () => {
    const options = frozenOptions({ mode: 'fast', examPackage: {} });

    const { result } = await verifyProofWithDetail(loadLegacyProof('exam-v1'), options);

    expect(result).toEqual(await verifyProof(loadLegacyProof('exam-v1'), options));
  });

  it('returns the shared result with the legacy detail the official apps display', async () => {
    const { spec } = await verifyProofWithDetail(loadLegacyProof('casual-anchored'), frozenOptions({ mode: 'fast' }));

    expect(spec.support.spec).toBe('legacy-typing-proof@1.2.0');
    expect(spec.detail && 'legacyProof' in spec.detail).toBe(true);
  });

  it('returns the shared result with the typing-proof@1 detail the official apps display', async () => {
    const { spec } = await verifyProofWithDetail(loadV1Proof('session'), frozenOptions({ mode: 'fast' }));

    expect(spec.detail && 'languageHistory' in spec.detail).toBe(true);
  });

  it('returns the very events of a proof the verifier read', async () => {
    const proof = loadV1Proof('session');

    const { events } = await verifyProofWithDetail(proof, frozenOptions({ mode: 'fast' }));

    expect(events).toBe(proof.proof.events);
  });

  it('returns the readable events of an unsupported version, so the result can still be drawn', async () => {
    const proof = { ...loadLegacyProof('casual-anchored'), version: '9.9.9' };

    const { result, events } = await verifyProofWithDetail(proof, frozenOptions({ mode: 'fast' }));

    expect(result.decision).toBe('unsupported');
    expect(events).toBe(proof.proof.events);
  });
});

describe('readableEvents', () => {
  const withEvents = (events: unknown) => ({ version: '2.0.0', proof: { events } });

  it.each([
    ['no input', undefined],
    ['null', null],
    ['a string', 'proof'],
    ['a proof without a body', { version: '2.0.0' }],
    ['events that are not an array', withEvents({ length: 3 })],
    ['a null event', withEvents([null])],
    ['an event without its fields', withEvents([{ type: 'contentChange' }])],
  ])('returns no events for %s, so drawing the result never throws', (_label, input) => {
    expect(readableEvents(input)).toEqual([]);
  });
});
