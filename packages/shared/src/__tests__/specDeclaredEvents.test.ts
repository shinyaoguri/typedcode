/**
 * 表示・統計が、検証していない入力の events を使ってよいかの検査 (`verifyDeclaredEventArrayStructure`。#1141)。
 *
 * イベントの形は仕様で違う (typing-proof@2 は `posw` を持たない) ので、入力の名乗る仕様の形で見る。ここで見るのは
 * 読める形かどうかだけで、検証の合否ではない。凍結 proof は読むだけで作り直さない。
 */

import { describe, expect, it } from 'vitest';
import { verifyDeclaredEventArrayStructure } from '../index.js';
import { loadFrozenFixture, loadFrozenProof } from './fixtures/frozenProofFixtures.js';

const v2 = () => loadFrozenFixture<Record<string, unknown>>('typing-proof-2/casual.proof.json');

describe('verifyDeclaredEventArrayStructure', () => {
  it.each([
    ['legacy 1.2.0', () => loadFrozenProof('casual-anchored')],
    ['typing-proof@1', () => loadFrozenFixture('typing-proof-1/casual.proof.json')],
    ['typing-proof@2 (posw-free)', v2],
  ])('accepts the events of a %s proof', (_spec, load) => {
    expect(verifyDeclaredEventArrayStructure(load())).toEqual({ valid: true });
  });

  it.each([
    ['typing-proof@1', { kind: 'typing-proof', specVersion: 1 }],
    ['a specVersion that is not registered', { kind: 'typing-proof', specVersion: 3 }],
    ['no spec at all', { kind: undefined, specVersion: undefined }],
  ])('rejects events without posw under a declaration of %s', (_spec, declared) => {
    expect(verifyDeclaredEventArrayStructure({ ...v2(), ...declared })).toMatchObject({ valid: false, errorAt: 0 });
  });

  it.each([null, 'proof', [], {}, { proof: null }, { kind: 'typing-proof', specVersion: 2, proof: { events: {} } }])(
    'rejects an input without an array of events (%j) instead of throwing',
    (input) => {
      expect(verifyDeclaredEventArrayStructure(input).valid).toBe(false);
    }
  );
});
