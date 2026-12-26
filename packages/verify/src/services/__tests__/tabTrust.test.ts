/**
 * タブの材料から求める信頼度と status (#1441)。サイドバー・タブと結果パネルが同じこれを通る。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { TrustLevel, VerificationResultData, VerifyTabState } from '../../types.js';
import { calculateTabTrust, statusOfTrust } from '../tabTrust.js';

const UNSIGNED = {
  valid: true,
  support: { status: 'supported', spec: 'typing-proof@2', declared: { kind: 'typing-proof', specVersion: 2 } },
  metadataValid: true,
  chainValid: true,
  isPureTyping: true,
  rootAnchored: true,
  signedCheckpointAnchored: false,
} as unknown as VerificationResultData;

/** 練習の記録 (typing-proof@2)。イベントの構造が読める形の入力として使う */
const PRACTICE = readFileSync(
  join(
    dirname(fileURLToPath(import.meta.url)),
    '../../../../shared/src/__tests__/fixtures/frozen-proofs/typing-proof-2/casual.proof.json'
  ),
  'utf-8'
);

function tab(mode: unknown, proof: object = {}, extra: Partial<VerifyTabState> = {}) {
  return { proofData: { ...proof, mode }, ...extra } as unknown as VerifyTabState;
}

describe('calculateTabTrust', () => {
  it('reads the mode of the record, so a practice record without signatures only has a note', () => {
    expect(calculateTabTrust(tab('casual'), UNSIGNED).issues.map((i) => i.severity)).toEqual(['note']);
  });

  it.each(['class', 'CASUAL', { toString: () => 'casual' }, undefined])(
    'keeps the warning when the record names %s instead of a practice',
    (mode) => {
      expect(calculateTabTrust(tab(mode), UNSIGNED).level).toBe('partial');
    }
  );

  it('counts the screen-share opt-out in the record and the submission check of the tab', () => {
    const mismatch = { filename: 'main.c', additions: 0, deletions: 0, kind: 'missing-source', severity: 'warning' };
    const proof = JSON.parse(PRACTICE) as { proof: { events: Array<{ type: string }> } };
    proof.proof.events[1]!.type = 'screenShareOptOut';
    const trust = calculateTabTrust(
      tab('casual', proof, {
        associatedSourceMismatch: mismatch as VerifyTabState['associatedSourceMismatch'],
      }),
      UNSIGNED
    );
    expect(trust.issues.map((i) => [i.component, i.severity])).toEqual([
      ['source', 'warning'],
      ['screenshots', 'note'],
      ['anchoring', 'note'],
    ]);
  });
});

describe('statusOfTrust', () => {
  it.each<[TrustLevel, string]>([
    ['verified', 'success'],
    ['noted', 'noted'],
    ['partial', 'warning'],
    ['failed', 'error'],
  ])('maps the level %s to the status %s', (level, status) => {
    expect(statusOfTrust({ level })).toBe(status);
  });
});
