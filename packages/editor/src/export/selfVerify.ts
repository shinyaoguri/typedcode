/**
 * export 直後の自己検証 (#586 / #935)。ZIP に入れたのと同じ proof.json を、その版の検証器にかけて
 * 「整合しているか」だけを返す (受理ポリシー・時刻アンカーの強さは見ない。verify-cli の既定と同じ結論)。
 *
 * 仕様ごとに検証器を分ける (`identifyProofSpec`):
 * - typing-proof@1: shared の `verifyProofBySpec` (registry の鍵・評価時刻を渡す)。新仕様の正直な proof に
 *   legacy の検証器 (`verifyProofFile`) を当てると版のゲートで落ちて「検証に失敗」と誤報するので、必ず分ける
 * - それ以外 (legacy 1.2.0 と、それより古い版): 従来どおり `verifyProofFile`
 */

import {
  ALL_CHECKPOINT_KEY_ENVIRONMENTS,
  CHECKPOINT_PUBLIC_KEYS,
  EXAM_AUTHORITY_KEYS,
  identifyProofSpec,
  verifyProofBySpec,
  verifyProofFile,
  type FullVerificationResult,
  type ProofFile,
  type SpecVerificationResult,
} from '@typedcode/shared';

export interface SelfVerification {
  valid: boolean;
  /** どの検証器で見たか (`typing-proof@1` は仕様別の入口、`legacy` は従来の `verifyProofFile`) */
  verifier: 'typing-proof@1' | 'legacy';
  /** 仕様別の入口の結果 (`verifier === 'typing-proof@1'` のときだけ) */
  spec?: SpecVerificationResult;
  /** 従来の検証器の結果 (`verifier === 'legacy'` のときだけ) */
  legacy?: FullVerificationResult;
}

/**
 * 仕様別の結果が「整合している」か。構造・チェーン・署名などの検査に `fail` が無いこと
 * (`integrity` が `failed` / `not-evaluated` でないこと)。`partial` (署名 cp が無い・試験の問題パッケージを
 * 持っていないなど「確かめていない」検査がある) は、legacy の `valid` と同じく成功として扱う
 */
export function isSpecResultConsistent(result: SpecVerificationResult): boolean {
  return result.support.status === 'supported' && result.integrity !== 'failed' && result.integrity !== 'not-evaluated';
}

/**
 * proof を検証する。typing-proof@1 の信頼する鍵は registry の全体で、環境も区別しない (staging を含む): これは利用者自身の proof の
 * 整合の自己点検で、受理の判断ではない (時刻の証拠に数える環境を決めるのは検証器 = verify / verify-cli の役目)。
 * `evaluationTime` は呼び出し側が渡す (隠れた時計に頼らない)。
 */
export async function verifyExportedProof(proof: unknown, evaluationTime: string): Promise<SelfVerification> {
  const support = identifyProofSpec(proof);
  if (support.status === 'supported' && support.spec === 'typing-proof@1') {
    const spec = await verifyProofBySpec(proof, {
      mode: 'fast',
      evaluationTime,
      trust: {
        label: 'editor-self-check',
        checkpointKeys: CHECKPOINT_PUBLIC_KEYS,
        checkpointKeyEnvironments: ALL_CHECKPOINT_KEY_ENVIRONMENTS,
        examAuthorityKeys: EXAM_AUTHORITY_KEYS,
      },
    });
    return { valid: isSpecResultConsistent(spec), verifier: 'typing-proof@1', spec };
  }
  const legacy = await verifyProofFile(proof as ProofFile, undefined, { mode: 'fast' });
  return { valid: legacy.valid, verifier: 'legacy', legacy };
}
