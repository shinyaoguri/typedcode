/**
 * shared の公開入口 (`src/index.ts` = `@typedcode/shared`) に出さないものの回帰テスト (#1034)。
 *
 * - `verifyProofFile` は legacy 1.2.0 の検証器の中身で、options に `examBindingVerified` を持つ。公開すると、
 *   `examBindingVerified: true` と申告するだけで試験の root アンカーの要件を免除できる入口になる
 *   (ADR-0054 §1「申告で検査を省略できる標準入口を作らない」)。検証は仕様別の入口 `verifyProofBySpec` を通す
 * - 下限と major の比較で版を受理する古いゲート (下の一覧の残りの関数・定数) は、registry の完全一致
 *   (ADR-0053「版の判定は registry だけ」) と食い違うので撤去した
 */

import { describe, expect, it } from 'vitest';
import * as shared from '../index.js';

describe('shared public surface (#1034)', () => {
  it.each([
    'verifyProofFile',
    'classifyProofVersion',
    'isProofVersionRejected',
    'proofVersionRejectionMessage',
    'MIN_SUPPORTED_VERSION',
    'isVersionSupported',
  ])('does not export %s from the package entry', (name) => {
    expect(Object.keys(shared)).not.toContain(name);
  });

  it('exports the spec-aware entry verifyProofBySpec as the way to verify a proof', () => {
    expect(typeof shared.verifyProofBySpec).toBe('function');
  });
});
