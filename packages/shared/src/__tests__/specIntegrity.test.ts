/**
 * 仕様別の入口の整合性 (`integrity`) を `checks` だけから導く規則を固定する (#809)。
 *
 * - どれかの検査が `fail` → `failed`、`fail` が無くどれかが `not-checked` → `partial`、それ以外 → `proven`
 * - 鍵を信頼できない失敗・token の検証失敗・sessionId の不一致も `failed`
 * - legacy の `verifyProofFile` が `integrityValid: false` にする proof に、`proven` / `partial` を返さない
 *   (下の突き合わせ。新しい入口は legacy より甘くならない)
 */

import { describe, expect, it } from 'vitest';
import { verifyProofBySpec, type ProofFile, type SpecVerificationResult } from '../index.js';
import {
  FULL_VERIFY_TIMEOUT_MS,
  frozenContext,
  legacyDetail,
  loadFrozenExamPackage,
  loadFrozenProof,
} from './fixtures/frozenProofFixtures.js';
import { LEGACY_VARIANTS, buildLegacyVariant, withKeys, type LegacyVariant } from './fixtures/legacyProofVariants.js';

/** casual の token だけを持ち、署名 cp を持たない proof (token の検査だけを切り出す) */
function tokenOnly(edit: (proof: ProofFile) => void = () => {}): ProofFile {
  const proof = loadFrozenProof('casual-anchored');
  for (const cp of proof.checkpoints ?? []) delete cp.signature;
  edit(proof);
  return proof;
}

/** exam-v2 (署名 cp あり) に casual の token を同梱する (sessionId が食い違う) */
function examWithForeignToken(): ProofFile {
  const proof = loadFrozenProof('exam-v2');
  proof.sessionStartToken = loadFrozenProof('casual-anchored').sessionStartToken;
  return proof;
}

describe('verifyProofBySpec integrity derived from the checks', () => {
  it(
    'is proven when every check passes or does not apply',
    async () => {
      const result = await verifyProofBySpec(loadFrozenProof('casual-anchored'), frozenContext());
      expect(result.integrity).toBe('proven');
    },
    FULL_VERIFY_TIMEOUT_MS
  );

  it('is partial in fast mode because PoSW is not checked', async () => {
    const result = await verifyProofBySpec(loadFrozenProof('casual-anchored'), frozenContext({ mode: 'fast' }));
    expect(result.integrity).toBe('partial');
  });

  it(
    'is partial for an exam proof whose problem package was not provided',
    async () => {
      const result = await verifyProofBySpec(loadFrozenProof('exam-v2'), frozenContext());
      expect(result.integrity).toBe('partial');
    },
    FULL_VERIFY_TIMEOUT_MS
  );

  it(
    'is failed when signed checkpoints are signed by an untrusted key',
    async () => {
      const result = await verifyProofBySpec(
        loadFrozenProof('exam-v2'),
        withKeys(frozenContext({ examPackage: loadFrozenExamPackage('exam-v2') }), { checkpointKeys: [] })
      );
      expect([result.checks.signedCheckpoints.code, result.integrity]).toEqual([
        'signed-checkpoint-key-untrusted',
        'failed',
      ]);
    },
    FULL_VERIFY_TIMEOUT_MS
  );

  it('is failed when only the session token is signed by an unknown key', async () => {
    const result = await verifyProofBySpec(
      tokenOnly(),
      withKeys(frozenContext({ mode: 'fast' }), { checkpointKeys: [] })
    );
    expect([result.checks.sessionAnchor.code, result.integrity]).toEqual(['token-unknown-key', 'failed']);
  });

  it('is failed when the session token does not verify', async () => {
    const proof = tokenOnly((p) => {
      p.sessionStartToken!.payload.turnstileVerified = !p.sessionStartToken!.payload.turnstileVerified;
    });
    const result = await verifyProofBySpec(proof, frozenContext({ mode: 'fast' }));
    expect([result.checks.sessionAnchor.code, result.integrity]).toEqual(['token-invalid', 'failed']);
  });

  it('is failed when the bundled token and the signed checkpoints belong to different sessions', async () => {
    const result = await verifyProofBySpec(
      examWithForeignToken(),
      frozenContext({ mode: 'fast', examPackage: loadFrozenExamPackage('exam-v2') })
    );
    expect([result.checks.sessionAnchor.code, result.integrity]).toEqual(['token-session-mismatch', 'failed']);
  });

  it('is failed when the exam authority key is untrusted', async () => {
    const result = await verifyProofBySpec(
      loadFrozenProof('exam-v1'),
      withKeys(frozenContext({ mode: 'fast', examPackage: loadFrozenExamPackage('exam-v1') }), {
        examAuthorityKeys: [],
      })
    );
    expect([result.checks.problemBinding.code, result.integrity]).toEqual(['exam-authority-key-untrusted', 'failed']);
  });

  it('is failed rather than partial when a failure and a skipped check coexist', async () => {
    const proof = loadFrozenProof('casual-anchored');
    proof.content += ' ';
    const result = await verifyProofBySpec(proof, frozenContext({ mode: 'fast' }));
    expect(result.integrity).toBe('failed');
  });
});

async function verifyVariant(variant: LegacyVariant, mode: 'fast' | 'full'): Promise<SpecVerificationResult> {
  const { proof, context } = await buildLegacyVariant(variant, mode);
  return verifyProofBySpec(proof, context);
}

describe('verifyProofBySpec is never laxer than the legacy verifier', () => {
  it.each(LEGACY_VARIANTS.flatMap((v) => (['fast', 'full'] as const).map((mode) => ({ ...v, mode }))))(
    'fails the integrity exactly when legacy integrityValid is false or the binding fails: $name ($mode)',
    async (variant) => {
      const result = await verifyVariant(variant, variant.mode);
      const legacyRejects =
        legacyDetail(result)?.legacyProof.integrityValid !== true || result.checks.problemBinding.status === 'fail';
      expect(result.integrity === 'failed').toBe(legacyRejects);
    },
    FULL_VERIFY_TIMEOUT_MS
  );

  it('covers both outcomes among the variants (the comparison is not vacuous)', async () => {
    const outcomes = new Set<boolean>();
    for (const variant of LEGACY_VARIANTS) outcomes.add((await verifyVariant(variant, 'fast')).integrity === 'failed');
    expect([...outcomes].sort()).toEqual([false, true]);
  });
});
